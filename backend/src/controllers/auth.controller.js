const bcrypt              = require('bcryptjs');
const jwt                 = require('jsonwebtoken');
const { validationResult } = require('express-validator');
const { UniqueConstraintError, QueryTypes } = require('sequelize');
const { sequelize, User, Role, Workspace } = require('../models');
const logger              = require('../config/logger');
const audit               = require('../services/audit.service');
const { emailWhere, pickByEmail } = require('../utils/email');

const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_MINUTES    = 15;

// One answer for "no such account" and "wrong password" (no attempt counts):
// the response must not tell an attacker which emails are registered.
const INVALID_CREDENTIALS = 'Invalid email or password.';

// A cost-12 bcrypt hash of a random string nobody knows. Unknown emails are
// compared against it so they take about as long as a real wrong password.
const DUMMY_HASH = '$2a$12$laQHrSPmPPjHBfz2eEHXw.EwegjnvBPsNmv3cyl96fq/F5h96x8tC';

// Failed attempt, counted ATOMICALLY in one UPDATE (parallel guesses used to
// read the same login_attempts and each write attempts + 1, so 30 parallel
// wrong passwords never locked the account). PostgreSQL evaluates every SET
// expression against the row as it was before this UPDATE, and the row lock
// serialises concurrent UPDATEs, so exactly one request sees attempts = 5.
//  - a lock that has EXPIRED starts a fresh count (attempts = 1, unlocked);
//  - a lock that is still active is kept as it is;
//  - reaching MAX_LOGIN_ATTEMPTS locks the account for LOCKOUT_MINUTES.
const RECORD_FAILURE_SQL = `
  UPDATE "users" SET
    "login_attempts" = CASE WHEN "locked_until" IS NOT NULL AND "locked_until" <= now() THEN 1
                            ELSE COALESCE("login_attempts", 0) + 1 END,
    "locked_until"   = CASE
      WHEN "locked_until" IS NOT NULL AND "locked_until" > now() THEN "locked_until"
      WHEN "locked_until" IS NOT NULL AND "locked_until" <= now() THEN NULL
      WHEN COALESCE("login_attempts", 0) + 1 >= :max THEN now() + make_interval(mins => :minutes)
      ELSE "locked_until" END,
    "updated_at"     = now()
  WHERE "id" = :id
  RETURNING "login_attempts", "locked_until"
`;

async function recordFailure(userId) {
  const rows = await sequelize.query(RECORD_FAILURE_SQL, {
    replacements: { id: userId, max: MAX_LOGIN_ATTEMPTS, minutes: LOCKOUT_MINUTES },
    type: QueryTypes.SELECT,
  });
  const row = rows[0] || {};
  return { attempts: row.login_attempts, lockedUntil: row.locked_until ? new Date(row.locked_until) : null };
}

// Success clears the counter — unless a parallel request locked the account
// after this one checked it (the lock wins). Resolves false when locked.
async function clearFailures(userId) {
  const rows = await sequelize.query(`
    UPDATE "users" SET "login_attempts" = 0, "locked_until" = NULL, "updated_at" = now()
    WHERE "id" = :id AND ("locked_until" IS NULL OR "locked_until" <= now())
    RETURNING "id"
  `, { replacements: { id: userId }, type: QueryTypes.SELECT });
  return rows.length > 0;
}

const isLocked = (user) => Boolean(user.locked_until && new Date(user.locked_until) > new Date());
const lockedResponse = (res, lockedUntil) => {
  const mins = Math.max(1, Math.ceil((new Date(lockedUntil) - Date.now()) / 60000));
  return res.status(423).json({ error: `Account locked. Try again in ${mins} minute(s).` });
};

// Security events (audit_events) — each with its own trace id. A login for an
// UNKNOWN email is not audited: audit rows belong to a workspace, and there is none.
const securityEvent = (user, eventType, payload) => audit.record({
  workspaceId: user.workspace_id, userId: user.id, eventType, payload,
});

// ── JWT helper ────────────────────────────────────────────────────────────────
// Payload (API_CONTRACT.md §3): { user_id, email, role, workspace_id }, 60 min.
function issueToken(user, roleName, remember = false) {
  return jwt.sign(
    { user_id: user.id, email: user.email, role: roleName, workspace_id: user.workspace_id, auth_version: user.auth_version ?? 0 },
    process.env.JWT_SECRET,
    { expiresIn: remember ? '7d' : (process.env.JWT_EXPIRY || '60m') }
  );
}

function safeUser(user, roleName, workspaceName) {
  return {
    id:             user.id,
    name:           user.name,
    email:          user.email,
    role:           roleName,
    workspace_id:   user.workspace_id,
    workspace_name: workspaceName,
  };
}

// ── POST /api/auth/register ───────────────────────────────────────────────────
// Public self-registration. Every registration creates a NEW workspace
// ("<name>'s Workspace") and the registrant becomes its ROLE_ADMIN.
// Admins then add Editors / Viewers to their workspace from the Users page.
// Normal users CANNOT select a role during signup.
exports.register = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ error: errors.array()[0].msg });
  }
  try {
    const { name, email, password } = req.body;

    const existing = await User.findOne({ where: emailWhere(email) });   // case-insensitive
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const roleRecord = await Role.findOne({ where: { role_name: 'ROLE_ADMIN' } });
    if (!roleRecord) {
      return res.status(500).json({ error: 'Role configuration missing. Contact support.' });
    }

    const password_hash = await bcrypt.hash(password, 12);

    // Workspace + admin user are created together or not at all
    const { user, workspace } = await sequelize.transaction(async (transaction) => {
      const workspace = await Workspace.create({ name: `${name}'s Workspace` }, { transaction });
      const user = await User.create({
        name, email, password_hash,
        role_id:      roleRecord.id,
        workspace_id: workspace.id,
      }, { transaction });
      return { user, workspace };
    });

    await securityEvent(user, 'WORKSPACE_CREATED', {
      workspace_id: workspace.id, workspace_name: workspace.name, email: user.email, via: 'self_registration',
    });

    const token = issueToken(user, roleRecord.role_name);
    return res.status(201).json({
      message: 'Account created successfully.',
      token,
      user:    safeUser(user, roleRecord.role_name, workspace.name),
    });
  } catch (err) {
    if (err instanceof UniqueConstraintError) {   // two signups racing on one email
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }
    logger.error('Register error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error during registration.' });
  }
};

// ── POST /api/auth/login ──────────────────────────────────────────────────────
// Order matters (enumeration): unknown email and wrong password give the same
// 401 after a bcrypt compare each; a SUSPENDED account is only revealed (403)
// to someone who knows its password.
// Trade-off: a LOCKED account answers 423 before the password is checked, so
// after 5 failures an attacker can tell the email exists. We accept that: the
// lock is what stops the guessing, and a user locked out needs to be told why.
exports.login = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ error: errors.array()[0].msg });
  }
  try {
    const { email, password } = req.body;

    const candidates = await User.findAll({
      where: emailWhere(email, 'User.email'),          // lower(email) = lower(input)
      include: [
        { model: Role,      as: 'Role',      attributes: ['role_name'] },
        { model: Workspace, as: 'Workspace', attributes: ['name'] },
      ],
    });
    const user = pickByEmail(candidates, email);

    if (!user) {
      await bcrypt.compare(password, DUMMY_HASH);      // same cost as a real wrong password
      return res.status(401).json({ error: INVALID_CREDENTIALS });
    }
    if (isLocked(user)) {
      await securityEvent(user, 'LOGIN_FAILED', { email, reason: 'locked' });
      return lockedResponse(res, user.locked_until);
    }

    const isValid = await bcrypt.compare(password, user.password_hash);
    if (!isValid) {
      const { attempts, lockedUntil } = await recordFailure(user.id);
      await securityEvent(user, 'LOGIN_FAILED', { email, reason: 'bad_password', attempts });
      if (attempts === MAX_LOGIN_ATTEMPTS && lockedUntil) {    // exactly one request locks it
        await securityEvent(user, 'LOCKOUT', { email, attempts, locked_until: lockedUntil.toISOString() });
      }
      return res.status(401).json({ error: INVALID_CREDENTIALS });
    }

    if (user.status === 'SUSPENDED') {
      await securityEvent(user, 'LOGIN_FAILED', { email, reason: 'suspended' });
      return res.status(403).json({ error: 'Your account has been suspended. Contact your Administrator.' });
    }

    if (!(await clearFailures(user.id))) {
      await user.reload({ attributes: ['locked_until'] });
      await securityEvent(user, 'LOGIN_FAILED', { email, reason: 'locked' });
      return lockedResponse(res, user.locked_until);
    }
    await securityEvent(user, 'LOGIN_SUCCESS', { email });

    const roleName = user.Role?.role_name || 'ROLE_VIEWER';
    const token    = issueToken(user, roleName, req.body.remember === true);

    return res.status(200).json({
      token,
      user: safeUser(user, roleName, user.Workspace?.name || null),
    });
  } catch (err) {
    logger.error('Login error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error during login.' });
  }
};

exports.issueToken = issueToken;
exports.safeUser = safeUser;
