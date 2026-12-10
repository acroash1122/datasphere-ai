const { planMongoRules, reviewMongoPlan } = require('../src/services/mongoRulesPlanner');
const { compileMongoPlan } = require('../src/services/mongoPlan');
const development = require('./fixtures/mongo-grammar-cases.cjs');
const holdout = require('./fixtures/mongo-grammar-holdout.json');
const { normalizePlan } = require('../../scripts/evaluate-mongo-grammar.cjs');

for (const [name, fixture] of [['development', development], ['held-out second schema', holdout]]) {
  describe(name, () => {
    test.each(fixture.cases.filter(c => !c.legacySales && c.id !== 'legacy-count'))('$id: $question', item => {
      const decision = planMongoRules(item.question, fixture.schema);
      expect(decision.kind).toBe(item.kind ?? 'planned');
      if (item.expected) {
        expect(normalizePlan(decision.plan)).toEqual(normalizePlan(item.expected));
        expect(() => compileMongoPlan(decision.plan, fixture.schema)).not.toThrow();
      }
    });
  });
}
const { schema } = development;
const fallback = 'Could you count pending orders with total greater than 3000, grouped by region?';
const facts = () => {
  const decision = planMongoRules(fallback, schema);
  expect(decision.kind).toBe('unmatched');
  return decision.constraints;
};
const correctPlan = () => ({ collection: 'orders', operation: 'count', measure_field: null, group_by: 'region', filters: [
  { field: 'status', operator: 'eq', value: 'pending' }, { field: 'total', operator: 'gt', value: 3000 },
] });

test('partial interpretation retains the known facts for Qwen checking', () => {
  expect(facts()).toEqual({ collection: 'orders', operation: 'count', measure_field: null, group_by: 'region', filters: correctPlan().filters });
  expect(reviewMongoPlan(correctPlan(), facts())).toEqual({ ok: true });
});

test.each([
  ['drops status', p => { p.filters = p.filters.slice(1); }],
  ['drops threshold', p => { p.filters = p.filters.slice(0, 1); }],
  ['changes strictness', p => { p.filters[1].operator = 'gte'; }],
  ['changes threshold', p => { p.filters[1].value = 300; }],
  ['changes collection', p => { p.collection = 'customers'; }],
  ['changes operation', p => { p.operation = 'sum'; p.measure_field = 'total'; }],
  ['changes grouping', p => { p.group_by = 'status'; }],
  ['adds conflicting status', p => { p.filters.push({ field: 'status', value: 'completed' }); }],
])('rejects a compiler-expressible wrong plan: %s', (_name, mutate) => {
  const p = correctPlan(); mutate(p);
  expect(reviewMongoPlan(p, facts()).ok).toBe(false);
});

test('ranking, bucket and date boundaries are checked independently of the model wording', () => {
  const question = 'Could you show top 2 regions by sum of total from pending orders in January 2026?';
  const constraints = planMongoRules(question, schema).constraints;
  const expected = planMongoRules('Show top 2 regions by sum of total from pending orders in January 2026.', schema).plan;
  const explicit = { ...expected, filters: expected.filters };
  expect(constraints).toMatchObject({ collection: 'orders', limit: 2, sort: 'desc', group_by: 'region' });
  expect(reviewMongoPlan({ ...expected, limit: 3 }, constraints).ok).toBe(false);
  expect(reviewMongoPlan({ ...explicit, limit: 3 }, explicit).ok).toBe(false);
  expect(reviewMongoPlan({ ...explicit, sort: 'asc' }, explicit).ok).toBe(false);
  expect(reviewMongoPlan({ ...explicit, filters: explicit.filters.slice(0, 2) }, explicit).ok).toBe(false);
  expect(reviewMongoPlan({ ...explicit, time_bucket: 'month' }, { time_bucket: 'month' }).ok).toBe(true);
  expect(reviewMongoPlan(explicit, { time_bucket: 'month' }).ok).toBe(false);
});

test.each([
  ['Count orders with total >= "3000".', 'clarify'],
  ['Sum status from orders.', 'clarify'],
  ['Count orders where status equals null.', 'unsupported'],
  ['Count orders where verified > true.', 'unsupported'],
  ['Count orders by region per month.', 'unsupported'],
  ['Sum total from orders by region, sorted by region descending.', 'unsupported'],
  ['Count orders where total > 100 and total <= 100.', 'clarify'],
  ['Count orders where order_date > 2026-02-30.', 'clarify'],
  ['Count orders by region highest total first.', 'clarify'],
])('does not guess types or expand the compiler: %s', (question, kind) => {
  expect(planMongoRules(question, schema).kind).toBe(kind);
});

test('exact field names take precedence over generated plural aliases', () => {
  const alternate = structuredClone(schema);
  alternate.collections[0].fields.push({ name: 'regions', types: ['string'] });
  expect(planMongoRules('Count orders by regions.', alternate).plan.group_by).toBe('regions');
});

test('exact collection names take precedence over singular aliases', () => {
  const alternate = structuredClone(schema);
  alternate.collections.push({ ...structuredClone(schema.collections[0]), name: 'order' });
  expect(planMongoRules('Count order by region.', alternate).plan.collection).toBe('order');
});

test('ambiguous schema choices and date fields request clarification', () => {
  const alternate = structuredClone(schema);
  alternate.collections.push({ name: 'invoices', fields: [{ name: 'total', types: ['number'] }, { name: 'region', types: ['string'] }] });
  expect(planMongoRules('Sum total by region.', alternate).kind).toBe('clarify');
  const multipleDates = structuredClone(schema);
  multipleDates.collections[0].fields.push({ name: 'shipped_at', types: ['date'] });
  expect(planMongoRules('Count orders per month.', multipleDates).kind).toBe('clarify');
});
