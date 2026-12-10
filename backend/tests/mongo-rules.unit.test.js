const { planMongoRules, matchDirectMongoRule } = require('../src/services/mongoRulesPlanner');
const { compileMongoPlan } = require('../src/services/mongoPlan');
const schema = { collections: [{ name: 'orders', fields: [
  { name: 'order_date', types: ['date'] }, { name: 'status', types: ['string'] },
  { name: 'region', types: ['string'] }, { name: 'total', types: ['number'] },
] }] };

const planned = question => {
  const result = planMongoRules(question, schema);
  expect(result.kind).toBe('planned');
  return result.plan;
};

test.each([
  ['Show the number of orders per month.', []],
  ['Show completed orders per month.', [{ field: 'status', operator: 'eq', value: 'completed' }]],
])('monthly count: %s', (question, filters) => {
  const plan = planned(question);
  expect(plan).toEqual({ collection: 'orders', operation: 'count', measure_field: null,
    group_by: 'order_date', time_bucket: 'month', filters });
  const compiled = compileMongoPlan(plan, schema);
  expect(compiled.pipeline).toContainEqual({ $group: {
    _id: { $dateTrunc: { date: '$order_date', unit: 'month', timezone: 'UTC' } }, value: { $sum: 1 },
  } });
  expect(compiled.pipeline.at(-2)).toEqual({ $sort: { _id: 1 } });
  if (filters.length) expect(compiled.pipeline[0]).toEqual({ $match: { $and: [{ status: { $eq: 'completed' } }] } });
});

test('ranked monthly sales preserve every constraint and compile to exact UTC dates', () => {
  const plan = planned('Show the top 2 regions by total sales from completed orders in January 2026.');
  expect(plan).toEqual({ collection: 'orders', operation: 'sum', measure_field: 'total', group_by: 'region',
    sort: 'desc', limit: 2, filters: [
      { field: 'status', operator: 'eq', value: 'completed' },
      { field: 'order_date', operator: 'gte', value: '2026-01-01' },
      { field: 'order_date', operator: 'lt', value: '2026-02-01' },
    ] });
  expect(compileMongoPlan(plan, schema).pipeline).toEqual([
    { $match: { $and: [{ status: { $eq: 'completed' } },
      { order_date: { $gte: new Date('2026-01-01T00:00:00Z') } },
      { order_date: { $lt: new Date('2026-02-01T00:00:00Z') } }] } },
    { $group: { _id: '$region', value: { $sum: '$total' } } },
    { $sort: { value: -1, _id: 1 } }, { $limit: 2 },
  ]);
});

test('bottom ranking and December carry the end bound into the next year', () => {
  const plan = planned('Show bottom 3 regions by total sales from shipped orders in December 2026, lowest sales first.');
  expect(plan).toMatchObject({ sort: 'asc', limit: 3 });
  expect(plan.filters).toContainEqual({ field: 'order_date', operator: 'lt', value: '2027-01-01' });
});

test.each([
  ['Show completed orders per month where total is greater than 500.', 'planned'],
  ['Show orders per month excluding cancelled orders.', 'unsupported'],
  ['Show the number of orders per month in 2026.', 'planned'],
  ['Show the top 2 regions by total sales from completed orders in January 2026 excluding North.', 'unsupported'],
  ['Show top 2 regions by total sales from completed orders in January 2026, lowest sales first.', 'clarify'],
  ['Show top 2 regions by total sales from completed orders in Smarch 2026.', 'clarify'],
  ['Show top 0 regions by total sales from completed orders in January 2026.', 'clarify'],
  ['Show top 101 regions by total sales from completed orders in January 2026.', 'clarify'],
  ['Show not completed orders per month.', 'unsupported'],
])('never partially interprets: %s', (question, kind) => {
  const result = planMongoRules(question, schema);
  expect(result.kind).toBe(kind);
  if (question.includes('greater than 500')) expect(result.plan.filters).toContainEqual({ field: 'total', operator: 'gt', value: 500 });
  if (question.endsWith('in 2026.')) expect(result.plan.filters).toEqual([
    { field: 'order_date', operator: 'gte', value: '2026-01-01' }, { field: 'order_date', operator: 'lt', value: '2027-01-01' },
  ]);
  expect(matchDirectMongoRule(question, schema)).toBeNull();
});

test('ambiguous performance ranking asks for a metric', () => {
  expect(planMongoRules('Which region performed best?', schema)).toEqual({
    kind: 'clarify', message: expect.stringMatching(/record count.*total sales/),
  });
});

test('missing or multiple date fields do not guess the monthly meaning', () => {
  expect(planMongoRules('Show orders per month.', { collections: [{ name: 'orders', fields: [] }] }).kind).toBe('clarify');
  const multiple = structuredClone(schema);
  multiple.collections[0].fields.push({ name: 'shipped_date', types: ['date'] });
  expect(planMongoRules('Show orders per month.', multiple).kind).toBe('clarify');
});

test('missing collections and status fields do not produce executable plans', () => {
  expect(planMongoRules('Show customers per month.', schema).kind).toBe('unmatched');
  const missing = structuredClone(schema);
  missing.collections[0].fields = missing.collections[0].fields.filter(f => f.name !== 'status');
  expect(planMongoRules('Show completed orders per month.', missing).kind).toBe('clarify');
});

test('existing date-filtered and grouped-date-filtered counts keep numeric, date and status filters', () => {
  const question = 'Count completed orders in each region where total is greater than 500 and order_date is in January 2026.';
  const plan = planned(question);
  expect(plan).toMatchObject({ operation: 'count', group_by: 'region' });
  expect(plan.filters).toEqual(expect.arrayContaining([
    { field: 'total', operator: 'gt', value: 500 },
    { field: 'order_date', operator: 'gte', value: '2026-01-01' },
    { field: 'order_date', operator: 'lt', value: '2026-02-01' },
    { field: 'status', operator: 'eq', value: 'completed' },
  ]));
  expect(plan.filters).toHaveLength(4);
  expect(planned('Count orders with a total greater than 500 and an order_date in January 2026.'))
    .toMatchObject({ group_by: null, filters: plan.filters.filter(f => f.field !== 'status') });
});

test('existing direct shortcuts still recognize only complete supported questions', () => {
  expect(matchDirectMongoRule('How many orders are there?', schema)).toMatchObject({ collection: { name: 'orders' }, salesByRegion: false });
  expect(matchDirectMongoRule('How many orders are completed?', schema).statusFilter).toBe('completed');
  expect(matchDirectMongoRule('Total sales by region', schema).salesByRegion).toBe(true);
  expect(matchDirectMongoRule('How many orders are completed excluding North?', schema)).toBeNull();
});

test.each([
  ['\u201c', '\u201d'], ['"', '"'], ["'", "'"], ['\u2018', '\u2019'],
])('a matching %s...%s wrapper preserves the complete ranking plan', (open, close) => {
  const question = 'Show the top 2 regions by total sales from completed orders in January 2026.';
  expect(planMongoRules(open + question + close, schema)).toEqual(planMongoRules(question, schema));
  expect(matchDirectMongoRule(open + 'How many orders are there?' + close, schema))
    .toMatchObject({ collection: { name: 'orders' } });
  expect(planMongoRules(open + 'Show completed orders per month excluding North.' + close, schema).kind).toBe('unsupported');
});

test('top regions by total order value ranks all orders without inventing a status or date filter', () => {
  const plan = planned('Show the top 2 regions by total order value.');
  expect(plan).toEqual({ collection: 'orders', operation: 'sum', measure_field: 'total', group_by: 'region',
    sort: 'desc', limit: 2, filters: [] });
  expect(compileMongoPlan(plan, schema)).toEqual({ collection: 'orders', pipeline: [
    { $group: { _id: '$region', value: { $sum: '$total' } } },
    { $sort: { value: -1, _id: 1 } }, { $limit: 2 },
  ] });
  expect(planned('\u201cShow the top 2 regions by total order value.\u201d')).toEqual(plan);
});

test('order-value ranking preserves explicit status and month and supports bottom ranking', () => {
  const plan = planned('Show the bottom 3 regions by total order value from completed orders in January 2026.');
  expect(plan).toEqual({ collection: 'orders', operation: 'sum', measure_field: 'total', group_by: 'region',
    sort: 'asc', limit: 3, filters: [
      { field: 'status', operator: 'eq', value: 'completed' },
      { field: 'order_date', operator: 'gte', value: '2026-01-01' },
      { field: 'order_date', operator: 'lt', value: '2026-02-01' },
    ] });
});

test.each([
  ['Show the top 2 regions by total order value excluding cancelled orders.', 'unsupported'],
  ['Show the top 2 regions by total order value where total exceeds 500.', 'planned'],
  ['Show the top 2 regions by total order value from not completed orders.', 'unsupported'],
  ['Show the top 2 regions by total order value in January 2026 excluding North.', 'unsupported'],
  ['Show the top 2 regions by total order value in Smarch 2026.', 'clarify'],
  ['Show the top 101 regions by total order value.', 'clarify'],
])('order-value ranking never drops additional constraints: %s', (question, kind) => {
  const result = planMongoRules(question, schema);
  expect(result.kind).toBe(kind);
  if (kind === 'planned') expect(result.plan.filters).toEqual([{ field: 'total', operator: 'gt', value: 500 }]);
});

test('order-value rules require the actual region and total fields from the cached schema', () => {
  const missing = structuredClone(schema);
  missing.collections[0].fields = missing.collections[0].fields.filter(f => f.name !== 'total');
  expect(planMongoRules('Show the top 2 regions by total order value.', missing).kind).toBe('clarify');
});
