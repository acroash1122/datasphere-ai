const { Pool } = require('pg');
const { decrypt } = require('./encryption.service');
const SchemaCache = require('../models/SchemaCache');

async function extractAndCacheSchema(connectionId, encryptedUri) {
  // 1. Decrypt the connection URI
  const connectionUri = decrypt(encryptedUri);

  // 2. Create a read-only pool (SET default_transaction_read_only in Phase 2)
  const pool = new Pool({
    connectionString: connectionUri,
    max: 2,              // Small pool — only for schema extraction
    connectionTimeoutMillis: 10000,
  });

  let client;
  try {
    client = await pool.connect();

    // 3. Extract all tables in public schema
    const tableResult = await client.query(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_type   = 'BASE TABLE'
      ORDER BY table_name
    `);

    const tables = [];

    for (const row of tableResult.rows) {
      const tableName = row.table_name;

      // 4. Extract columns with type info for each table
      const colResult = await client.query(`
        SELECT
          c.column_name,
          c.data_type,
          c.is_nullable,
          c.column_default,
          CASE WHEN pk.column_name IS NOT NULL THEN true ELSE false END AS is_primary_key,
          CASE WHEN fk.column_name IS NOT NULL THEN true ELSE false END AS is_foreign_key,
          fk.foreign_table_name,
          fk.foreign_column_name
        FROM information_schema.columns c
        LEFT JOIN (
          SELECT kcu.column_name
          FROM information_schema.table_constraints tc
          JOIN information_schema.key_column_usage kcu
            ON tc.constraint_name = kcu.constraint_name
          WHERE tc.table_name = $1 AND tc.constraint_type = 'PRIMARY KEY'
        ) pk ON c.column_name = pk.column_name
        LEFT JOIN (
          SELECT kcu.column_name, ccu.table_name AS foreign_table_name,
                 ccu.column_name AS foreign_column_name
          FROM information_schema.table_constraints tc
          JOIN information_schema.key_column_usage kcu
            ON tc.constraint_name = kcu.constraint_name
          JOIN information_schema.constraint_column_usage ccu
            ON ccu.constraint_name = tc.constraint_name
          WHERE tc.table_name = $1 AND tc.constraint_type = 'FOREIGN KEY'
        ) fk ON c.column_name = fk.column_name
        WHERE c.table_schema = 'public' AND c.table_name = $1
        ORDER BY c.ordinal_position
      `, [tableName]);

      tables.push({
        name: tableName,
        columns: colResult.rows.map(c => ({
          name:              c.column_name,
          type:              c.data_type,
          nullable:          c.is_nullable === 'YES',
          is_primary_key:    c.is_primary_key,
          is_foreign_key:    c.is_foreign_key,
          references_table:  c.foreign_table_name  || null,
          references_column: c.foreign_column_name || null,
        }))
      });
    }

    const schemaJson = { tables, extracted_at: new Date().toISOString() };

    // 5. Upsert into schema_cache
    await SchemaCache.upsert({
      connection_id: connectionId,
      schema_json:   schemaJson,
      last_synced_at: new Date()
    });

    return schemaJson;

  } finally {
    if (client) client.release();
    await pool.end();
  }
}

module.exports = { extractAndCacheSchema };
