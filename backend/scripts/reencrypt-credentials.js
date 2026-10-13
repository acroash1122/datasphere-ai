#!/usr/bin/env node
/**
 * One-off re-encryption of stored credentials: legacy AES-256-CBC
 * ('<iv>:<ct>') → AES-256-GCM ('v2:<iv>:<tag>:<ct>') (plan 7.1).
 *
 *   npm run reencrypt
 *
 * - Covers every database_connections row, soft-deleted ones included:
 *   encrypted_password, and encrypted_uri when it is set (legacy column).
 * - Runs in ONE transaction with the rows locked (FOR UPDATE): either every
 *   value is upgraded or none is.
 * - Idempotent: values already in the v2 format are left alone, so running it
 *   twice is harmless.
 * - Prints counts only — never a plaintext, a ciphertext or a host name.
 *
 * Uses the same ENCRYPTION_KEY as the app (from the environment / .env).
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const { encrypt, decrypt, isLegacy, isV2 } = require('../src/services/encryption.service');

const COLUMNS = ['encrypted_password', 'encrypted_uri'];

async function reencryptAll(sequelize) {
  const counts = { rows: 0, upgraded: 0, already_v2: 0, empty: 0, unrecognised: 0 };

  await sequelize.transaction(async (transaction) => {
    const [rows] = await sequelize.query(
      'SELECT "id", "encrypted_password", "encrypted_uri" FROM "database_connections" ORDER BY "id" FOR UPDATE',
      { transaction }
    );
    counts.rows = rows.length;

    for (const row of rows) {
      const updates = {};
      for (const col of COLUMNS) {
        const value = row[col];
        if (value === null || value === undefined || value === '') { counts.empty += 1; continue; }
        if (isV2(value))      { counts.already_v2 += 1; continue; }
        if (!isLegacy(value)) { counts.unrecognised += 1; continue; }   // left untouched
        updates[col] = encrypt(decrypt(value));   // a bad value throws → whole transaction rolls back
      }
      const cols = Object.keys(updates);
      if (cols.length === 0) continue;
      const set = cols.map((c, i) => `"${c}" = $${i + 1}`).join(', ');
      await sequelize.query(
        `UPDATE "database_connections" SET ${set} WHERE "id" = $${cols.length + 1}`,
        { bind: [...cols.map(c => updates[c]), row.id], transaction }
      );
      counts.upgraded += cols.length;
    }
  });

  return counts;
}

module.exports = { reencryptAll };

if (require.main === module) {
  const { sequelize } = require('../src/config/database');
  reencryptAll(sequelize)
    .then(async (c) => {
      console.log(`Re-encryption complete: ${c.rows} connection row(s); ${c.upgraded} value(s) upgraded ` +
        `to AES-256-GCM, ${c.already_v2} already GCM, ${c.empty} empty, ${c.unrecognised} unrecognised.`);
      await sequelize.close();
    })
    .catch(async (err) => {
      // err.message from decrypt() never contains secrets
      console.error(`Re-encryption failed, nothing was changed: ${err.message}`);
      await sequelize.close().catch(() => {});
      process.exit(1);
    });
}
