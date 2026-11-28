const crypto = require('crypto');
const { canonicalJson } = require('./schemaExtractor');
const ai = require('./aiPipeline.service');

const VERSION = 'schema-questions-v1';
const TTL_MS = 15 * 60 * 1000;
const MAX_ENTRIES = 200;
const MAX_PENDING = 32;
const cache = new Map();
const pending = new Map();
const categories = new Set(['overview', 'grouping', 'summary', 'trend', 'ranking', 'relationship', 'quality']);
const hash = value => crypto.createHash('sha256').update(canonicalJson(value)).digest('hex');

// Strip everything except structural metadata. Never send credentials, row counts,
// defaults, sample values, comments or arbitrary browser-provided schema to AI.
function metadata(schema) {
  const tables = (Array.isArray(schema?.tables) ? schema.tables : []).map(t => ({
    name: t.name,
    columns: (Array.isArray(t.columns) ? t.columns : []).map(c => ({
      name: c.name, type: c.type, nullable: c.nullable === true,
      is_primary_key: c.is_primary_key === true, is_foreign_key: c.is_foreign_key === true,
      references_table: c.references_table || null, references_column: c.references_column || null,
      references_schema: c.references_schema || null,
    })).sort((a, b) => String(a.name).localeCompare(String(b.name))),
  })).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const fingerprint = hash(tables);
  const validName = n => typeof n === 'string' && n.length > 0 && n.length <= 128;
  const compact = tables.filter(t => validName(t.name)).slice(0, 40).map(t => ({
    ...t, columns: t.columns.filter(c => validName(c.name) && typeof c.type === 'string' && c.type.length <= 128)
      .slice(0, 40).map(c => ({ ...c,
        references_table: validName(c.references_table) ? c.references_table : null,
        references_column: validName(c.references_column) ? c.references_column : null,
        references_schema: validName(c.references_schema) ? c.references_schema : null,
      })),
  }));
  // A truncated composite primary key must never be used as a single-column
  // relationship target. Keep column flags intact for numeric/key exclusions.
  const incompleteKeys = new Set();
  for (const t of compact) {
    const original = tables.find(x => x.name === t.name);
    if (original.columns.filter(c => c.is_primary_key).length !== t.columns.filter(c => c.is_primary_key).length) {
      incompleteKeys.add(t.name);
    }
  }
  for (const t of compact) for (const c of t.columns) {
    if (incompleteKeys.has(c.references_table)) c.references_schema = null;
  }
  return { tables: compact, fingerprint };
}

function validate(data, tables) {
  if (!data || data.generation_version !== VERSION || !['template', 'model'].includes(data.source)
      || !Array.isArray(data.recommendations) || data.recommendations.length > 8) throw new Error('Invalid recommendations');
  const schema = new Map(tables.map(t => [t.name, new Set(t.columns.map(c => c.name))]));
  const seen = new Set();
  const recommendations = data.recommendations.map(item => {
    if (!item || typeof item.id !== 'string' || !/^[a-f0-9]{16}$/.test(item.id) || typeof item.question !== 'string'
        || !item.question.trim() || item.question.length > 300 || !categories.has(item.category)
        || !Array.isArray(item.references) || item.references.length < 1 || item.references.length > 2
        || Object.hasOwn(item, 'sql')) throw new Error('Invalid recommendation');
    const references = item.references.map(ref => {
      if (!ref || !schema.has(ref.table) || !Array.isArray(ref.columns) || ref.columns.length > 40
          || !ref.columns.every(c => typeof c === 'string' && schema.get(ref.table).has(c))) throw new Error('Invalid reference');
      return { table: ref.table, columns: ref.columns };
    });
    if (references.length === 2) {
      const [a, b] = references;
      const target = tables.find(t => t.name === b.table);
      const pk = target.columns.filter(c => c.is_primary_key);
      if (item.category !== 'relationship' || a.columns.length !== 1 || b.columns.length !== 1
          || pk.length !== 1 || pk[0].name !== b.columns[0]
          || !tables.find(t => t.name === a.table).columns.some(c => c.name === a.columns[0]
            && c.is_foreign_key && c.references_schema === 'public' && c.references_table === b.table && c.references_column === b.columns[0])) throw new Error('Invalid relationship');
    } else if (item.category === 'relationship') throw new Error('Invalid relationship');
    return { id: item.id, question: item.question.trim(), category: item.category, references };
  }).filter(item => {
    const key = item.question.toLowerCase().replace(/\W+/g, ' ').trim();
    if (seen.has(key) || seen.has(item.id)) return false;
    seen.add(key); seen.add(item.id); return true;
  });
  return { recommendations, source: data.source, generation_version: VERSION };
}

async function getRecommendations(user, connection, schema) {
  const { tables, fingerprint } = metadata(schema);
  const key = hash([user.workspaceId, connection.id, fingerprint, VERSION, user.role]);
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) {
    cache.delete(key); cache.set(key, hit);
    return { ...hit.data, schema_fingerprint: fingerprint };
  }
  cache.delete(key);
  if (pending.has(key)) return pending.get(key);
  if (pending.size >= MAX_PENDING) throw new Error('Recommendation capacity reached');
  const work = (async () => {
    const data = validate(await ai.getRecommendations({ tables }), tables);
    for (const [k, entry] of cache) if (entry.expires <= Date.now()) cache.delete(k);
    while (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
    cache.set(key, { data, expires: Date.now() + TTL_MS });
    return { ...data, schema_fingerprint: fingerprint };
  })();
  pending.set(key, work);
  try { return await work; } finally { pending.delete(key); }
}

module.exports = { getRecommendations, metadata, validate, VERSION };
