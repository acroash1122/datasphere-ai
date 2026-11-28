const { validationResult } = require('express-validator');
const { UserInvitation } = require('../models');
const invitations = require('../services/invitation.service');
const { issueToken, safeUser } = require('./auth.controller');
const logger = require('../config/logger');
const action = handler => async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(422).json({ error: errors.array()[0].msg });
  try { await handler(req, res); } catch (err) {
    // Avoid logging raw Sequelize/SMTP errors: they can contain tokens or credentials.
    if (!err.status) logger.error('Invitation request failed', { error_type: err.name });
    return res.status(err.status || 500).json({ error: err.status ? err.message : 'Could not process this invitation. Try again later.' });
  }
};
exports.list = action(async (req, res) => {
  const page = Number(req.query.page || 1), limit = Number(req.query.limit || 30);
  if (!Number.isInteger(page) || page < 1 || page > 100000 || !Number.isInteger(limit) || limit < 1 || limit > 100) return res.status(422).json({ error: 'Invalid pagination' });
  const { rows, count } = await UserInvitation.findAndCountAll({ where: { workspace_id: req.user.workspaceId },
    ...invitations.includesRole, attributes: { exclude: ['token_hash'] },
    order: [['created_at', 'DESC'], ['id', 'ASC']], limit, offset: (page - 1) * limit });
  res.json({ invitations: rows.map(invitations.format), total: count, page, limit });
});
exports.create = action(async (req, res) => {
  const result = await invitations.create(req.user, { name: req.body.name, email: req.body.email, role: req.body.role });
  const { status, ...body } = result;
  res.status(status || 201).json(body);
});
exports.resend = action(async (req, res) => {
  const { status, ...body } = await invitations.resend(req.user, req.params.id);
  res.status(status || 200).json(body);
});
exports.revoke = action(async (req, res) => res.json(await invitations.revoke(req.user, req.params.id)));
exports.inspect = action(async (req, res) => res.json({ invitation: await invitations.inspect(req.body.token) }));
exports.accept = action(async (req, res) => {
  const { user, role, workspaceName } = await invitations.accept(req.body.token, req.body.password);
  res.status(201).json({ message: 'Invitation accepted. Your account is active.',
    token: issueToken(user, role), user: safeUser(user, role, workspaceName) });
});
