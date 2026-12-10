// Pure interpretation only. All planned output still goes through mongoPlan.js.
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december'];
const UNMATCHED = Object.freeze({ kind: 'unmatched' });

function monthRange(monthName, year) {
  const month = MONTHS.indexOf(monthName.toLowerCase());
  const y = Number(year);
  if (month < 0 || y < 1000 || y > 9998) return null;
  const boundary = offset => new Date(Date.UTC(y, month + offset, 1)).toISOString().slice(0, 10);
  return { start: boundary(0), end: boundary(1) };
}

function dateFilters(field, range) {
  return [
    { field, operator: 'gte', value: range.start },
    { field, operator: 'lt', value: range.end },
  ];
}

// A copied question may include matching quotation marks around the whole
// sentence. Strip only that wrapper; quoted values and extra constraints inside
// the question remain untouched.
function normalizeQuestion(question) {
  const text = question.trim();
  const pairs = new Map([['"', '"'], ["'", "'"], ['\u201c', '\u201d'], ['\u2018', '\u2019']]);
  return text.length >= 2 && pairs.get(text[0]) === text.at(-1)
    ? text.slice(1, -1).trim() : text;
}

// Existing shortcuts retain their execution/audit format, including the
// completed + shipped status set for the special sales-by-region question.
function matchDirectMongoRule(question, schema) {
  question = normalizeQuestion(question);
  const match = /^how many\s+(.+?)\s+are\s+(there|completed|pending|shipped|cancelled)\??$/i.exec(question.trim());
  const salesByRegion = /^(?:show\s+)?total\s+sales\s+by\s+region[.?!]?$/i.test(question.trim());
  const collectionName = salesByRegion ? 'orders' : match?.[1].trim();
  const collection = schema?.collections?.find(({ name }) => name === collectionName);
  if (!salesByRegion && !collection) return null;
  const requestedStatus = match?.[2].toLowerCase();
  return { collection, salesByRegion, statusFilter: requestedStatus === 'there' ? undefined : requestedStatus };
}

function parseMonthlyMongoCount(question) {
  const match = /^count\s+(\w+)\s+with\s+(?:a\s+)?(\w+)\s+greater\s+than\s+(\d+(?:\.\d+)?)\s+and\s+(?:an?\s+)?(\w+)\s+in\s+([a-z]+)\s+(\d{4})[.!?]?$/i.exec(question);
  if (!match) return null;
  const [, collection, field, amount, dateField, month, year] = match;
  const range = monthRange(month, year);
  if (!range || !Number.isFinite(Number(amount))) return null;
  return { collection, operation: 'count', measure_field: null, group_by: null,
    filters: [{ field, operator: 'gt', value: Number(amount) }, ...dateFilters(dateField, range)] };
}

function parseGroupedMonthlyMongoCount(question) {
  const match = /^count\s+(?:(completed|pending|shipped|cancelled)\s+)?([a-z_]\w*)\s+(?:in\s+each|by)\s+([a-z_]\w*)\s+where\s+([a-z_]\w*)\s+(?:is\s+)?greater\s+than\s+(\d+(?:\.\d+)?)\s+and\s+([a-z_]\w*)\s+(?:is\s+)?in\s+([a-z]+)\s+(\d{4})[.?!]?$/i.exec(question);
  if (!match) return null;
  const [, status, collection, group, field, amount, dateField, month, year] = match;
  const range = monthRange(month, year);
  if (!range || !Number.isFinite(Number(amount))) return null;
  return { collection, operation: 'count', measure_field: null, group_by: group,
    filters: [{ field, operator: 'gt', value: Number(amount) }, ...dateFilters(dateField, range),
      ...(status ? [{ field: 'status', operator: 'eq', value: status.toLowerCase() }] : [])] };
}

function parseMonthlyRegionSalesRanking(question) {
  const match = /^(?:show\s+)?(?:the\s+)?(top|bottom)\s+(\d+)\s+regions\s+by\s+total\s+sales\s+from\s+(completed|pending|shipped|cancelled)\s+orders\s+in\s+([a-z]+)\s+(\d{4})(?:,\s*(highest|lowest)\s+sales\s+first)?[.!?]?$/i.exec(question);
  if (!match) return null;
  const [, rank, size, status, month, year, explicitOrder] = match;
  const highestFirst = rank.toLowerCase() === 'top';
  const limit = Number(size);
  const range = monthRange(month, year);
  if (!range || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      (explicitOrder && explicitOrder.toLowerCase() !== (highestFirst ? 'highest' : 'lowest'))) return null;
  return { collection: 'orders', operation: 'sum', measure_field: 'total', group_by: 'region',
    sort: highestFirst ? 'desc' : 'asc', limit,
    filters: [{ field: 'status', operator: 'eq', value: status.toLowerCase() }, ...dateFilters('order_date', range)] };
}

// Order value means orders.total across every status unless the question
// explicitly supplies a status/date filter. Do not inherit the legacy sales
// shortcut's completed + shipped restriction.
function parseRegionOrderValueRanking(question) {
  const match = /^(?:show\s+)?(?:the\s+)?(top|bottom)\s+(\d+)\s+regions\s+by\s+total\s+order\s+value(?:\s+from\s+(completed|pending|shipped|cancelled)\s+orders)?(?:\s+in\s+([a-z]+)\s+(\d{4}))?[.!?]?$/i.exec(question);
  if (!match) return null;
  const [, rank, size, status, month, year] = match;
  const limit = Number(size);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return null;
  const range = month ? monthRange(month, year) : null;
  if (month && !range) return null;
  return { collection: 'orders', operation: 'sum', measure_field: 'total', group_by: 'region',
    sort: rank.toLowerCase() === 'top' ? 'desc' : 'asc', limit,
    filters: [
      ...(status ? [{ field: 'status', operator: 'eq', value: status.toLowerCase() }] : []),
      ...(range ? dateFilters('order_date', range) : []),
    ],
  };
}

function clarify(message) { return { kind: 'clarify', message }; }

// Resolve identifiers only from the cached schema. Type/operator checks remain
// the compiler's responsibility, for rules and Qwen alike.
function resolvePlan(plan, schema) {
  const collections = schema?.collections ?? [];
  const collection = collections.find(item => item.name === plan.collection);
  if (!collection) return UNMATCHED;
  const required = [plan.measure_field, plan.group_by, ...plan.filters.map(f => f.field)].filter(Boolean);
  if (required.some(name => !collection.fields?.some(field => field.name === name))) return UNMATCHED;
  return { kind: 'planned', plan };
}

function planMongoRules(question, schema) {
  const text = normalizeQuestion(question);
  // Ranking without a metric has no single correct interpretation. Do not
  // route this phrase to a model that might invent one.
  if (/^(?:which|what)\s+region\s+perform(?:ed|s)\s+(?:best|worst)[.!?]?$/i.test(text)) {
    return clarify('Which metric should rank the regions: order count or total sales?');
  }

  const existing = parseMonthlyRegionSalesRanking(text)
    ?? parseRegionOrderValueRanking(text)
    ?? parseGroupedMonthlyMongoCount(text) ?? parseMonthlyMongoCount(text);
  if (existing) return resolvePlan(existing, schema);

  // Anchored grammar: an extra condition, negation, or time range is never
  // silently discarded. Unrecognized wording gets one Qwen attempt instead.
  const monthly = /^(?:show\s+(?:the\s+)?)?(?:(?:number|count)\s+of\s+|count\s+)?(?:(completed|pending|shipped|cancelled)\s+)?([a-z_]\w*)\s+(?:per|by|in\s+each)\s+month[.!?]?$/i.exec(text);
  if (!monthly) return UNMATCHED;
  const [, status, name] = monthly;
  const candidates = (schema?.collections ?? []).filter(c => c.name.toLowerCase() === name.toLowerCase());
  if (candidates.length !== 1) return UNMATCHED;
  const collection = candidates[0];
  const dates = collection.fields?.filter(field => field.types?.includes('date')) ?? [];
  if (dates.length !== 1) return clarify(`Which date field in ${collection.name} should define each month?`);
  if (status && !collection.fields?.some(field => field.name === 'status')) return UNMATCHED;
  return { kind: 'planned', plan: {
    collection: collection.name, operation: 'count', measure_field: null,
    group_by: dates[0].name, time_bucket: 'month',
    // No aggregate-value sort: the shared compiler orders month keys ascending.
    filters: status ? [{ field: 'status', operator: 'eq', value: status.toLowerCase() }] : [],
  } };
}

module.exports = { planMongoRules, matchDirectMongoRule };
