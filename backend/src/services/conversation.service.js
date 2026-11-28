const { Op } = require('sequelize');
const { sequelize, Conversation, ConversationTurn, AuditEvent, SavedInsight } = require('../models');
const { isUuid } = require('../utils/uuid');
const { toEnvelope, toPublicResponse } = require('./conversationResponse');

const PENDING_TTL_MS = 5 * 60 * 1000;
const fail = (status, message) => Object.assign(new Error(message), { status });
const ownerScope = user => ({ owner_id: user.id, workspace_id: user.workspaceId });

async function owned(id, user, options = {}) {
  if (!isUuid(id)) throw fail(404, 'Conversation not found');
  const conversation = await Conversation.findOne({ where: { id, ...ownerScope(user) }, ...options });
  if (!conversation) throw fail(404, 'Conversation not found');
  return conversation;
}

async function expirePending(conversationId, transaction) {
  await ConversationTurn.update({ state: 'INTERRUPTED' }, {
    where: { conversation_id: conversationId, state: 'PENDING', created_at: { [Op.lt]: new Date(Date.now() - PENDING_TTL_MS) } },
    transaction,
  });
}

async function begin(req) {
  const id = req.body.conversation_id;
  if (id === undefined) {
    if (req.body.client_request_id !== undefined) throw fail(422, 'conversation_id is required with client_request_id');
    return null;
  }
  if (!isUuid(req.body.client_request_id)) throw fail(422, 'client_request_id must be a UUID');
  return sequelize.transaction(async transaction => {
    const conversation = await owned(id, req.user, { transaction, lock: transaction.LOCK.UPDATE });
    if (conversation.connection_id !== req.dbConnection.id || conversation.database_type !== req.dbConnection.db_type) {
      throw fail(409, 'This conversation belongs to a different connection or database type. Start a new chat.');
    }
    await expirePending(id, transaction);
    const existing = await ConversationTurn.findOne({
      where: { conversation_id: id, client_request_id: req.body.client_request_id }, transaction,
    });
    if (existing) {
      if (existing.question !== req.body.question) throw fail(409, 'This request ID was already used for another question');
      return { conversation, turn: existing, replay: true };
    }
    if (await ConversationTurn.count({ where: { conversation_id: id, state: 'PENDING' }, transaction })) {
      throw fail(409, 'A question is already running in this conversation');
    }
    const turn = await ConversationTurn.create({
      conversation_id: id, sequence: conversation.next_sequence, client_request_id: req.body.client_request_id,
      trace_id: require('crypto').randomUUID(), question: req.body.question,
    }, { transaction });
    await conversation.update({
      next_sequence: conversation.next_sequence + 1,
      ...(conversation.next_sequence === 1 && conversation.title === 'New conversation'
        ? { title: req.body.question.slice(0, 255) } : {}),
    }, { transaction });
    return { conversation, turn, replay: false };
  });
}

function publicTurn(turn) {
  return {
    id: turn.id, sequence: turn.sequence, question: turn.question, state: turn.state,
    trace_id: turn.trace_id, response: turn.response, chart_config: turn.chart_config,
    created_at: turn.created_at, updated_at: turn.updated_at,
  };
}

function replay(history) {
  const { turn, conversation } = history;
  return {
    ...(toPublicResponse(turn.response) || {
      status: turn.state === 'PENDING' ? 'PENDING' : 'ERROR', question: turn.question, trace_id: turn.trace_id,
      message: turn.state === 'PENDING' ? 'This question is still running.' : 'This request was interrupted. Submit a new question to try again.',
    }),
    conversation_id: conversation.id, turn_id: turn.id, history_saved: true,
  };
}

async function complete(history, body, httpStatus, schemaHash) {
  if (!history) return body;
  const { conversation, turn } = history;
  const envelope = toEnvelope(body, {
    question: turn.question, trace_id: turn.trace_id, connection_id: conversation.connection_id,
    database_type: conversation.database_type, schema_hash: schemaHash,
  });
  await sequelize.transaction(async transaction => {
    // Serialize with delete/rename/new-turn operations; never recreate a deleted row.
    const exists = await Conversation.findByPk(conversation.id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!exists) throw fail(503, 'Conversation was removed before the answer could be saved');
    const [changed] = await ConversationTurn.update({ response: envelope, state: 'COMPLETE', http_status: httpStatus }, {
      where: { id: turn.id, state: 'PENDING' }, transaction,
    });
    if (!changed) throw fail(503, 'This answer could not be saved to its conversation');
    await exists.update({ updated_at: new Date() }, { transaction });
  });
  return { ...body, status: envelope.status, question: turn.question, trace_id: envelope.trace.trace_id,
    conversation_id: conversation.id, turn_id: turn.id, history_saved: true };
}

// Audit references survive conversation deletion. Private traces cannot become
// workspace-wide just because their history was removed. Explicit pins are shared.
async function canAccessTrace(traceId, user) {
  if (!isUuid(traceId)) return false;
  const question = await AuditEvent.findOne({
    where: { trace_id: traceId, workspace_id: user.workspaceId, event_type: 'QUESTION' }, order: [['id', 'ASC']],
  });
  const owner = question?.payload?.conversation_owner_id;
  if (!owner || owner === user.id) return true;
  return Boolean(await SavedInsight.findOne({ where: { trace_id: traceId, workspace_id: user.workspaceId } }));
}

async function interpretationContext(history, user, connectionId) {
  if (!history) return [];
  // Recheck ownership/workspace and connection; never accept history text from the browser.
  const conversation = await owned(history.conversation.id, user);
  if (conversation.connection_id !== connectionId) throw fail(409, 'Conversation connection changed');
  const turns = await ConversationTurn.findAll({
    where: { conversation_id: conversation.id, state: 'COMPLETE', sequence: { [Op.lt]: history.turn.sequence } },
    attributes: ['question'], order: [['sequence', 'DESC']], limit: 3,
  });
  // No result snapshots, response bodies, tokens or other conversations are forwarded.
  return turns.reverse().map(turn => ({ question: String(turn.question).slice(0, 1000) }));
}

module.exports = { owned, ownerScope, expirePending, begin, complete, replay, publicTurn, canAccessTrace, fail, PENDING_TTL_MS, interpretationContext };
