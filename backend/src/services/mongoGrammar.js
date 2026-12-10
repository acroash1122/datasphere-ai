// Bounded, compositional MongoDB interpretation. This module has no I/O.
// Every accepted token belongs to an operation, entity, filter, group, date,
// ordering clause, or documented connective. The compiler remains authoritative.
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const STATUSES = new Set(['pending', 'completed', 'shipped', 'cancelled', 'paid', 'unpaid', 'open', 'closed', 'active', 'inactive', 'approved', 'rejected']);
const COMPARISONS = [
  ['is greater than or equal to', 'gte'], ['greater than or equal to', 'gte'], ['is less than or equal to', 'lte'], ['less than or equal to', 'lte'],
  ['on or after', 'gte'], ['on or before', 'lte'], ['is greater than', 'gt'], ['is less than', 'lt'],
  ['is equal to', 'eq'], ['greater than', 'gt'], ['more than', 'gt'], ['less than', 'lt'], ['fewer than', 'lt'],
  ['at least', 'gte'], ['at most', 'lte'], ['equal to', 'eq'], ['equals', 'eq'], ['above', 'gt'], ['over', 'gt'], ['exceeds', 'gt'], ['exceeding', 'gt'],
  ['below', 'lt'], ['under', 'lt'], ['after', 'gt'], ['before', 'lt'], ['since', 'gte'], ['>=', 'gte'], ['<=', 'lte'], ['>', 'gt'], ['<', 'lt'], ['=', 'eq'], ['is', 'eq'],
].map(([phrase, operator]) => ({ words: phrase.split(' '), operator }));
const FILLER = new Set(['please', 'show', 'calculate', 'the', 'a', 'an', 'of', 'from', 'for', 'with', 'where', 'and', ',']);
class InterpretationIssue extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}
const clarify = message => { throw new InterpretationIssue('clarify', message); };
const unsupported = message => { throw new InterpretationIssue('unsupported', message); };
const words = text => text.toLowerCase().split(/\s+/);
const scalarTypes = field => (field?.types ?? []).filter(t => t !== 'null');
const hasType = (field, allowed) => scalarTypes(field).length > 0 && scalarTypes(field).every(t => allowed.includes(t));

function tokenize(question) {
  const pattern = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\d{4}-\d{2}-\d{2}|>=|<=|!=|<>|-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?|[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*|\S/g;
  const out = [...question.matchAll(pattern)].map(m => ({ raw: m[0], lower: m[0].toLowerCase(), quoted: /^['"]/.test(m[0]) }));
  while (out.length && /^[.!?]$/.test(out.at(-1).raw)) out.pop();
  return out;
}
function phraseAt(tokens, index, phrase) {
  const parts = Array.isArray(phrase) ? phrase : words(phrase);
  return parts.every((word, n) => tokens[index + n]?.lower === word && !tokens[index + n]?.quoted);
}
function monthRange(name, year) {
  const month = MONTHS.indexOf(name.toLowerCase());
  const y = Number(year);
  if (month < 0 || !Number.isInteger(y) || y < 1000 || y > 9998) clarify('Which valid month and four-digit year should be used?');
  const boundary = offset => new Date(Date.UTC(y, month + offset, 1)).toISOString().slice(0, 10);
  return [boundary(0), boundary(1)];
}
function aliasesForField(collection, field) {
  const display = field.name.replace(/_/g, ' ');
  const entries = [{ phrase: field.name, priority: 0 }, { phrase: collection.name + '.' + field.name, priority: 0 },
    { phrase: display, priority: 1 }, { phrase: field.name + 's', priority: 2 },
    { phrase: collection.name.replace(/s$/, '') + ' ' + display, priority: 2 }];
  if (collection.name === 'orders' && field.name === 'total') {
    for (const phrase of ['order value', 'sales', 'revenue']) entries.push({ phrase, priority: 2 });
  }
  return entries.map(a => ({ ...a, words: words(a.phrase), field }));
}
function resolveField(tokens, index, collection, aliases) {
  const matches = (aliases ?? (collection.fields ?? []).flatMap(field => aliasesForField(collection, field)))
    .filter(a => phraseAt(tokens, index, a.words)).sort((a, b) => a.priority - b.priority || b.words.length - a.words.length);
  if (!matches.length) return null;
  const best = matches[0];
  const ties = matches.filter(a => a.priority === best.priority && a.words.length === best.words.length);
  if (new Set(ties.map(a => a.field.name)).size > 1) clarify('Which exact field should be used? More than one schema field matches that wording.');
  return { field: best.field, length: best.words.length };
}
function dateField(collection) {
  const dates = (collection.fields ?? []).filter(f => hasType(f, ['date']));
  if (dates.length !== 1) clarify(`Which date field in ${collection.name} should define the time period?`);
  return dates[0];
}
function statusField(collection) {
  const exact = collection.fields?.find(f => f.name === 'status');
  const field = exact ?? collection.fields?.find(f => f.name === 'state');
  if (!field || !hasType(field, ['string'])) clarify(`Which text status field in ${collection.name} should be filtered?`);
  return field;
}
function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
function readValue(token, field, operator) {
  if (!token) clarify('What value should the field be compared with?');
  if (!token.quoted && token.lower === 'null') unsupported('Null-value comparisons are not supported by the current MongoDB plan contract.');
  let value;
  if (token.quoted) {
    value = token.raw[0] === '"' ? JSON.parse(token.raw) : token.raw.slice(1, -1).replace(/\\'/g, "'");
  } else if (/^-?\d+(?:\.\d+)?$/.test(token.raw.replace(/,/g, ''))) value = Number(token.raw.replace(/,/g, ''));
  else if (['true', 'false'].includes(token.lower)) value = token.lower === 'true';
  else value = token.raw;
  if (hasType(field, ['date'])) {
    if (typeof value !== 'string' || !validDate(value)) clarify(`Use a valid YYYY-MM-DD value for ${field.name}.`);
  } else if (!hasType(field, [typeof value]) || (typeof value === 'number' && !Number.isFinite(value))) {
    clarify(`Use a ${scalarTypes(field).join(' or ')} value for ${field.name}.`);
  }
  if (operator !== 'eq' && !hasType(field, ['number', 'date'])) unsupported('Range comparisons currently require a numeric or date field.');
  return value;
}
function filtersConflict(filters) {
  for (const name of new Set(filters.map(f => f.field))) {
    const subset = filters.filter(f => f.field === name);
    const eqs = subset.filter(f => f.operator === 'eq');
    if (new Set(eqs.map(f => JSON.stringify(f.value))).size > 1) return true;
    const satisfies = (value, f) => ({ eq: value === f.value, gt: value > f.value, gte: value >= f.value, lt: value < f.value, lte: value <= f.value })[f.operator];
    if (eqs.length && !subset.every(f => satisfies(eqs[0].value, f))) return true;
    for (const lower of subset.filter(f => ['gt', 'gte'].includes(f.operator))) {
      for (const upper of subset.filter(f => ['lt', 'lte'].includes(f.operator))) {
        if (lower.value > upper.value || (lower.value === upper.value && (lower.operator === 'gt' || upper.operator === 'lt'))) return true;
      }
    }
  }
  return false;
}

function interpretMongoQuestion(question, schema) {
  const tokens = tokenize(question);
  const used = tokens.map(() => false);
  const aliases = new Map((schema?.collections ?? []).map(c => [c, (c.fields ?? []).flatMap(f => aliasesForField(c, f))]));
  const resolve = (index, c) => resolveField(tokens, index, c, aliases.get(c));
  const mark = (i, length) => { for (let n = i; n < i + length; n++) used[n] = true; };
  const constraints = { filters: [] };
  let collection;
  let operation;
  let measure = null;
  let group = null;
  let bucket;
  let sort;
  let limit;
  const addFilter = filter => {
    if (!constraints.filters.some(f => JSON.stringify(f) === JSON.stringify(filter))) constraints.filters.push(filter);
  };
  const setGroup = name => {
    if (group && group !== name) unsupported('This MongoDB planner currently supports one grouping field at a time.');
    group = name; constraints.group_by = name;
  };
  const setSort = direction => {
    if (sort && sort !== direction) clarify('The ranking and sort directions conflict. Should the values be highest first or lowest first?');
    sort = direction; constraints.sort = direction;
  };
  const setOperation = value => { operation = value; constraints.operation = value; if (value === 'count') constraints.measure_field = null; };
  const addRange = (field, first, last) => {
    addFilter({ field: field.name, operator: 'gte', value: first });
    addFilter({ field: field.name, operator: 'lt', value: last });
  };
  try {
    let start = 0;
    while (['please', 'show', 'calculate', 'the'].includes(tokens[start]?.lower)) mark(start++, 1);
    const unsupportedOperations = ['median', 'average', 'avg', 'mean', 'minimum', 'maximum', 'min', 'max', 'distinct', 'join', 'lookup', 'percentile'];
    if (unsupportedOperations.includes(tokens[start]?.lower) ||
        tokens.some((t, i) => !t.quoted && unsupportedOperations.includes(t.lower) && phraseAt(tokens, i - 1, 'by'))) {
      unsupported('MongoDB analytics currently supports count and sum; that operation is not supported.');
    }
    if (tokens.some(t => !t.quoted && ['excluding', 'exclude', 'except', 'without', 'not', '!=', '<>', 'or'].includes(t.lower))) {
      // "or equal" and "on or after/before" are comparison phrases, not OR filters.
      const unsafe = tokens.some((t, i) => !t.quoted && (['excluding', 'exclude', 'except', 'without', 'not', '!=', '<>'].includes(t.lower) ||
        (t.lower === 'or' && !['equal', 'after', 'before'].includes(tokens[i + 1]?.lower))));
      if (unsafe) unsupported('Exclusions, negation, and OR filters are not supported by the current MongoDB plan contract.');
    }
    if (tokens.some((t, i) => !t.quoted && ['performed', 'performs'].includes(t.lower) && ['best', 'worst'].includes(tokens[i + 1]?.lower))) {
      clarify('Which metric should be ranked: record count or a numeric total such as total sales?');
    }

    const mentions = [];
    for (let i = 0; i < tokens.length; i++) {
      const exact = (schema?.collections ?? []).filter(c => phraseAt(tokens, i, c.name));
      const matches = exact.length ? exact : (schema?.collections ?? [])
        .filter(c => c.name.endsWith('s') && phraseAt(tokens, i, c.name.slice(0, -1)));
      for (const c of matches) mentions.push({ collection: c, i });
    }
    const named = [...new Set(mentions.map(m => m.collection))];
    if (named.length > 1) clarify('Which single collection should this question use? Combining collections is not supported.');
    if (named.length === 1) collection = named[0];
    else {
      // A field-only sum/ranking can select a collection only if its schema is
      // the sole candidate for all explicit grouping/comparison field references.
      const candidates = (schema?.collections ?? []).filter(c => tokens.some((t, i) => resolve(i, c)));
      if (candidates.length === 1) collection = candidates[0];
      else if ((schema?.collections?.length ?? 0) === 1) collection = schema.collections[0];
      else clarify('Which collection should be used?');
    }
    constraints.collection = collection.name;
    for (const m of mentions) if (m.collection === collection) mark(m.i, 1);

    // Adjectival statuses attach to an explicitly named collection, never to
    // arbitrary unknown adjectives. Explicit field comparisons are parsed below.
    for (const m of mentions.filter(m => m.collection === collection)) {
      if (STATUSES.has(tokens[m.i - 1]?.lower) && !tokens[m.i - 1].quoted) {
        const field = statusField(collection);
        addFilter({ field: field.name, operator: 'eq', value: tokens[m.i - 1].lower }); mark(m.i - 1, 1);
      }
    }

    // A recognizable ranking header can still yield trustworthy constraints
    // when an unknown leading phrase requires Qwen for the remaining wording.
    const rankStart = tokens.findIndex((t, i) => i >= start && i < 6 && !t.quoted && ['top', 'bottom'].includes(t.lower));
    if (rankStart >= 0) start = rankStart;
    let metricStart = start;
    if (['top', 'bottom'].includes(tokens[start]?.lower)) {
      const direction = tokens[start].lower === 'top' ? 'desc' : 'asc';
      limit = Number(tokens[start + 1]?.raw);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) clarify('Choose a top or bottom limit from 1 to 100.');
      constraints.limit = limit; setSort(direction); mark(start, 2);
      const grouping = resolve(start + 2, collection);
      if (!grouping) clarify('Which field should the top or bottom groups use?');
      setGroup(grouping.field.name); mark(start + 2, grouping.length);
      const by = start + 2 + grouping.length;
      if (!phraseAt(tokens, by, 'by')) clarify('Which metric should rank these groups: record count or a numeric sum?');
      mark(by, 1); metricStart = by + 1;
    }

    // A small operation/measure clause is independent of all filter/group/date
    // clauses. Unknown polite wording remains residual and can go to Qwen.
    let opIndex = metricStart;
    if (!['count', 'number', 'how', 'sum', 'total'].includes(tokens[opIndex]?.lower)) {
      const firstCollection = Math.min(...mentions.map(m => m.i), tokens.length);
      const found = tokens.findIndex((t, i) => i >= metricStart && i < firstCollection && !t.quoted && ['count', 'number', 'sum', 'total'].includes(t.lower));
      if (found >= 0) opIndex = found;
    }
    if (phraseAt(tokens, opIndex, 'how many')) { setOperation('count'); mark(opIndex, 2); }
    else if (phraseAt(tokens, opIndex, 'number of')) { setOperation('count'); mark(opIndex, 2); }
    else if (phraseAt(tokens, opIndex, 'count')) { setOperation('count'); mark(opIndex, 1); }
    else if (['sum', 'total'].includes(tokens[opIndex]?.lower)) {
      setOperation('sum'); mark(opIndex, 1);
      let i = opIndex + 1;
      if (phraseAt(tokens, i, 'of')) mark(i++, 1);
      const field = resolve(i, collection);
      if (!field) clarify('Which numeric field should be summed? Use its name from the collection schema.');
      if (!hasType(field.field, ['number'])) clarify(`Choose a numeric field to sum; ${field.field.name} is not numeric.`);
      measure = field.field.name; constraints.measure_field = measure; mark(i, field.length);
    } else if (tokens[metricStart]?.lower === collection.name.replace(/s$/, '') && phraseAt(tokens, metricStart + 1, 'count')) {
      setOperation('count'); mark(metricStart, 2);
    }

    for (let i = 0; i < tokens.length; i++) {
      if (used[i]) continue;
      const ordering = ['sort by', 'sorted by', 'order by', 'ordered by'].find(p => phraseAt(tokens, i, p));
      if (!ordering) continue;
      const field = resolve(i + 2, collection);
      if (!field || operation !== 'sum' || field.field.name !== measure) {
        unsupported('Explicit sorting is supported only by the aggregated count or sum, not by a separate field.');
      }
      mark(i, 2 + field.length);
    }

    // Grouping can occur before or after filters. It never consumes a metric
    // "by" already used in a top/bottom header.
    const groupMarkers = ['grouped by', 'group by', 'in each', 'per', 'by'];
    for (let i = 0; i < tokens.length; i++) {
      if (used[i]) continue;
      const marker = groupMarkers.find(p => phraseAt(tokens, i, p));
      if (!marker) continue;
      const size = words(marker).length;
      if (['month', 'months'].includes(tokens[i + size]?.lower)) {
        const field = dateField(collection); setGroup(field.name); bucket = 'month'; constraints.time_bucket = bucket; mark(i, size + 1);
      } else {
        const field = resolve(i + size, collection);
        if (!field) clarify('Which field should group the results?');
        setGroup(field.field.name); mark(i, size + field.length);
      }
    }

    // Typed comparisons and field-specific month windows are reusable clauses.
    for (let i = 0; i < tokens.length; i++) {
      if (used[i] || tokens[i].quoted) continue;
      const field = resolve(i, collection);
      if (!field) continue;
      let next = i + field.length;
      if (phraseAt(tokens, next, 'is in') || phraseAt(tokens, next, 'in')) {
        if (phraseAt(tokens, next, 'is')) next++;
        if (!hasType(field.field, ['date'])) clarify(`Choose a date field for a month filter; ${field.field.name} is not a date.`);
        const [first, last] = monthRange(tokens[next + 1]?.lower ?? '', tokens[next + 2]?.raw);
        addRange(field.field, first, last); mark(i, next + 3 - i); continue;
      }
      if (phraseAt(tokens, next, 'is') && COMPARISONS.some(c => phraseAt(tokens, next + 1, c.words) && c.words[0] !== 'is')) next++;
      const comparison = COMPARISONS.find(c => phraseAt(tokens, next, c.words));
      if (!comparison) continue;
      const valueIndex = next + comparison.words.length;
      const value = readValue(tokens[valueIndex], field.field, comparison.operator);
      addFilter({ field: field.field.name, operator: comparison.operator, value }); mark(i, valueIndex + 1 - i);
    }

    // Unqualified date windows use the sole date field; multiple possibilities
    // request clarification. Named-month bounds are inclusive/exclusive UTC.
    for (let i = 0; i < tokens.length; i++) {
      if (used[i]) continue;
      if (phraseAt(tokens, i, 'in')) {
        const field = dateField(collection);
        let end;
        let first;
        let last;
        if (MONTHS.includes(tokens[i + 1]?.lower)) {
          [first, last] = monthRange(tokens[i + 1].lower, tokens[i + 2]?.raw); end = i + 3;
        } else if (/^\d{4}$/.test(tokens[i + 1]?.raw ?? '')) {
          const y = Number(tokens[i + 1].raw);
          if (y < 1000 || y > 9998) clarify('Which four-digit year should be used?');
          first = `${y}-01-01`; last = `${y + 1}-01-01`; end = i + 2;
        } else if (/^\d{4}$/.test(tokens[i + 2]?.raw ?? '')) {
          clarify('Which valid month and four-digit year should be used?');
        } else continue;
        addRange(field, first, last); mark(i, end - i);
      } else {
        const comparison = COMPARISONS.find(c => ['after', 'before', 'since', 'on'].includes(c.words[0]) && phraseAt(tokens, i, c.words));
        if (!comparison) continue;
        const valueIndex = i + comparison.words.length;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(tokens[valueIndex]?.raw ?? '')) continue;
        const field = dateField(collection);
        addFilter({ field: field.name, operator: comparison.operator, value: readValue(tokens[valueIndex], field, comparison.operator) });
        mark(i, valueIndex + 1 - i);
      }
    }

    // Aggregate-value sorting; chronological month-key ordering stays the
    // compiler's existing default. No new sort-by-field capability is invented.
    for (let i = 0; i < tokens.length; i++) {
      if (used[i]) continue;
      if (phraseAt(tokens, i, 'oldest first') || phraseAt(tokens, i, 'chronological order')) {
        if (bucket !== 'month') clarify('Which monthly date grouping should be ordered chronologically?');
        mark(i, 2); continue;
      }
      if (phraseAt(tokens, i, 'newest first')) unsupported('Descending date-label sorting is not supported by this compiler.');
      const modifier = ['highest', 'lowest', 'ascending', 'descending', 'asc', 'desc'].includes(tokens[i]?.lower) ? tokens[i].lower : null;
      if (!modifier) continue;
      let end = i + 1;
      if (['highest', 'lowest'].includes(modifier)) {
        const field = resolve(end, collection);
        if (field) {
          if (operation !== 'sum' || field.field.name !== measure) clarify('The sort metric differs from the requested aggregate. Which metric should rank the groups?');
          end += field.length;
        }
        if (!phraseAt(tokens, end, 'first')) continue;
        end++;
      } else if (phraseAt(tokens, end, 'order')) end++;
      setSort(['highest', 'descending', 'desc'].includes(modifier) ? 'desc' : 'asc'); mark(i, end - i);
      if (['sort', 'sorted', 'order', 'ordered', 'in'].includes(tokens[i - 1]?.lower)) mark(i - 1, 1);
    }
    if (sort && !group) clarify('Which field should group the ranked results?');
    if (!operation && bucket === 'month') setOperation('count');
    if (operation === 'count' && tokens.some((t, i) => !used[i] && t.lower === 'distinct')) unsupported('Distinct counts are not supported by the current MongoDB plan contract.');
    if (constraints.filters.length > 5) unsupported('This planner supports at most five field comparisons in one question.');
    if (filtersConflict(constraints.filters)) clarify('The filters conflict. Which status or numeric/date bounds should be used?');
    if (group) {
      const field = collection.fields.find(f => f.name === group);
      if (!hasType(field, bucket ? ['date'] : ['string', 'number', 'boolean'])) clarify('Choose a scalar grouping field, or use monthly grouping for a date field.');
    }
    // A leftover recognized comparison/date cannot be trusted to a model that
    // might silently discard it; request a focused clarification instead.
    if (tokens.some((t, i) => !used[i] && (/^(>=|<=|>|<|=)$/.test(t.raw) || MONTHS.includes(t.lower) || /^\d{4}-\d{2}-\d{2}$/.test(t.raw)))) {
      clarify('Please specify the exact schema field and complete comparison or date range for every condition.');
    }
    for (let i = 0; i < tokens.length; i++) {
      if (used[i] || !FILLER.has(tokens[i].lower)) continue;
      if (['with', 'where', 'and', 'from', 'for', 'of'].includes(tokens[i].lower) && i === tokens.length - 1) clarify('Please complete the last condition in your question.');
      mark(i, 1);
    }
    if (!operation || used.some(value => !value)) return { kind: 'unmatched', constraints };
    return { kind: 'planned', plan: { collection: collection.name, operation, measure_field: measure,
      group_by: group, ...(bucket ? { time_bucket: bucket } : {}), ...(sort ? { sort } : {}),
      ...(limit != null ? { limit } : {}), filters: constraints.filters } };
  } catch (err) {
    if (err instanceof InterpretationIssue) return { kind: err.kind, message: err.message };
    throw err;
  }
}

// A compiler-valid plan may still answer a different question. Check the facts
// the grammar resolved confidently even when other wording needed Qwen.
function reviewMongoPlan(plan, constraints) {
  if (!plan || !constraints) return { ok: true };
  for (const key of ['collection', 'operation', 'measure_field', 'group_by', 'time_bucket', 'sort', 'limit']) {
    if (Object.hasOwn(constraints, key) && plan[key] !== constraints[key]) {
      return { ok: false, message: 'The generated plan changed an explicit collection, metric, grouping, or ranking constraint. Please rephrase the question.' };
    }
  }
  for (const expected of constraints.filters ?? []) {
    if (!Array.isArray(plan.filters) || !plan.filters.some(actual => actual?.field === expected.field &&
      (actual.operator ?? 'eq') === expected.operator && actual.value === expected.value)) {
      return { ok: false, message: 'The generated plan omitted or changed an explicit filter. Please rephrase the question.' };
    }
  }
  if (Array.isArray(plan.filters) && filtersConflict(plan.filters.map(f => ({ ...f, operator: f?.operator ?? 'eq' })))) {
    return { ok: false, message: 'The generated plan contains conflicting filters. Please rephrase the question.' };
  }
  return { ok: true };
}

module.exports = { interpretMongoQuestion, reviewMongoPlan };
