const schema = { collections: [{ name: 'orders', fields: [
  { name: 'order_date', types: ['date'] }, { name: 'status', types: ['string'] },
  { name: 'region', types: ['string'] }, { name: 'total', types: ['number'] }, { name: 'verified', types: ['boolean'] },
] }] };
const docs = [
  ['North', 4000, 'pending', '2026-01-02', true], ['North', 5000, 'pending', '2026-02-02', false],
  ['South', 1000, 'pending', '2026-01-03', true], ['East', 8000, 'pending', '2026-01-04', false],
  ['South', 9000, 'completed', '2026-02-05', true], ['East', 2000, 'completed', '2026-01-05', true],
  ['North', 500, 'completed', '2026-01-06', false], ['East', 12000, 'shipped', '2026-02-06', true],
].map(([region, total, status, date, verified], i) => ({ _id: i + 1, region, total, status, order_date: { $date: date + 'T00:00:00Z' }, verified }));
const filter = (field, operator, value) => ({ field, operator, value });
const pending = filter('status', 'eq', 'pending');
const completed = filter('status', 'eq', 'completed');
const over = filter('total', 'gt', 3000);
const jan = [filter('order_date', 'gte', '2026-01-01'), filter('order_date', 'lt', '2026-02-01')];
const plan = (operation = 'count', extra = {}) => ({ collection: 'orders', operation, measure_field: operation === 'sum' ? 'total' : null, group_by: null, filters: [], ...extra });
const cases = [
  { id: 'original', question: 'Count pending orders with total greater than 3000, grouped by region.', expected: plan('count', { group_by: 'region', filters: [pending, over] }) },
  { id: 'group-first', question: 'Count pending orders grouped by region with total greater than 3000.', expected: plan('count', { group_by: 'region', filters: [pending, over] }) },
  { id: 'number-paraphrase', question: 'Show the number of pending orders per region where total is above 3000.', expected: plan('count', { group_by: 'region', filters: [pending, over] }) },
  { id: 'sum-filter-group', question: 'Sum total from pending orders with total > 3000 by region.', expected: plan('sum', { group_by: 'region', filters: [pending, over] }) },
  { id: 'inclusive', question: 'Count orders with total at least 4000 by region.', expected: plan('count', { group_by: 'region', filters: [filter('total', 'gte', 4000)] }) },
  { id: 'two-bounds', question: 'Count orders by region where total greater than 1000 and total less than or equal to 8000.', expected: plan('count', { group_by: 'region', filters: [filter('total', 'gt', 1000), filter('total', 'lte', 8000)] }) },
  { id: 'status-month-threshold', question: 'Count pending orders by region with total greater than 3000 in January 2026.', expected: plan('count', { group_by: 'region', filters: [pending, over, ...jan] }) },
  { id: 'monthly-combination', question: 'Count pending orders per month with total greater than 3000.', expected: plan('count', { group_by: 'order_date', time_bucket: 'month', filters: [pending, over] }) },
  { id: 'ranked-count', question: 'Show the top 2 regions by count of pending orders with total greater than 3000.', expected: plan('count', { group_by: 'region', sort: 'desc', limit: 2, filters: [pending, over] }) },
  { id: 'ranked-sum', question: 'Show the bottom 2 regions by sum of total from completed orders in January 2026.', expected: plan('sum', { group_by: 'region', sort: 'asc', limit: 2, filters: [completed, ...jan] }) },
  { id: 'explicit-sort', question: 'Sum total from orders by region, sorted descending.', expected: plan('sum', { group_by: 'region', sort: 'desc', filters: [] }) },
  { id: 'boolean', question: 'Count orders grouped by region where verified equals true.', expected: plan('count', { group_by: 'region', filters: [filter('verified', 'eq', true)] }) },
  { id: 'explicit-date', question: 'Count orders where order_date >= 2026-01-01 and order_date < 2026-02-01 by region.', expected: plan('count', { group_by: 'region', filters: jan }) },
  { id: 'quoted-value', question: 'Count orders with region equals "North" and total > 3000.', expected: plan('count', { filters: [filter('region', 'eq', 'North'), over] }) },
  { id: 'legacy-count', question: 'How many orders are there?', expected: plan() },
  { id: 'legacy-monthly', question: 'Show the number of orders per month.', expected: plan('count', { group_by: 'order_date', time_bucket: 'month' }) },
  { id: 'legacy-completed-monthly', question: 'Show completed orders per month.', expected: plan('count', { group_by: 'order_date', time_bucket: 'month', filters: [completed] }) },
  { id: 'legacy-ranking', question: 'Show the top 2 regions by total sales from completed orders in January 2026.', expected: plan('sum', { group_by: 'region', sort: 'desc', limit: 2, filters: [completed, ...jan] }) },
  { id: 'legacy-value', question: 'Show the top 2 regions by total order value.', expected: plan('sum', { group_by: 'region', sort: 'desc', limit: 2 }) },
  { id: 'legacy-sales', question: 'Total sales by region', legacySales: true },
  { id: 'ambiguous-metric', question: 'Which region performed best?', kind: 'clarify' },
  { id: 'unsupported-median', question: 'Show median total from orders by region.', kind: 'unsupported' },
  { id: 'unsupported-average', question: 'Calculate average total from orders.', kind: 'unsupported' },
  { id: 'exclusion', question: 'Count pending orders grouped by region excluding North.', kind: 'unsupported' },
  { id: 'negation', question: 'Count not completed orders per month.', kind: 'unsupported' },
  { id: 'conflicting-status', question: 'Count pending orders with status equals completed by region.', kind: 'clarify' },
  { id: 'conflicting-bounds', question: 'Count orders with total > 3000 and total <= 1000.', kind: 'clarify' },
  { id: 'conflicting-sort', question: 'Show top 2 regions by total order value, lowest first.', kind: 'clarify' },
  { id: 'extra-time-range', question: 'Count orders in January 2026 and in February 2026 by region.', kind: 'clarify' },
  { id: 'fallback-polite', question: 'Could you count pending orders with total greater than 3000 grouped by region?', kind: 'unmatched' },
];
module.exports = { schema, docs, cases };
