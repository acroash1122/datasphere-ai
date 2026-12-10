jest.mock('../src/services/aiPipeline.service', () => ({
  callAIPipeline: jest.fn(), planMongoQuery: jest.fn(),
}));
jest.mock('../src/services/mongoConnection', () => ({
  countMongoDocuments: jest.fn(), sumMongoSalesByRegion: jest.fn(), runMongoAggregation: jest.fn(),
}));
jest.mock('../src/services/mongoPlan', () => ({
  compileMongoPlan: jest.fn(jest.requireActual('../src/services/mongoPlan').compileMongoPlan),
}));
const request = require('supertest');
const app = require('../src/app');
const ai = require('../src/services/aiPipeline.service');
const mongo = require('../src/services/mongoConnection');
const { compileMongoPlan } = require('../src/services/mongoPlan');
const logger = require('../src/config/logger');
const { SchemaCache, AuditEvent } = require('../src/models');
const { resetData, createWorkspace, createUser, createConnection, authHeader, closeAll } = require('./helpers/fixtures');

const schema = { collections: [{ name: 'orders', fields: [
  { name: 'order_date', types: ['date'] }, { name: 'status', types: ['string'] },
  { name: 'region', types: ['string'] }, { name: 'total', types: ['number'] }, { name: 'verified', types: ['boolean'] },
] }] };
const months = Array.from({ length: 6 }, (_, i) => ({ _id: new Date(Date.UTC(2026, i, 1)), value: 4 }));
let admin, viewer, conn, cache, info;
const ask = question => request(app).post('/api/ask').set(authHeader(admin)).send({ question, connection_id: conn.id });
const summaries = () => info.mock.calls.filter(([, meta]) => meta?.event === 'mongo_request_timing').map(([, meta]) => meta);
function noQueries() {
  for (const method of Object.values(mongo)) expect(method).not.toHaveBeenCalled();
}
function summary(res, expected) {
  const records = summaries().filter(row => row.trace_id === res.body.trace_id);
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ ...expected, durations_ms: { planning_ms: expect.any(Number), total_ms: expect.any(Number) } });
  expect(records[0].durations_ms.total_ms).toBeGreaterThanOrEqual(records[0].durations_ms.planning_ms);
  return records[0];
}

beforeAll(async () => {
  await resetData();
  const workspace = await createWorkspace();
  admin = await createUser({ role: 'ROLE_ADMIN', workspace });
  viewer = await createUser({ role: 'ROLE_VIEWER', workspace });
  conn = await createConnection({ workspace_id: workspace.id, created_by: admin.id, withSchema: false, overrides: { db_type: 'mongodb' } });
  cache = await SchemaCache.create({ connection_id: conn.id, schema_json: schema, schema_hash: 'mongo-fast-test' });
  info = jest.spyOn(logger, 'info').mockImplementation(() => {});
});
beforeEach(() => {
  jest.clearAllMocks();
  for (const method of Object.values(mongo)) method.mockReset();
  mongo.countMongoDocuments.mockResolvedValue(24);
  mongo.sumMongoSalesByRegion.mockResolvedValue([{ _id: 'North', total_sales: 1200 }]);
  mongo.runMongoAggregation.mockResolvedValue(months);
  ai.planMongoQuery.mockResolvedValue(null);
});
afterAll(async () => { info?.mockRestore(); await closeAll(); });

test.each([
  ['Show the number of orders per month.', []],
  ['Show completed orders per month.', [{ field: 'status', operator: 'eq', value: 'completed' }]],
])('supported monthly rule bypasses Qwen and uses the shared compiler: %s', async (question, filters) => {
  const res = await ask(question);
  expect(res.body.status).toBe('EXECUTED');
  expect(ai.planMongoQuery).not.toHaveBeenCalled();
  expect(ai.callAIPipeline).not.toHaveBeenCalled();
  expect(compileMongoPlan).toHaveBeenCalledTimes(1);
  expect(compileMongoPlan.mock.calls[0][0]).toMatchObject({ time_bucket: 'month', filters });
  expect(mongo.runMongoAggregation).toHaveBeenCalledTimes(1);
  expect(res.body.result.rows.map(row => row[0])).toEqual(months.map(m => m._id.toISOString()));
  const timing = summary(res, { planner_path: 'structured_rule', outcome: 'executed' });
  expect(timing.durations_ms).toMatchObject({ validation_compile_ms: expect.any(Number), execution_ms: expect.any(Number) });
  expect(timing.durations_ms).not.toHaveProperty('upstream_request_ms');
});

test('ranking executes its exact compiled date bounds, status, order and limit', async () => {
  mongo.runMongoAggregation.mockResolvedValueOnce([{ _id: 'North', value: 1200 }]);
  const res = await ask('Show the top 2 regions by total sales from completed orders in January 2026.');
  expect(res.body.result.rows).toEqual([['North', 1200]]);
  expect(ai.planMongoQuery).not.toHaveBeenCalled();
  const query = mongo.runMongoAggregation.mock.calls[0][1];
  expect(query.pipeline[0]).toEqual({ $match: { $and: [
    { status: { $eq: 'completed' } }, { order_date: { $gte: new Date('2026-01-01T00:00:00Z') } },
    { order_date: { $lt: new Date('2026-02-01T00:00:00Z') } },
  ] } });
  expect(query.pipeline.slice(-2)).toEqual([{ $sort: { value: -1, _id: 1 } }, { $limit: 2 }]);
});

test('a clearly unsupported exclusion is explained without a model or database call', async () => {
  const res = await ask('Show completed orders per month excluding North.');
  expect(res.body).toMatchObject({ status: 'CLARIFY', message: expect.stringMatching(/not supported/) });
  expect(ai.planMongoQuery).not.toHaveBeenCalled();
  expect(compileMongoPlan).not.toHaveBeenCalled();
  noQueries();
  const timing = summary(res, { planner_path: 'structured_rule', outcome: 'unsupported', failure_category: 'unsupported_operation' });
  expect(timing.durations_ms).not.toHaveProperty('upstream_request_ms');
  expect(timing.durations_ms).not.toHaveProperty('execution_ms');
});

test('ambiguous ranking asks for the metric without Qwen, compiler or database calls', async () => {
  const res = await ask('Which region performed best?');
  expect(res.body).toMatchObject({ status: 'CLARIFY', message: expect.stringMatching(/record count.*total sales/) });
  expect(ai.planMongoQuery).not.toHaveBeenCalled();
  expect(compileMongoPlan).not.toHaveBeenCalled();
  noQueries();
  const timing = summary(res, { planner_path: 'structured_rule', outcome: 'clarify', failure_category: 'ambiguous' });
  expect(Object.keys(timing.durations_ms).sort()).toEqual(['planning_ms', 'total_ms']);
});

test('unmatched wording calls Qwen once and compiles its plan through the same path', async () => {
  const plan = { collection: 'orders', operation: 'sum', measure_field: 'total', group_by: 'region',
    sort: 'desc', limit: 2, filters: [{ field: 'status', value: 'shipped' }] };
  ai.planMongoQuery.mockResolvedValueOnce(plan);
  const res = await ask('Rank two regions using the value of shipped orders.');
  expect(res.body.status).toBe('EXECUTED');
  expect(ai.planMongoQuery).toHaveBeenCalledTimes(1);
  expect(compileMongoPlan).toHaveBeenCalledTimes(1);
  expect(compileMongoPlan).toHaveBeenCalledWith(plan, schema);
  expect(mongo.runMongoAggregation.mock.calls[0][1].pipeline[0]).toEqual({ $match: { $and: [{ status: { $eq: 'shipped' } }] } });
  summary(res, { planner_path: 'qwen', outcome: 'executed', upstream_http_status: 200 });
});

test('compiler rejection never executes and records only completed stages', async () => {
  ai.planMongoQuery.mockResolvedValueOnce({ collection: 'orders', operation: 'sum', measure_field: 'password_SECRET', filters: [] });
  const res = await ask('Some unsupported wording');
  expect(res.body.status).toBe('CLARIFY');
  noQueries();
  const timing = summary(res, { outcome: 'compilation_rejected', failure_category: 'invalid_plan' });
  expect(timing.durations_ms).toHaveProperty('validation_compile_ms');
  expect(timing.durations_ms).not.toHaveProperty('execution_ms');
  expect(JSON.stringify(summaries())).not.toMatch(/password_SECRET|Some unsupported wording/);
});

test.each([
  [{ code: 'ECONNABORTED' }, 504, 'timeout', /took too long/],
  [{ response: { status: 504 } }, 504, 'timeout', /took too long/],
  [{ response: { status: 503, data: { detail: 'The AI model is busy.' } } }, 503, 'model_busy', /busy/],
  [{ response: { status: 403, data: { detail: 'secret-service-key' } } }, 503, 'auth_configuration', /unavailable/],
  [{ code: 'ECONNREFUSED' }, 503, 'service_unreachable', /unavailable/],
  [{ response: { status: 500, data: { detail: 'raw-model-output' } } }, 503, 'upstream_error', /unavailable/],
  [{ response: { status: 503, data: { detail: 'unrelated failure' } } }, 503, 'upstream_error', /unavailable/],
])('safe planner failure: %j', async (failure, status, category, message) => {
  ai.planMongoQuery.mockRejectedValueOnce(Object.assign(new Error('raw-axios-secret'), failure));
  const res = await ask('Question needing Qwen');
  expect(res.status).toBe(status);
  expect(res.body.message).toMatch(message);
  expect(ai.planMongoQuery).toHaveBeenCalledTimes(1);
  expect(compileMongoPlan).not.toHaveBeenCalled();
  noQueries();
  const timing = summary(res, { planner_path: 'qwen', outcome: 'planner_failed', failure_category: category });
  expect(timing.durations_ms).toHaveProperty('upstream_request_ms');
  expect(timing.durations_ms).not.toHaveProperty('validation_compile_ms');
  expect(timing.durations_ms).not.toHaveProperty('execution_ms');
  expect(JSON.stringify([res.body, summaries()])).not.toMatch(/raw-axios|raw-model-output|secret-service-key/);
});

test('direct count and special sales keep their legacy execution and audit format', async () => {
  const count = await ask('How many orders are there?');
  expect(count.body.result.rows).toEqual([[24]]);
  expect(mongo.countMongoDocuments).toHaveBeenCalledWith(expect.any(Object), 'orders', undefined);
  summary(count, { planner_path: 'direct_rule', outcome: 'executed' });
  const sales = await ask('Total sales by region');
  expect(sales.body.result.rows).toEqual([['North', 1200]]);
  expect(mongo.sumMongoSalesByRegion).toHaveBeenCalledTimes(1);
  expect(mongo.runMongoAggregation).not.toHaveBeenCalled();
  expect(ai.planMongoQuery).not.toHaveBeenCalled();
  const event = await AuditEvent.findOne({ where: { trace_id: sales.body.trace_id, event_type: 'EXECUTED' } });
  expect(event.payload).toMatchObject({ operation: 'sumSalesByRegion', filter: { status: { $in: ['completed', 'shipped'] } } });
});

test('Mongo execution errors still record their attempted execution stage', async () => {
  mongo.runMongoAggregation.mockRejectedValueOnce(new Error('private-mongo-uri'));
  const res = await ask('Show orders per month.');
  expect(res.body.status).toBe('EXEC_FAILED');
  const timing = summary(res, { outcome: 'execution_failed', failure_category: 'execution_error' });
  expect(timing.durations_ms).toHaveProperty('execution_ms');
  expect(JSON.stringify([res.body, summaries()])).not.toContain('private-mongo-uri');
});

test('structured monthly insights pin and replay the stored plan without replanning; stale schema blocks replay', async () => {
  const res = await ask('Show completed orders per month.');
  const pinned = await request(app).post('/api/insights').set(authHeader(admin)).send({
    title: 'Monthly completed orders', trace_id: res.body.trace_id, chart_config: { type: 'bar', x: 0, y: [1] },
  });
  expect(pinned.status).toBe(201);
  const stored = await AuditEvent.findOne({ where: { trace_id: res.body.trace_id, event_type: 'EXECUTED' } });
  expect(stored.payload.mongo_plan).toMatchObject({ time_bucket: 'month', filters: [{ field: 'status', operator: 'eq', value: 'completed' }] });
  jest.clearAllMocks();
  const rerun = () => request(app).post(`/api/queries/${res.body.trace_id}/rerun`).set(authHeader(viewer));
  const replay = await rerun();
  expect(replay.body.status).toBe('EXECUTED');
  expect(compileMongoPlan).toHaveBeenCalledWith(stored.payload.mongo_plan, schema);
  expect(ai.planMongoQuery).not.toHaveBeenCalled();
  expect(mongo.runMongoAggregation).toHaveBeenCalledTimes(1);
  await cache.update({ schema_json: { collections: [] } });
  jest.clearAllMocks();
  expect((await rerun()).body).toMatchObject({ status: 'EXEC_FAILED', suggest_refresh: true });
  noQueries();
  await cache.update({ schema_json: schema });
});

test('a pasted curly-quoted ranking bypasses Qwen end to end', async () => {
  mongo.runMongoAggregation.mockResolvedValueOnce([{ _id: 'North', value: 1200 }]);
  const res = await ask('\u201cShow the top 2 regions by total sales from completed orders in January 2026.\u201d');
  expect(res.body.result.rows).toEqual([['North', 1200]]);
  expect(ai.planMongoQuery).not.toHaveBeenCalled();
  summary(res, { planner_path: 'structured_rule', outcome: 'executed' });
});

test('Python-measured timings are correlated with the same backend trace on failure', async () => {
  ai.planMongoQuery.mockImplementationOnce(async (_question, _collections, _traceId, opts) => {
    opts.onTiming({ model_slot_ms: 0.1, model_load_wait_ms: 0.2, generation_ms: 60001, total_ms: 60005,
      raw_output: 'never-log-this' });
    throw Object.assign(new Error('private service details'), { response: { status: 504 } });
  });
  const res = await ask('An unmatched model question');
  const record = summary(res, { outcome: 'planner_failed', failure_category: 'timeout' });
  expect(record.python_durations_ms).toEqual({ model_slot_ms: 0.1, model_load_wait_ms: 0.2,
    generation_ms: 60001, total_ms: 60005 });
  expect(JSON.stringify(record)).not.toContain('never-log-this');
  noQueries();
});

const evaluation = require('./fixtures/mongo-grammar-cases.cjs');
const { expectedRows, normalizePlan } = require('../../scripts/evaluate-mongo-grammar.cjs');
const { BSON } = require('mongodb');
const evalDocs = evaluation.docs.map(d => BSON.EJSON.deserialize(d));

test.each(evaluation.cases.filter(c => c.expected && c.id !== 'legacy-count'))('generic grammar API route preserves complete plan: $id', async item => {
  const rows = expectedRows(evalDocs, item.expected);
  if (item.expected.group_by) {
    mongo.runMongoAggregation.mockResolvedValueOnce(rows.map(([key, value]) => ({
      _id: item.expected.time_bucket === 'month' ? new Date(key) : key, value,
    })));
  } else {
    mongo.runMongoAggregation.mockResolvedValueOnce([{ _id: null, value: rows[0][0] }]);
    mongo.countMongoDocuments.mockResolvedValue(rows[0][0]);
  }
  const res = await ask(item.question);
  expect(res.body.status).toBe('EXECUTED');
  expect(res.body.result.rows).toEqual(rows);
  expect(ai.planMongoQuery).not.toHaveBeenCalled();
  expect(compileMongoPlan).toHaveBeenCalledTimes(1);
  expect(normalizePlan(compileMongoPlan.mock.calls[0][0])).toEqual(normalizePlan(item.expected));
  summary(res, { outcome: 'executed' });
});

test.each(evaluation.cases.filter(c => ['clarify', 'unsupported'].includes(c.kind)))('non-executing grammar decision: $id', async item => {
  const res = await ask(item.question);
  expect(res.body.status).toBe('CLARIFY');
  expect(ai.planMongoQuery).not.toHaveBeenCalled();
  expect(compileMongoPlan).not.toHaveBeenCalled();
  noQueries();
  summary(res, { outcome: item.kind });
});

test('unknown wording calls Qwen once with relevant context and retains valid explicit constraints', async () => {
  const p = { collection: 'orders', operation: 'count', measure_field: null, group_by: 'region', filters: [
    { field: 'status', value: 'pending' }, { field: 'total', operator: 'gt', value: 3000 },
  ] };
  ai.planMongoQuery.mockResolvedValueOnce(p);
  const res = await ask('Could you count pending orders grouped by region with total greater than 3000?');
  expect(res.body.status).toBe('EXECUTED');
  expect(ai.planMongoQuery).toHaveBeenCalledTimes(1);
  expect(ai.planMongoQuery.mock.calls[0][3].collectionName).toBe('orders');
  expect(compileMongoPlan).toHaveBeenCalledWith(p, schema);
  summary(res, { planner_path: 'qwen', outcome: 'executed' });
});

test.each([
  ['dropped status', p => { p.filters = p.filters.slice(1); }],
  ['dropped numeric threshold', p => { p.filters = p.filters.slice(0, 1); }],
  ['changed strict comparison', p => { p.filters[1].operator = 'gte'; }],
  ['changed grouping', p => { p.group_by = 'status'; }],
  ['invented conflicting condition', p => { p.filters.push({ field: 'status', value: 'completed' }); }],
])('blocks a compiler-valid model plan before execution: %s', async (_label, mutate) => {
  const p = { collection: 'orders', operation: 'count', measure_field: null, group_by: 'region', filters: [
    { field: 'status', operator: 'eq', value: 'pending' }, { field: 'total', operator: 'gt', value: 3000 },
  ] };
  mutate(p); ai.planMongoQuery.mockResolvedValueOnce(p);
  const res = await ask('Could you count pending orders with total greater than 3000, grouped by region?');
  expect(res.body).toMatchObject({ status: 'CLARIFY', message: expect.stringMatching(/explicit|conflicting/) });
  expect(ai.planMongoQuery).toHaveBeenCalledTimes(1);
  expect(compileMongoPlan).not.toHaveBeenCalled();
  noQueries();
  summary(res, { outcome: 'constraint_rejected', failure_category: 'constraint_mismatch' });
  expect(await AuditEvent.count({ where: { trace_id: res.body.trace_id, event_type: 'EXECUTED' } })).toBe(0);
});

test('date and ranking constraints cannot disappear from a fallback plan', async () => {
  const p = { collection: 'orders', operation: 'sum', measure_field: 'total', group_by: 'region', sort: 'desc', limit: 2,
    filters: [{ field: 'status', value: 'pending' }] };
  ai.planMongoQuery.mockResolvedValueOnce(p);
  const res = await ask('Could you show top 2 regions by sum of total from pending orders in January 2026?');
  expect(res.body.status).toBe('CLARIFY');
  expect(ai.planMongoQuery).toHaveBeenCalledTimes(1);
  noQueries();
  summary(res, { outcome: 'constraint_rejected', failure_category: 'constraint_mismatch' });
});
