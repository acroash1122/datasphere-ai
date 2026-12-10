jest.mock('axios', () => ({ post: jest.fn() }));
const axios = require('axios');
const { planMongoQuery } = require('../src/services/aiPipeline.service');
const { readMongoTimingHeader } = require('../src/services/mongoTiming');
const traceId = 'c88e05da-e789-4018-a7b0-9ca870700349';
const headers = { 'x-mongo-planner-timing': JSON.stringify({ model_load_wait_ms: 2, generation_ms: 30,
  total_ms: 35, raw_model_output: 'secret', model_slot_ms: -1 }) };
beforeEach(() => jest.clearAllMocks());

test('successful planner requests retain the plan and pass only safe measured timings', async () => {
  const plan = { collection: 'orders', operation: 'count', filters: [] };
  axios.post.mockResolvedValueOnce({ data: { plan }, headers });
  const onTiming = jest.fn();
  expect(await planMongoQuery('Count orders', [{ name: 'orders' }], traceId, { onTiming })).toBe(plan);
  expect(onTiming).toHaveBeenCalledWith({ model_load_wait_ms: 2, generation_ms: 30, total_ms: 35 });
  expect(axios.post.mock.calls[0][2].headers['X-Trace-Id']).toBe(traceId);
});

test('timeout responses preserve Python timings without swallowing the service failure', async () => {
  const failure = Object.assign(new Error('private'), { response: { status: 504, headers } });
  axios.post.mockRejectedValueOnce(failure);
  const onTiming = jest.fn();
  await expect(planMongoQuery('Question', [{ name: 'orders' }], traceId, { onTiming })).rejects.toBe(failure);
  expect(onTiming).toHaveBeenCalledTimes(1);
  expect(onTiming).toHaveBeenCalledWith({ model_load_wait_ms: 2, generation_ms: 30, total_ms: 35 });
});

test.each(['not-json', 'null', '[]', '{"generation_ms":"secret"}', 'x'.repeat(2049)])('ignores untrusted timing headers: %s', raw => {
  expect(readMongoTimingHeader({ 'x-mongo-planner-timing': raw })).toBeUndefined();
});

test('schema context honors a confidently resolved collection even when its wording is an alias', async () => {
  axios.post.mockResolvedValueOnce({ data: { plan: null }, headers: {} });
  await planMongoQuery('Could you count a pending order?', [{ name: 'orders' }, { name: 'customers' }], traceId, { collectionName: 'orders' });
  expect(axios.post.mock.calls[0][1].collections).toEqual([{ name: 'orders' }]);
});
