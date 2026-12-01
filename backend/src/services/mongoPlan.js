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
      throw new Error('A field is missing or has an unsupported type.');
    }
  }

  const { operation, measure_field: measure, group_by: group, filters } = plan;
  if (operation === 'sum') requireField(measure, new Set(['number']));
  else if (measure != null) throw new Error('A count does not take a measure field.');
  if (group != null) requireField(group, SCALAR_TYPES);

  if (!Array.isArray(filters) || filters.length > 5) {
    throw new Error('A plan may have up to five equality filters.');
  }

  const conditions = filters.map(filter => {
    const { field, value } = filter;
    const type = typeof value;
    if (!SCALAR_TYPES.has(type) || (type === 'number' && !Number.isFinite(value))) {
      throw new Error('Filter values must be text, finite numbers, or booleans.');
    }
    requireField(field, new Set([type]));
    return { [field]: { $eq: value } };
  });

  const pipeline = [];
  if (conditions.length) pipeline.push({ $match: { $and: conditions } });
  pipeline.push({
    $group: {
      _id: group == null ? null : `$${group}`,
      value: { $sum: operation === 'count' ? 1 : `$${measure}` },
    },
  });
  if (group != null) pipeline.push({ $sort: { _id: 1 } }, { $limit: 101 });
  return { collection: collection.name, pipeline };
}

module.exports = { compileMongoPlan };
