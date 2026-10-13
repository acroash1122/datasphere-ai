const pg                = require('pg');
const logger            = require('../config/logger');
const { decryptConfig } = require('./connectionConfig');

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
 * A pool is keyed by connection id; edits must evictPool() so the next
 * getPool() picks up the new host / credentials.
 */
const POOL_MAX     = parseInt(process.env.USER_DB_POOL_MAX, 10) || 5;
const POOL_IDLE_MS = 30000;
const READ_ONLY_STARTUP_OPTIONS = '-c default_transaction_read_only=on';

const pools = new Map();
const noStartupOptions = new Set();   // connection ids whose server rejected startup options

const STARTUP_REJECTED_RE = /unsupported startup parameter|startup parameter.*options|unrecognized.*parameter.*options/i;
const isStartupOptionsRejected = (err) => STARTUP_REJECTED_RE.test(String(err?.message || ''));

function usesStartupOptions(id) {
  return process.env.USER_DB_STARTUP_OPTIONS !== 'off' && !noStartupOptions.has(id);
}

function getPool(conn) {
  let pool = pools.get(conn.id);
  if (!pool) {
    const config = { ...decryptConfig(conn), max: POOL_MAX, idleTimeoutMillis: POOL_IDLE_MS };
    if (usesStartupOptions(conn.id)) config.options = READ_ONLY_STARTUP_OPTIONS;
    pool = new pg.Pool(config);
    // An idle client losing its connection must not crash the process
    pool.on('error', err => logger.error('User-DB pool error', { connectionId: conn.id, error: err.message }));
    pools.set(conn.id, pool);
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

// Also forgets the "no startup options" flag: an edit may point somewhere else
async function evictPool(id) {
  noStartupOptions.delete(id);
  const pool = pools.get(id);
  if (!pool) return false;
  pools.delete(id);
  await pool.end().catch(() => {});
  return true;
}

async function closeAllPools() {
  const ids = [...pools.keys()];
  await Promise.all(ids.map(evictPool));
}

const hasPool = (id) => pools.has(id);

module.exports = {
  READ_ONLY_STARTUP_OPTIONS,
  getPool, connectClient, evictPool, closeAllPools, hasPool,
  usesStartupOptions, isStartupOptionsRejected,
};
