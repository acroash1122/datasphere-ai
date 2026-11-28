const bcrypt              = require('bcryptjs');
const { validationResult } = require('express-validator');
const { Op, UniqueConstraintError } = require('sequelize');
const { User, Role }      = require('../models');
const { isUuid }          = require('../utils/uuid');
const { emailWhere }      = require('../utils/email');
const logger              = require('../config/logger');
const audit               = require('../services/audit.service');

// Every query here is scoped to the calling admin's workspace
// (req.user.workspaceId). A user id from another workspace is a plain 404.
// Every change writes a security/audit event (own trace id) as the acting admin.

const adminEvent = (req, eventType, payload) => audit.record({
  workspaceId: req.user.workspaceId, userId: req.user.id, eventType, payload,
});

// ── Shared include config ────────────────────────────────────────────────────
const WITH_ROLE = { include: [{ model: Role, as: 'Role', attributes: ['role_name', 'description'] }] };

function formatUser(u) {
  return {
    id:         u.id,
    name:       u.name,
    email:      u.email,
    role:       u.Role?.role_name || null,
    status:     u.status,
    created_at: u.created_at,
  };
}

// Is `user` (a row looked up by findInWorkspace) the caller? Compares the ids as
// PostgreSQL returns them (canonical lower case), never the raw :id string — an
// upper-case UUID used to slip past `id === req.user.id` and still match the row.
const isSelf = (req, user) => String(user.id).toLowerCase() === String(req.user.id).toLowerCase();

// Find a user by id inside the caller's workspace (null if absent / malformed id)
async function findInWorkspace(req, id, options = {}) {
  if (!isUuid(id)) return null;
  return User.findOne({ where: { id, workspace_id: req.user.workspaceId }, ...options });
}

// True when `user` is the only ACTIVE ROLE_ADMIN left in its workspace.
// Removing, demoting or suspending that user would leave nobody able to manage it.
async function isLastActiveAdmin(user) {
  if (user.Role?.role_name !== 'ROLE_ADMIN' || user.status !== 'ACTIVE') return false;
  const otherAdmins = await User.count({
    include: [{ model: Role, as: 'Role', where: { role_name: 'ROLE_ADMIN' }, attributes: [] }],
    where: { workspace_id: user.workspace_id, status: 'ACTIVE', id: { [Op.ne]: user.id } },
  });
  return otherAdmins === 0;
}

// ── GET /api/users ────────────────────────────────────────────────────────────
// ROLE_ADMIN: list all users in the workspace
exports.listUsers = async (req, res) => {
  try {
    const users = await User.findAll({
      ...WITH_ROLE,
      where: { workspace_id: req.user.workspaceId },
      attributes: ['id', 'name', 'email', 'status', 'created_at'],
      order: [['created_at', 'ASC']],
    });
    return res.status(200).json({ users: users.map(formatUser) });
  } catch (err) {
    logger.error('List users error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error.' });
  }
};

// ── POST /api/users ───────────────────────────────────────────────────────────
// ROLE_ADMIN: create a new user in the admin's workspace and assign a role
// directly (invite flow). The admin sets name, email, password, and role.
exports.createUser = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ error: errors.array()[0].msg });
  }
  try {
    const { name, email, password, role } = req.body;

    const existing = await User.findOne({ where: emailWhere(email) });   // case-insensitive
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const roleRecord = await Role.findOne({ where: { role_name: role } });
    if (!roleRecord) {
      return res.status(400).json({ error: `Invalid role: ${role}.` });
    }

    const password_hash = await bcrypt.hash(password, 12);
    const user = await User.create({
      name, email, password_hash,
      role_id:      roleRecord.id,
      workspace_id: req.user.workspaceId,
    });

    // Re-fetch with role association for the response
    const created = await User.findByPk(user.id, WITH_ROLE);
    await adminEvent(req, 'USER_CREATED', { target_user_id: user.id, email: user.email, role });
    return res.status(201).json({
      message: `User created with role ${role}.`,
      user:    formatUser(created),
    });
  } catch (err) {
    if (err instanceof UniqueConstraintError) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }
    logger.error('Create user error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error.' });
  }
};

// ── PATCH /api/users/:id/role ─────────────────────────────────────────────────
// ROLE_ADMIN: assign or change a user's role
// Admins cannot change their own role, and the last Admin cannot be demoted
exports.updateRole = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ error: errors.array()[0].msg });
  }
  try {
    const { id }   = req.params;
    const { role } = req.body;

    const user = await findInWorkspace(req, id, WITH_ROLE);
    if (!user) return res.status(404).json({ error: 'User not found.' });
    if (isSelf(req, user)) {
      return res.status(400).json({ error: 'Administrators cannot change their own role.' });
    }

    const roleRecord = await Role.findOne({ where: { role_name: role } });
    if (!roleRecord) return res.status(400).json({ error: `Invalid role: ${role}.` });

    if (role !== 'ROLE_ADMIN' && await isLastActiveAdmin(user)) {
      return res.status(400).json({ error: 'Cannot demote the last Administrator of this workspace.' });
    }

    const previousRole = user.Role?.role_name || null;
    await user.update({ role_id: roleRecord.id });
    await adminEvent(req, 'ROLE_CHANGED', {
      target_user_id: user.id, email: user.email, from: previousRole, to: role,
    });

    const updated = await User.findByPk(user.id, WITH_ROLE);
    return res.status(200).json({
      message: `Role updated to ${role}.`,
      user:    formatUser(updated),
    });
  } catch (err) {
    logger.error('Update role error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error.' });
  }
};

// ── PATCH /api/users/:id/status ───────────────────────────────────────────────
// ROLE_ADMIN: suspend or reactivate a user
exports.updateStatus = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ error: errors.array()[0].msg });
  }
  try {
    const { id }     = req.params;
    const { status } = req.body;

    const user = await findInWorkspace(req, id, WITH_ROLE);
    if (!user) return res.status(404).json({ error: 'User not found.' });
    if (isSelf(req, user)) {
      return res.status(400).json({ error: 'You cannot change your own account status.' });
    }

    if (status === 'SUSPENDED' && await isLastActiveAdmin(user)) {
      return res.status(400).json({ error: 'Cannot suspend the last Administrator of this workspace.' });
    }

    const previousStatus = user.status;
    await user.update({ status });
    await adminEvent(req, 'USER_STATUS_CHANGED', {
      target_user_id: user.id, email: user.email, from: previousStatus, to: status,
    });
    return res.status(200).json({
      message: `Account ${status === 'ACTIVE' ? 'activated' : 'suspended'}.`,
      user:    { id: user.id, name: user.name, email: user.email, status },
    });
  } catch (err) {
    logger.error('Update status error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error.' });
  }
};

// ── DELETE /api/users/:id ─────────────────────────────────────────────────────
// ROLE_ADMIN: remove a user entirely. Connections they created stay in the
// workspace (created_by becomes NULL).
exports.deleteUser = async (req, res) => {
  try {
    const { id } = req.params;

    const user = await findInWorkspace(req, id, WITH_ROLE);
    if (!user) return res.status(404).json({ error: 'User not found.' });
    if (isSelf(req, user)) {
      return res.status(400).json({ error: 'You cannot delete your own account.' });
    }

    if (await isLastActiveAdmin(user)) {
      return res.status(400).json({ error: 'Cannot delete the last Administrator of this workspace.' });
    }

    await user.destroy();
    await adminEvent(req, 'USER_DELETED', {
      target_user_id: user.id, email: user.email, role: user.Role?.role_name || null,
    });
    return res.status(200).json({ message: 'User deleted successfully.' });
  } catch (err) {
    logger.error('Delete user error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error.' });
  }
};

// ── GET /api/users/roles ──────────────────────────────────────────────────────
// ROLE_ADMIN: list available roles (for dropdown in UI)
exports.listRoles = async (req, res) => {
  try {
    const roles = await Role.findAll({ order: [['role_name', 'ASC']] });
    return res.status(200).json({ roles });
  } catch (err) {
    logger.error('List roles error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error.' });
  }
};

exports.isLastActiveAdmin = isLastActiveAdmin;
