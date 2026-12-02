const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SCALAR_TYPES = new Set(['string', 'number', 'boolean']);

function compileMongoPlan(plan, schema) {
  if (!plan || !['count', 'sum'].includes(plan.operation)) {
    throw new Error('Supported MongoDB operations are count and sum.');
  }

  const collection = schema?.collections?.find(
    item => item.name === plan.collection,
  );
  if (!collection) throw new Error('Collection is missing from the saved schema.');

  function requireField(name, allowedTypes) {
    const field = typeof name === 'string' && FIELD_NAME.test(name)
      ? collection.fields?.find(item => item.name === name)
      : undefined;
    const types = field?.types?.filter(type => type !== 'null');
    if (!types?.length || !types.every(type => allowedTypes.has(type))) {
      const actual = field ? (types?.join(', ') || 'no observed type') : 'missing from schema';
      throw new Error(
        `Field ${JSON.stringify(String(name).slice(0, 255))}: ${actual}; expected ${[...allowedTypes].join(' or ')}.`,
      );
    }
  }

  const { operation, measure_field: measure, group_by: group, filters } = plan;
  if (operation === 'sum') requireField(measure, new Set(['number']));
  else if (measure != null) throw new Error('A count does not take a measure field.');
  const bucket = plan.time_bucket;
  if (bucket != null && (bucket !== 'month' || group == null)) {
    throw new Error('Monthly grouping requires a date field.');
  }
  if (group != null) requireField(group, bucket ? new Set(['date']) : SCALAR_TYPES);

  if (!Array.isArray(filters) || filters.length > 5) {
    throw new Error('A plan may have up to five equality filters.');
  }

  const operators = new Map([
    ['eq', '$eq'], ['gt', '$gt'], ['gte', '$gte'], ['lt', '$lt'], ['lte', '$lte'],
  ]);
  const conditions = filters.map(filter => {
    const { field, value, operator = 'eq' } = filter;
    const mongoOperator = operators.get(operator);
    if (!mongoOperator) throw new Error('Unsupported comparison operator.');

    const usesDate = collection.fields?.some(
      item => item.name === field && item.types.includes('date'),
    );
    if (usesDate) {
      requireField(field, new Set(['date']));
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new Error('Date filters require YYYY-MM-DD.');
      }
      const date = new Date(value + 'T00:00:00.000Z');
      if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
        throw new Error('Invalid calendar date.');
      }
      return { [field]: { [mongoOperator]: date } };
    }

    const type = typeof value;
    if (!SCALAR_TYPES.has(type) || (type === 'number' && !Number.isFinite(value))) {
      throw new Error('Filter values must be text, finite numbers, or booleans.');
    }
    if (operator !== 'eq' && type !== 'number') {
      throw new Error('Range filters require a numeric or date field.');
    }
    requireField(field, new Set([type]));
    return { [field]: { [mongoOperator]: value } };
  });

  const pipeline = [];
  if (conditions.length) pipeline.push({ $match: { $and: conditions } });
  let groupKey = group == null ? null : `$${group}`;
  if (bucket === 'month') {
    pipeline.push({ $match: { $expr: { $eq: [{ $type: groupKey }, 'date'] } } });
    groupKey = { $dateTrunc: { date: groupKey, unit: 'month', timezone: 'UTC' } };
  }
  pipeline.push({
    $group: {
      _id: groupKey,
      value: { $sum: operation === 'count' ? 1 : `$${measure}` },
    },
  });
  const { sort, limit } = plan;
  if (sort != null && (group == null || !['asc', 'desc'].includes(sort))) {
    throw new Error('Ranking requires a group and an asc or desc sort.');
  }
  if (limit != null && (sort == null || !Number.isInteger(limit) || limit < 1 || limit > 100)) {
    throw new Error('A ranked limit must be an integer from 1 to 100.');
  }
  if (group != null) {
    const order = sort == null ? { _id: 1 } : { value: sort === 'desc' ? -1 : 1, _id: 1 };
    pipeline.push({ $sort: order }, { $limit: limit ?? 101 });
  }
  return { collection: collection.name, pipeline };
}

module.exports = { compileMongoPlan };
