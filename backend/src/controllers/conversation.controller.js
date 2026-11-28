const { sequelize, Conversation, ConversationTurn, DatabaseConnection } = require('../models');
const history = require('../services/conversation.service');
const { isUuid } = require('../utils/uuid');
const { validateChartConfig } = require('./insight.controller');
const logger = require('../config/logger');

const summary = c => ({
  id: c.id, title: c.title, connection_id: c.connection_id, database_type: c.database_type,
  created_at: c.created_at, updated_at: c.updated_at,
});
function pagination(req) {
  const page = Number(req.query.page || 1), limit = Number(req.query.limit || 30);
  if (!Number.isInteger(page) || page < 1 || page > 100000 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw history.fail(422, 'Invalid pagination');
  }
  return { page, limit, offset: (page - 1) * limit };
}
const action = handler => async (req, res) => {
  try { await handler(req, res); } catch (err) {
    if (!err.status) logger.error('Conversation request failed', { error: err.message });
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Could not access conversation history.' });
  }
};
exports.list = action(async (req, res) => {
  const { page, limit, offset } = pagination(req);
  const { rows, count } = await Conversation.findAndCountAll({
    where: history.ownerScope(req.user), order: [['updated_at', 'DESC'], ['id', 'ASC']], limit, offset,
  });
  res.json({ conversations: rows.map(summary), total: count, page, limit });
});
exports.create = action(async (req, res) => {
  const connection = isUuid(req.body.connection_id) && await DatabaseConnection.findOne({
    where: { id: req.body.connection_id, workspace_id: req.user.workspaceId },
  });
  if (!connection) throw history.fail(404, 'Connection not found');
  // db_type is copied from the trusted connection, never accepted from the browser.
  const c = await Conversation.create({
    ...history.ownerScope(req.user), connection_id: connection.id, database_type: connection.db_type,
  });
  res.status(201).json({ conversation: summary(c) });
});
exports.get = action(async (req, res) => {
  const conversation = await history.owned(req.params.id, req.user);
  await history.expirePending(conversation.id);
  const { page, limit, offset } = pagination(req);
  const { rows, count } = await ConversationTurn.findAndCountAll({
    where: { conversation_id: conversation.id }, order: [['sequence', 'ASC']], limit, offset,
  });
  const connection = await DatabaseConnection.findOne({
    where: { id: conversation.connection_id, workspace_id: req.user.workspaceId }, attributes: ['id', 'db_type'],
  });
  const pending = await ConversationTurn.findOne({ where: { conversation_id: conversation.id, state: 'PENDING' } });
  res.json({ conversation: summary(conversation), turns: rows.map(history.publicTurn), total: count, page, limit,
    pending: pending ? { id: pending.id, created_at: pending.created_at } : null,
    connection_available: Boolean(connection && connection.db_type === conversation.database_type) });
});
exports.rename = action(async (req, res) => {
  if (typeof req.body.title !== 'string' || !req.body.title.trim() || req.body.title.trim().length > 255) {
    throw history.fail(422, 'Title must contain 1 to 255 characters');
  }
  const conversation = await history.owned(req.params.id, req.user);
  await conversation.update({ title: req.body.title.trim() });
  res.json({ conversation: summary(conversation) });
});
exports.remove = action(async (req, res) => {
  await sequelize.transaction(async transaction => {
    const conversation = await history.owned(req.params.id, req.user, { transaction, lock: transaction.LOCK.UPDATE });
    await history.expirePending(conversation.id, transaction);
    if (await ConversationTurn.count({ where: { conversation_id: conversation.id, state: 'PENDING' }, transaction })) {
      throw history.fail(409, 'Wait for the running question before deleting this conversation');
    }
    await conversation.destroy({ transaction });
  });
  res.json({ message: 'Conversation deleted. Audit records and saved insights are retained.' });
});
exports.chart = action(async (req, res) => {
  const conversation = await history.owned(req.params.id, req.user);
  if (!isUuid(req.params.turnId)) throw history.fail(404, 'Turn not found');
  const turn = await ConversationTurn.findOne({ where: { id: req.params.turnId, conversation_id: conversation.id } });
  if (!turn) throw history.fail(404, 'Turn not found');
  const result = turn.response?.result;
  if (turn.state !== 'COMPLETE' || result?.kind !== 'table') throw history.fail(422, 'This response has no tabular chart');
  try { validateChartConfig(req.body.chart_config); } catch (err) { throw history.fail(422, err.message); }
  const cfg = req.body.chart_config;
  const clean = { type: cfg.type };
  for (const key of ['x', 'y', 'label', 'value', 'values']) {
    if (cfg[key] != null) {
      const indices = Array.isArray(cfg[key]) ? cfg[key] : [cfg[key]];
      if (indices.some(i => i >= result.columns.length)) throw history.fail(422, 'Chart column is out of range');
      clean[key] = cfg[key];
    }
  }
  await turn.update({ chart_config: clean });
  res.json({ chart_config: turn.chart_config });
});
