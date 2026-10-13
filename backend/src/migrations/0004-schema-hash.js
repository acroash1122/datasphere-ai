/**
 * 0004 — schema_cache.schema_hash (plan 1.5).
 * SHA-256 (hex) of the canonical JSON of the extracted tables. A refresh that
 * produces the same hash reports "No changes".
 */
const run = (sequelize, sql) => sequelize.transaction(t => sequelize.query(sql, { transaction: t }));

module.exports = {
  up: ({ context: { sequelize } }) => run(sequelize,
    'ALTER TABLE "schema_cache" ADD COLUMN IF NOT EXISTS "schema_hash" CHAR(64);'),
  down: ({ context: { sequelize } }) => run(sequelize,
    'ALTER TABLE "schema_cache" DROP COLUMN IF EXISTS "schema_hash";'),
};
