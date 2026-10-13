const bcrypt              = require('bcryptjs');
const jwt                 = require('jsonwebtoken');
const { validationResult } = require('express-validator');
const { UniqueConstraintError } = require('sequelize');
const { sequelize, User, Role, Workspace } = require('../models');
const logger              = require('../config/logger');
const audit               = require('../services/audit.service');

const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_MS         = 15 * 60 * 1000;

// Security events (audit_events) — each with its own trace id. A login for an
// UNKNOWN email is not audited: audit rows belong to a workspace, and there is none.
const securityEvent = (user, eventType, payload) => audit.record({
  workspaceId: user.workspace_id, userId: user.id, eventType, payload,
});

// ── JWT helper ────────────────────────────────────────────────────────────────
// Payload (API_CONTRACT.md §3): { user_id, email, role, workspace_id }, 60 min.
function issueToken(user, roleName) {
  return jwt.sign(
    { user_id: user.id, email: user.email, role: roleName, workspace_id: user.workspace_id },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRY || '60m' }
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

    const existing = await User.findOne({ where: { email } });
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
exports.login = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ error: errors.array()[0].msg });
  }
  try {
    const { email, password } = req.body;

    const user = await User.findOne({
      where: { email },
      include: [
        { model: Role,      as: 'Role',      attributes: ['role_name'] },
        { model: Workspace, as: 'Workspace', attributes: ['name'] },
      ],
    });

    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }
    if (user.status === 'SUSPENDED') {
      await securityEvent(user, 'LOGIN_FAILED', { email, reason: 'suspended' });
      return res.status(403).json({ error: 'Your account has been suspended. Contact your Administrator.' });
    }
    if (user.locked_until && user.locked_until > new Date()) {
      await securityEvent(user, 'LOGIN_FAILED', { email, reason: 'locked' });
      const mins = Math.ceil((user.locked_until - Date.now()) / 60000);
      return res.status(423).json({ error: `Account locked. Try again in ${mins} minute(s).` });
    }

    const isValid = await bcrypt.compare(password, user.password_hash);
    if (!isValid) {
      // A lock that has expired starts a fresh count of attempts
      const previous     = user.locked_until ? 0 : user.login_attempts;
      const attempts     = previous + 1;
      const locked_until = attempts >= MAX_LOGIN_ATTEMPTS ? new Date(Date.now() + LOCKOUT_MS) : null;
      await user.update({ login_attempts: attempts, locked_until });
      await securityEvent(user, 'LOGIN_FAILED', { email, reason: 'bad_password', attempts });
      if (locked_until) {
        await securityEvent(user, 'LOCKOUT', { email, attempts, locked_until: locked_until.toISOString() });
      }
      const remaining = Math.max(0, MAX_LOGIN_ATTEMPTS - attempts);
      return res.status(401).json({
        error: `Invalid password. ${remaining} attempt(s) remaining before lockout.`,
      });
    }

    await user.update({ login_attempts: 0, locked_until: null });
    await securityEvent(user, 'LOGIN_SUCCESS', { email });

    const roleName = user.Role?.role_name || 'ROLE_VIEWER';
    const token    = issueToken(user, roleName);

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
