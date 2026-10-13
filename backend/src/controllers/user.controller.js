const bcrypt              = require('bcryptjs');
const { validationResult } = require('express-validator');
const User                = require('../models/User');
const Role                = require('../models/Role');

const ALLOWED_ROLES    = ['ROLE_ADMIN', 'ROLE_EDITOR', 'ROLE_VIEWER'];
const ALLOWED_STATUSES = ['ACTIVE', 'SUSPENDED'];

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

// ── GET /api/users ────────────────────────────────────────────────────────────
// ROLE_ADMIN: list all users in the workspace
exports.listUsers = async (req, res) => {
  try {
    const users = await User.findAll({
      ...WITH_ROLE,
      attributes: ['id', 'name', 'email', 'status', 'created_at'],
      order: [['created_at', 'ASC']],
    });
    return res.status(200).json({ users: users.map(formatUser) });
  } catch (err) {
    console.error('List users error:', err);
    return res.status(500).json({ error: 'Internal server error.' });
  }
};

// ── POST /api/users ───────────────────────────────────────────────────────────
// ROLE_ADMIN: create a new user and assign a role directly (invite flow)
// The admin sets name, email, password, and role — no self-signup flow
exports.createUser = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ error: errors.array()[0].msg });
  }
  try {
    const { name, email, password, role } = req.body;

    const existing = await User.findOne({ where: { email } });
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const roleRecord = await Role.findOne({ where: { role_name: role } });
    if (!roleRecord) {
      return res.status(400).json({ error: `Invalid role: ${role}.` });
    }

    const password_hash = await bcrypt.hash(password, 12);
    const user = await User.create({ name, email, password_hash, role_id: roleRecord.id });

    // Re-fetch with role association for the response
    const created = await User.findByPk(user.id, WITH_ROLE);
    return res.status(201).json({
      message: `User created with role ${role}.`,
      user:    formatUser(created),
    });
  } catch (err) {
    console.error('Create user error:', err);
    return res.status(500).json({ error: 'Internal server error.' });
  }
};

// ── PATCH /api/users/:id/role ─────────────────────────────────────────────────
// ROLE_ADMIN: assign or change a user's role
// Admins cannot demote themselves (prevents lockout)
exports.updateRole = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ error: errors.array()[0].msg });
  }
  try {
    const { id }   = req.params;
    const { role } = req.body;

    if (id === req.user.id) {
      return res.status(400).json({ error: 'Administrators cannot change their own role.' });
    }

    const user = await User.findByPk(id);
    if (!user) return res.status(404).json({ error: 'User not found.' });

    const roleRecord = await Role.findOne({ where: { role_name: role } });
    if (!roleRecord) return res.status(400).json({ error: `Invalid role: ${role}.` });

    await user.update({ role_id: roleRecord.id });

    const updated = await User.findByPk(id, WITH_ROLE);
    return res.status(200).json({
      message: `Role updated to ${role}.`,
      user:    formatUser(updated),
    });
  } catch (err) {
    console.error('Update role error:', err);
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

    if (id === req.user.id) {
      return res.status(400).json({ error: 'You cannot change your own account status.' });
    }

    const user = await User.findByPk(id);
    if (!user) return res.status(404).json({ error: 'User not found.' });

    await user.update({ status });
    return res.status(200).json({
      message: `Account ${status === 'ACTIVE' ? 'activated' : 'suspended'}.`,
      user:    { id: user.id, name: user.name, email: user.email, status },
    });
  } catch (err) {
    console.error('Update status error:', err);
    return res.status(500).json({ error: 'Internal server error.' });
  }
};

// ── DELETE /api/users/:id ─────────────────────────────────────────────────────
// ROLE_ADMIN: remove a user entirely
exports.deleteUser = async (req, res) => {
  try {
    const { id } = req.params;

    if (id === req.user.id) {
      return res.status(400).json({ error: 'You cannot delete your own account.' });
    }

    const user = await User.findByPk(id);
    if (!user) return res.status(404).json({ error: 'User not found.' });

    await user.destroy();
    return res.status(200).json({ message: 'User deleted successfully.' });
  } catch (err) {
    console.error('Delete user error:', err);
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
    console.error('List roles error:', err);
    return res.status(500).json({ error: 'Internal server error.' });
  }
};
