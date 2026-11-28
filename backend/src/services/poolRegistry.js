const crypto            = require('crypto');
const pg                = require('pg');
const logger            = require('../config/logger');
const { decryptConfig } = require('./connectionConfig');
const { clientQueryTimeoutMs } = require('../utils/statementTimeout');

/**
 * One pg.Pool per user connection, created lazily and reused (plan 3.1.2 /
 * Phase 5 per-connection pools).
 *
 *   getPool(conn)        → pg.Pool for a DatabaseConnection row
 *   connectClient(conn)  → a checked-out client (handles the PgBouncer fallback)
 *   evictPool(id)        → close + forget the pool (call on edit / delete)
 *   closeAllPools()      → shutdown / tests
 *
 * Every session is opened read-only at login with the startup option
 * '-c default_transaction_read_only=on' (one of the four layers behind the
 * validator — see executor.service.js).
 *
 * PgBouncer and Supabase's transaction pooler reject startup options. When a
 * connect fails with that error, the pool is rebuilt WITHOUT the option, the
 * connect is retried once, and the connection is remembered (until it is
 * edited) so later queries skip the failing attempt. BEGIN READ ONLY in the
 * executor still applies. USER_DB_STARTUP_OPTIONS=off disables the option for
 * every connection.
 *
 * A pool is keyed by connection id + a FINGERPRINT of the row's connection
 * settings (host, port, database, user, ssl, encrypted password, updated_at).
 * Keyed by id alone, an /api/ask that loaded the row before an edit and
 * executed after it re-created a pool with the OLD settings under the id, and
 * every later question kept using that stale pool. Now a row only ever gets
 * the pool built from its own settings; evictPool(id) closes every pool of
 * the id (edit / delete), and getPool() retires idle pools of older
 * fingerprints. ask.controller also re-reads the row right before executing.
 *
 * Each pool sets pg's client-side query_timeout to the statement timeout + 5 s
 * (utils/statementTimeout.js) so a query can never hang a request forever.
 */
const POOL_MAX     = parseInt(process.env.USER_DB_POOL_MAX, 10) || 5;
const POOL_IDLE_MS = 30000;
const READ_ONLY_STARTUP_OPTIONS = '-c default_transaction_read_only=on';

const pools = new Map();              // `${id}|${fingerprint}` → pg.Pool
const noStartupOptions = new Set();   // connection ids whose server rejected startup options

const STARTUP_REJECTED_RE = /unsupported startup parameter|startup parameter.*options|unrecognized.*parameter.*options/i;
const isStartupOptionsRejected = (err) => STARTUP_REJECTED_RE.test(String(err?.message || ''));

function usesStartupOptions(id) {
  return process.env.USER_DB_STARTUP_OPTIONS !== 'off' && !noStartupOptions.has(id);
}

const iso = (d) => (d instanceof Date ? d.toISOString() : d == null ? null : String(d));

// Hash of everything that decides WHERE and AS WHOM a pool connects
function settingsFingerprint(conn) {
  const parts = [conn.host, conn.port, conn.database_name, conn.db_username, Boolean(conn.ssl),
                 conn.encrypted_password, iso(conn.updated_at)];
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

const poolKey  = (conn) => `${conn.id}|${settingsFingerprint(conn)}`;
const keysOf   = (id) => [...pools.keys()].filter(k => k.startsWith(`${id}|`));
const isIdle   = (pool) => pool.totalCount === pool.idleCount && pool.waitingCount === 0;

function getPool(conn) {
  const key = poolKey(conn);
  let pool = pools.get(key);
  if (!pool) {
    // Pools of OLDER settings of this connection: close the ones nobody is
    // using; a busy one finishes its query and goes at the next evictPool()
    for (const old of keysOf(conn.id)) {
      const stale = pools.get(old);
      if (isIdle(stale)) {
        pools.delete(old);
        stale.end().catch(() => {});
      }
    }
    const config = {
      ...decryptConfig(conn), max: POOL_MAX, idleTimeoutMillis: POOL_IDLE_MS,
      query_timeout: clientQueryTimeoutMs(),
    };
    if (usesStartupOptions(conn.id)) config.options = READ_ONLY_STARTUP_OPTIONS;
    pool = new pg.Pool(config);
    // An idle client losing its connection must not crash the process
    pool.on('error', err => logger.error('User-DB pool error', { connectionId: conn.id, error: err.message }));
    pools.set(key, pool);
  }
  return pool;
}

async function connectClient(conn) {
  try {
    return await getPool(conn).connect();
  } catch (err) {
    if (!usesStartupOptions(conn.id) || !isStartupOptionsRejected(err)) throw err;
    logger.warn('Server rejected startup options (PgBouncer / transaction pooler?); retrying without them',
      { connectionId: conn.id });
    await evictPool(conn.id);
    noStartupOptions.add(conn.id);
    return getPool(conn).connect();
  }
}

// Closes EVERY pool of the connection (all fingerprints). Also forgets the
// "no startup options" flag: an edit may point somewhere else.
async function evictPool(id) {
  noStartupOptions.delete(id);
  const keys = keysOf(id);
  if (keys.length === 0) return false;
  const closing = keys.map((k) => {
    const pool = pools.get(k);
    pools.delete(k);
    return pool.end().catch(() => {});
  });
  await Promise.all(closing);
  return true;
}

async function closeAllPools() {
  const ids = new Set([...pools.keys()].map(k => k.split('|')[0]));
  await Promise.all([...ids].map(evictPool));
}

const hasPool   = (id) => keysOf(id).length > 0;
const poolCount = (id) => keysOf(id).length;

module.exports = {
  READ_ONLY_STARTUP_OPTIONS,
  getPool, connectClient, evictPool, closeAllPools, hasPool, poolCount,
  settingsFingerprint, usesStartupOptions, isStartupOptionsRejected,
};
