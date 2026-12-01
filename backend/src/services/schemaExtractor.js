const crypto      = require('crypto');
const pg          = require('pg');
const SchemaCache = require('../models/SchemaCache');

/**
 * Schema extraction for a user database (public schema).
 *
 *   extractSchema(config)                    → schemaJson   (reads only, no cache write)
 *   computeSchemaHash(tables)                → 64-char hex SHA-256
 *   saveSchema(connectionId, schemaJson)     → upsert schema_cache (+ hash)
 *   extractAndCacheSchema(connectionId, cfg) → extract + save
 *
 * `config` is a pg config object (services/connectionConfig.js) — never a URI.
 * schemaJson = { tables: [{ name, row_count, columns: [{ name, type, nullable,
 *   is_primary_key, is_foreign_key, references_table, references_column }] }], extracted_at }
 */
const TABLES_SQL = `
  SELECT t.table_name,
         CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END AS row_estimate
  FROM information_schema.tables t
  LEFT JOIN pg_namespace n ON n.nspname = t.table_schema
  LEFT JOIN pg_class c     ON c.relname = t.table_name AND c.relnamespace = n.oid
  WHERE t.table_schema = 'public'
    AND t.table_type   = 'BASE TABLE'
  ORDER BY t.table_name
`;

// PK / FK come from pg_catalog.pg_constraint, restricted to the table in the
// 'public' schema (so a same-named table in another schema cannot add
// duplicate rows). Not information_schema.table_constraints/key_column_usage:
// those views hide constraints on tables the current role does not OWN, so a
// SELECT-only role such as datasphere_ro would see no keys at all.
// unnest(conkey, confkey) pairs the columns of composite FKs correctly.
const COLUMNS_SQL = `
  WITH rel AS (
    SELECT c.oid
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = $1
  ),
  pk AS (
    SELECT a.attname AS column_name
    FROM pg_constraint con
    JOIN rel ON con.conrelid = rel.oid
    JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = ANY (con.conkey)
    WHERE con.contype = 'p'
  ),
  fk AS (
    SELECT DISTINCT ON (a.attname)
           a.attname  AS column_name,
           fc.relname AS foreign_table_name,
           fn.nspname AS foreign_table_schema,
           fa.attname AS foreign_column_name
    FROM pg_constraint con
    JOIN rel ON con.conrelid = rel.oid
    CROSS JOIN LATERAL unnest(con.conkey, con.confkey) AS k(attnum, fattnum)
    JOIN pg_attribute a  ON a.attrelid  = con.conrelid  AND a.attnum  = k.attnum
    JOIN pg_class     fc ON fc.oid      = con.confrelid
    JOIN pg_namespace fn ON fn.oid      = fc.relnamespace
    JOIN pg_attribute fa ON fa.attrelid = con.confrelid AND fa.attnum = k.fattnum
    WHERE con.contype = 'f'
    ORDER BY a.attname, con.conname
  )
  SELECT
    c.column_name,
    c.data_type,
    c.is_nullable,
    c.column_default,
    (pk.column_name IS NOT NULL) AS is_primary_key,
    (fk.column_name IS NOT NULL) AS is_foreign_key,
    fk.foreign_table_name,
    fk.foreign_table_schema,
    fk.foreign_column_name
  FROM information_schema.columns c
  LEFT JOIN pk ON pk.column_name = c.column_name
  LEFT JOIN fk ON fk.column_name = c.column_name
  WHERE c.table_schema = 'public' AND c.table_name = $1
  ORDER BY c.ordinal_position
`;

async function extractSchema(config) {
  const client = new pg.Client(config);
  try {
    await client.connect();

    // 1. All tables in the public schema, with approximate row counts
    //    (pg_class.reltuples; NULL when the table was never analysed)
    const tableResult = await client.query(TABLES_SQL);
    const tables = [];

    for (const row of tableResult.rows) {
      // 2. Columns with type / key info for each table
      const colResult = await client.query(COLUMNS_SQL, [row.table_name]);

      // Defensive: never emit the same column twice
      const seen = new Set();
      const columns = [];
      for (const c of colResult.rows) {
        if (seen.has(c.column_name)) continue;
        seen.add(c.column_name);
        columns.push({
          name:              c.column_name,
          type:              c.data_type,
          nullable:          c.is_nullable === 'YES',
          is_primary_key:    c.is_primary_key,
          is_foreign_key:    c.is_foreign_key,
          references_table:  c.foreign_table_name  || null,
          references_schema: c.foreign_table_schema || null,
          references_column: c.foreign_column_name || null,
        });
      }

      tables.push({
        name:      row.table_name,
        row_count: row.row_estimate === null ? null : Number(row.row_estimate),
        columns,
      });
    }

    return { tables, extracted_at: new Date().toISOString() };
  } finally {
    await client.end().catch(() => {});
  }
}

// ── Hashing ───────────────────────────────────────────────────────────────────
// Canonical JSON = keys sorted at every level, so key order never changes the
// hash. Only the STRUCTURE of the tables is hashed: approximate row counts move
// with every ANALYZE and are not a schema change.
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort()
      .map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

function computeSchemaHash(tables) {
  const structure = (tables || []).map(({ row_count: _ignored, ...table }) => table);
  return crypto.createHash('sha256').update(canonicalJson(structure)).digest('hex');
}

// ── Cache ─────────────────────────────────────────────────────────────────────
async function saveSchema(connectionId, schemaJson, { transaction } = {}) {
  const schemaItems = schemaJson.collections
    ? [...schemaJson.collections].sort((a, b) => a.name.localeCompare(b.name))
    : schemaJson.tables;
  const schema_hash = computeSchemaHash(schemaItems);
  const last_synced_at = new Date();
  await SchemaCache.upsert({
    connection_id: connectionId,
    schema_json:   schemaJson,
    schema_hash,
    last_synced_at,
  }, { transaction });
  return { schema_hash, last_synced_at };
}

async function extractAndCacheSchema(connectionId, config) {
  const schema = await extractSchema(config);
  const saved  = await saveSchema(connectionId, schema);
  return { schema, ...saved };
}

module.exports = { extractSchema, computeSchemaHash, canonicalJson, saveSchema, extractAndCacheSchema };
