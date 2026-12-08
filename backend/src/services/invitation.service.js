const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { UniqueConstraintError } = require('sequelize');
const { sequelize, UserInvitation, User, Role, Workspace } = require('../models');
const { emailWhere } = require('../utils/email');
const { isUuid } = require('../utils/uuid');
const { ROLES } = require('../config/permissions');
const audit = require('./audit.service');
const mail = require('./invitationEmail');

const INVALID = 'This invitation is invalid, expired, revoked, or already used. Ask your Administrator for a new invitation.';
const fail = (status, message) => Object.assign(new Error(message), { status });
const tokenHash = token => crypto.createHash('sha256').update(token).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');
const includesRole = { include: [{ model: Role, as: 'Role', attributes: ['role_name'] }] };
const effectiveStatus = invitation => invitation.status === 'PENDING' && new Date(invitation.expires_at) <= new Date() ? 'EXPIRED' : invitation.status;

function expiry() {
  const hours = Number(process.env.INVITATION_EXPIRY_HOURS || 24);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 168) throw fail(503, 'Configure INVITATION_EXPIRY_HOURS between 0 and 168 hours.');
  return new Date(Date.now() + hours * 3600000);
}
function resendAvailableAt(invitation) {
  const configured = Number(process.env.INVITATION_RESEND_COOLDOWN_SECONDS ?? 60);
  const cooldown = Number.isFinite(configured) && configured >= 0 ? configured * 1000 : 60000;
  const wait = invitation.email_status === 'SENDING' ? Math.max(cooldown, 120000) : cooldown;
  return new Date(new Date(invitation.last_sent_at).getTime() + wait);
}

function format(i) {
  return { id: i.id, name: i.name, email: i.email, role: i.Role?.role_name,
    status: effectiveStatus(i), email_status: i.email_status, expires_at: i.expires_at,
    last_sent_at: i.last_sent_at, resend_available_at: i.status === 'PENDING' ? resendAvailableAt(i) : null,
    created_at: i.created_at, accepted_at: i.accepted_at, revoked_at: i.revoked_at };
}
async function event(invitation, eventType, userId, transaction, payload = {}) {
  const saved = await audit.record({ workspaceId: invitation.workspace_id, userId,
    eventType, payload: { invitation_id: invitation.id, email: invitation.email, ...payload }, transaction });
  if (!saved) throw fail(503, 'Could not record the invitation audit trail. Try again later.');
}
async function adminIsCurrent(id, workspaceId, transaction, lock = false) {
  if (!id) return false;
  const user = await User.findOne({ where: { id, workspace_id: workspaceId, status: 'ACTIVE' },
    transaction, ...(lock ? { lock: transaction.LOCK.UPDATE } : {}) });
  const role = user && await Role.findByPk(user.role_id, { transaction });
  return role?.role_name === 'ROLE_ADMIN';
}
async function owned(id, user, transaction) {
  if (!isUuid(id)) throw fail(404, 'Invitation not found');
  const invitation = await UserInvitation.findOne({ where: { id, workspace_id: user.workspaceId }, transaction,
    ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}) });
  if (!invitation) throw fail(404, 'Invitation not found');
  return invitation;
}
async function noAccount(email, transaction) {
  if (await User.findOne({ where: emailWhere(email), transaction })) throw fail(409, 'An account with this email already exists. Invitations only create new accounts.');
}
const deliveryErrors = {
  EMAIL_CONFIGURATION: 'Invitation saved, but email is not configured. Configure SMTP and INVITATION_APP_URL, then resend.',
  EAUTH: 'The mail server rejected the SMTP sign-in. Check the sender account and app password, then resend.',
  EMAIL_REJECTED: 'The mail server rejected the recipient. Verify the email address before resending.',
};

async function send(invitation, token) {
  const workspace = await Workspace.findByPk(invitation.workspace_id);
  const role = await Role.findByPk(invitation.role_id);
  let emailError;
  let superseded = false;
  try {
    const result = await mail.sendInvitation({ token, name: invitation.name, email: invitation.email,
      workspaceName: workspace.name, role: role.role_name, expiresAt: invitation.expires_at });
    if (result?.accepted !== true) throw new Error('Email acceptance unconfirmed');
  } catch (err) { emailError = err; }
  await sequelize.transaction(async transaction => {
    const current = await UserInvitation.findByPk(invitation.id, { transaction, lock: transaction.LOCK.UPDATE });
    // Revocation and newer sends take precedence over late SMTP callbacks.
    if (!current || current.status !== 'PENDING' || current.token_hash !== tokenHash(token)) { superseded = true; return; }
    await current.update({ email_status: emailError ? 'FAILED' : 'SENT', ...(emailError ? { token_hash: null } : {}) }, { transaction });
    await event(current, emailError ? 'INVITATION_EMAIL_FAILED' : 'INVITATION_EMAIL_ACCEPTED', invitation.invited_by, transaction);
  });
  const current = await UserInvitation.findByPk(invitation.id, includesRole);
  if (superseded) return { invitation: current ? format(current) : null,
    error: 'This invitation changed while email was being submitted. Refresh the invitation list before proceeding.', status: 409 };
  if (current.status !== 'PENDING') return { invitation: format(current), error: 'This invitation is no longer pending and cannot be accepted.', status: 409 };
  return { invitation: format(current), ...(emailError ? {
    error: (Object.hasOwn(deliveryErrors, emailError.code) ? deliveryErrors[emailError.code] : null)
      ?? 'Invitation saved, but email submission was not confirmed. Its link is disabled. Check email settings, then resend.',
    status: 503,
  } : { message: 'The mail server accepted the invitation email. Inbox delivery is not confirmed.' }) };
}

async function create(user, { name, email, role }) {
  const token = newToken();
  let invitation;
  try {
    invitation = await sequelize.transaction(async transaction => {
      if (!(await adminIsCurrent(user.id, user.workspaceId, transaction, true))) throw fail(403, 'Administrator permission is required.');
      await noAccount(email, transaction);
      if (!ROLES.includes(role)) throw fail(422, 'Invalid role');
      const assignedRole = await Role.findOne({ where: { role_name: role }, transaction });
      if (!assignedRole) throw fail(503, 'Role configuration missing.');
      const existing = await UserInvitation.findOne({ where: { workspace_id: user.workspaceId, email, status: 'PENDING' }, transaction });
      if (existing) throw fail(409, 'An invitation already exists for this email. Resend or revoke it.');
      const result = await UserInvitation.create({ workspace_id: user.workspaceId, invited_by: user.id,
        role_id: assignedRole.id, name, email, token_hash: tokenHash(token), expires_at: expiry() }, { transaction });
      await event(result, 'INVITATION_CREATED', user.id, transaction, { role });
      return result;
    });
  } catch (err) {
    if (err instanceof UniqueConstraintError) throw fail(409, 'An invitation already exists for this email. Resend or revoke it.');
    throw err;
  }
  return send(invitation, token);
}

async function resend(user, id) {
  const token = newToken();
  const invitation = await sequelize.transaction(async transaction => {
    // Always lock acting admin before invitation, consistently with acceptance.
    if (!(await adminIsCurrent(user.id, user.workspaceId, transaction, true))) throw fail(403, 'Administrator permission is required.');
    const current = await owned(id, user, transaction);
    if (current.status !== 'PENDING') throw fail(409, 'Only pending or expired invitations can be resent.');
    if (Date.now() < resendAvailableAt(current)) throw fail(429, 'Please wait before resending this invitation.');
    await noAccount(current.email, transaction);
    await current.update({ token_hash: tokenHash(token), expires_at: expiry(), email_status: 'SENDING', last_sent_at: new Date(), invited_by: user.id }, { transaction });
    await event(current, 'INVITATION_RESENT', user.id, transaction);
    return current;
  });
  return send(invitation, token);
}
async function revoke(user, id) {
  return sequelize.transaction(async transaction => {
    if (!(await adminIsCurrent(user.id, user.workspaceId, transaction, true))) throw fail(403, 'Administrator permission is required.');
    const invitation = await owned(id, user, transaction);
    if (invitation.status === 'ACCEPTED') throw fail(409, 'An accepted invitation cannot be revoked. Manage the user account instead.');
    if (invitation.status !== 'REVOKED') {
      await invitation.update({ status: 'REVOKED', token_hash: null, revoked_at: new Date() }, { transaction });
      await event(invitation, 'INVITATION_REVOKED', user.id, transaction);
    }
    return { message: 'Invitation revoked.' };
  });
}

async function usable(token, transaction, lock = false) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw fail(400, INVALID);
  const invitation = await UserInvitation.findOne({ where: { token_hash: tokenHash(token) }, transaction,
    ...(lock ? { lock: transaction.LOCK.UPDATE } : {}) });
  if (!invitation || invitation.status !== 'PENDING' || new Date(invitation.expires_at) <= new Date()) throw fail(400, INVALID);
  if (invitation.email_status !== 'SENT') throw fail(400, INVALID);
  return invitation;
}
async function inspect(token) {
  const invitation = await usable(token);
  if (!(await adminIsCurrent(invitation.invited_by, invitation.workspace_id))) throw fail(400, INVALID);
  const role = await Role.findByPk(invitation.role_id);
  const workspace = await Workspace.findByPk(invitation.workspace_id);
  return { name: invitation.name, email: invitation.email, role: role.role_name, workspace_name: workspace.name, expires_at: invitation.expires_at };
}
async function accept(token, password) {
  const snapshot = await usable(token);
  const passwordHash = await bcrypt.hash(password, 12);
  try {
    return await sequelize.transaction(async transaction => {
      // Grantor must still be an active Admin in this workspace at consumption time.
      if (!(await adminIsCurrent(snapshot.invited_by, snapshot.workspace_id, transaction, true))) throw fail(400, INVALID);
      const invitation = await usable(token, transaction, true);
      // Resend by another Admin while hashing requires a fresh token.
      if (invitation.invited_by !== snapshot.invited_by) throw fail(400, INVALID);
      if (await User.findOne({ where: emailWhere(invitation.email), transaction })) throw fail(400, INVALID);
      const role = await Role.findByPk(invitation.role_id, { transaction });
      if (!ROLES.includes(role?.role_name)) throw fail(400, INVALID);
      const user = await User.create({ name: invitation.name, email: invitation.email, password_hash: passwordHash,
        role_id: invitation.role_id, workspace_id: invitation.workspace_id, status: 'ACTIVE' }, { transaction });
      await invitation.update({ status: 'ACCEPTED', token_hash: null, accepted_at: new Date(), accepted_user_id: user.id }, { transaction });
      await event(invitation, 'INVITATION_ACCEPTED', user.id, transaction, { role: role.role_name });
      await event(invitation, 'USER_CREATED', user.id, transaction, { target_user_id: user.id, role: role.role_name, via: 'invitation' });
      const workspace = await Workspace.findByPk(invitation.workspace_id, { transaction });
      return { user, role: role.role_name, workspaceName: workspace.name };
    });
  } catch (err) {
    if (err instanceof UniqueConstraintError) throw fail(400, INVALID);
    throw err;
  }
}
module.exports = { create, resend, revoke, inspect, accept, format, effectiveStatus, includesRole, tokenHash, INVALID };
