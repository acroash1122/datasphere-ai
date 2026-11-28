jest.mock('../src/models', () => ({
  sequelize: {}, Conversation: { findOne: jest.fn() }, ConversationTurn: { findAll: jest.fn() },
  AuditEvent: {}, SavedInsight: {},
  SchemaCache: { findOne: jest.fn() }, DatabaseConnection: { findOne: jest.fn() },
}));
jest.mock('axios', () => ({ post: jest.fn() }));
jest.mock('../src/services/audit.service', () => ({ newTraceId: () => 'trace-test', record: jest.fn() }));
jest.mock('../src/services/executor.service', () => ({ executeReadOnly: jest.fn() }));
jest.mock('../src/services/connectionTester', () => ({ isSystemSchema: () => false, SYSTEM_DB_MESSAGE: 'protected' }));
jest.mock('../src/config/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));

const { Op } = require('sequelize');
const models = require('../src/models');
const history = require('../src/services/conversation.service');
const ai = require('../src/services/aiPipeline.service');
const axios = require('axios');
const { toEnvelope, toPublicResponse } = require('../src/services/conversationResponse');

const id = 'a0a0a0a0-1111-4111-8111-111111111111';
const user = { id: 'owner-a', workspaceId: 'workspace-a' };
const current = { conversation: { id }, turn: { sequence: 4 } };

beforeEach(() => {
  jest.clearAllMocks();
  models.Conversation.findOne.mockResolvedValue({ id, connection_id: 'connection-a' });
  models.ConversationTurn.findAll.mockResolvedValue([
    { question: 'latest', response: { rows: ['private'] } },
    { question: 'earlier', response: { secret: 'private' } },
  ]);
});

test('context rechecks owner/workspace, connection and completed earlier turn scope', async () => {
  const context = await history.interpretationContext(current, user, 'connection-a');
  expect(models.Conversation.findOne).toHaveBeenCalledWith({ where: { id, owner_id: user.id, workspace_id: user.workspaceId } });
  expect(models.ConversationTurn.findAll).toHaveBeenCalledWith({
    where: { conversation_id: id, state: 'COMPLETE', sequence: { [Op.lt]: 4 } },
    attributes: ['question'], order: [['sequence', 'DESC']], limit: 3,
  });
  expect(context).toEqual([{ question: 'earlier' }, { question: 'latest' }]);
  expect(JSON.stringify(context)).not.toContain('private');
});

test('context is optional and bounds question length', async () => {
  expect(await history.interpretationContext(null, user, 'connection-a')).toEqual([]);
  expect(models.Conversation.findOne).not.toHaveBeenCalled();
  models.ConversationTurn.findAll.mockResolvedValue([{ question: 'x'.repeat(1500) }]);
  expect((await history.interpretationContext(current, user, 'connection-a'))[0].question).toHaveLength(1000);
});

test('another owner/workspace or connection cannot supply context', async () => {
  models.Conversation.findOne.mockResolvedValueOnce(null);
  await expect(history.interpretationContext(current, user, 'connection-a')).rejects.toMatchObject({ status: 404 });
  await expect(history.interpretationContext(current, user, 'other-connection')).rejects.toMatchObject({ status: 409 });
  expect(models.ConversationTurn.findAll).not.toHaveBeenCalled();
});

test('AI request forwards only server-provided context as an optional compatible field', async () => {
  axios.post.mockResolvedValue({ data: { status: 'CLARIFY' } });
  await ai.callAIPipeline('question', { tables: [] }, 'connection-a', { conversationContext: [{ question: 'earlier' }] });
  expect(axios.post.mock.calls[0][1]).toEqual({
    user_prompt: 'question', schema_json: { tables: [] }, connection_id: 'connection-a',
    conversation_context: [{ question: 'earlier' }],
  });
  await ai.callAIPipeline('question', { tables: [] }, 'connection-a');
  expect(axios.post.mock.calls[1][1]).not.toHaveProperty('conversation_context');
});

test('failure classification survives conversation replay', () => {
  const response = { status: 'ERROR', error_code: 'INTENT_MODEL_UNAVAILABLE', message: 'Model unavailable' };
  const stored = toEnvelope(response, { question: 'question', connection_id: 'connection-a', database_type: 'postgresql' });
  expect(toPublicResponse(stored)).toMatchObject(response);
});

test.each([
  ['AI_GENERATION_TIMEOUT', /exceeded its time budget/],
  ['AI_MODEL_BUSY', /busy finishing another request/],
])('ask returns an explicit %s message without executing SQL', async (code, message) => {
  models.SchemaCache.findOne.mockResolvedValue({ schema_json: { tables: [] }, schema_hash: 'synthetic' });
  require('../src/services/audit.service').record.mockResolvedValue({ payload: {} });
  axios.post.mockResolvedValue({ data: { status: 'ERROR', error_code: code, error: 'Local inference stopped.' } });
  const req = { body: { question: 'Show top 5 courses by average marks.' }, user,
    dbConnection: { id: 'connection-a', db_type: 'postgresql' } };
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  await require('../src/controllers/ask.controller').ask(req, res);
  expect(res.status).toHaveBeenCalledWith(200);
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ status: 'ERROR', error_code: code,
    message: expect.stringMatching(message) }));
  expect(require('../src/services/executor.service').executeReadOnly).not.toHaveBeenCalled();
});
