const { decrypt } = require('./encryption.service');

/**
 * Builds pg CONFIG OBJECTS for user databases (plan 1.4).
 *
 * We never build a 'postgresql://user:pass@host/db' URI: a password containing
 * '@', ':' or '/' breaks URI parsing. The password is handed to pg verbatim.
 *
 * The returned object contains the decrypted password — never log it.
 */
const CONNECT_TIMEOUT_MS = 8000;

// Managed / cloud PostgreSQL providers that require TLS
const CLOUD_HOST_RE = /(supabase|neon|rds|amazonaws|azure|render|railway)/i;

const isCloudHost = (host) => CLOUD_HOST_RE.test(String(host || ''));

// The request may override; otherwise SSL defaults on for cloud hosts only.
function resolveSsl(host, requested) {
  return typeof requested === 'boolean' ? requested : isCloudHost(host);
}

function buildPgConfig({ host, port, database_name, db_username, password, ssl }) {
  return {
    host,
    port:                    parseInt(port, 10) || 5432,
    user:                    db_username,
    password,
    database:                database_name,
    ssl:                     ssl ? { rejectUnauthorized: false } : false,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  };
}

// ── Optional host allowlist (ALLOWED_DB_HOSTS) ───────────────────────────────
// Comma-separated host names / IPs, compared case-insensitively with the host
// exactly as entered. Unset or empty → every host is allowed. Read on every
// call so a changed environment needs no code path of its own.
function allowedHosts() {
  const raw = process.env.ALLOWED_DB_HOSTS;
  if (!raw || !raw.trim()) return null;
  return new Set(raw.split(',').map(h => h.trim().toLowerCase()).filter(Boolean));
}

function isHostAllowed(host) {
  const allowed = allowedHosts();
  if (!allowed) return true;
  return allowed.has(String(host || '').trim().toLowerCase());
}

// BLOCK_SUPERUSER_CONNECTIONS=true refuses roles with rolsuper (default off:
// the demo deliberately shows the superuser privilege warning instead)
const blockSuperuser = () => String(process.env.BLOCK_SUPERUSER_CONNECTIONS || '').toLowerCase() === 'true';

// Stored DatabaseConnection row → pg config with the decrypted password
function decryptConfig(conn) {
  return buildPgConfig({
    host:          conn.host,
    port:          conn.port,
    database_name: conn.database_name,
    db_username:   conn.db_username,
    password:      decrypt(conn.encrypted_password),
    ssl:           conn.ssl,
  });
}

module.exports = {
  CONNECT_TIMEOUT_MS, isCloudHost, resolveSsl, buildPgConfig, decryptConfig,
  isHostAllowed, blockSuperuser,
};
