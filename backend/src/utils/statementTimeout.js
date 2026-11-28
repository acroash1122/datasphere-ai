/**
 * Statement timeout for read-only execution on user databases.
 *
 *   resolveTimeoutMs(override?) → integer ms: the override, else
 *     EXEC_STATEMENT_TIMEOUT_MS, else 30 s. Anything that is not a positive
 *     integer up to 10 min falls back to 30 s (the value is interpolated into
 *     SET LOCAL statement_timeout, so it must be a plain integer).
 *   clientQueryTimeoutMs()      → resolveTimeoutMs() + 5 s: pg's client-side
 *     query_timeout on user-DB pools, a backstop for when the server-side
 *     statement_timeout never fires (dead socket, proxy that swallows it).
 *
 * Shared by executor.service.js and poolRegistry.js (which cannot require the
 * executor: the executor requires the registry).
 */
const DEFAULT_TIMEOUT_MS   = 30000;
const MAX_TIMEOUT_MS       = 10 * 60 * 1000;
const CLIENT_TIMEOUT_EXTRA = 5000;

function resolveTimeoutMs(override) {
  const raw = override ?? process.env.EXEC_STATEMENT_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS;
  const ms  = Number(raw);
  if (!Number.isInteger(ms) || ms <= 0 || ms > MAX_TIMEOUT_MS) return DEFAULT_TIMEOUT_MS;
  return ms;
}

const clientQueryTimeoutMs = () => resolveTimeoutMs() + CLIENT_TIMEOUT_EXTRA;

module.exports = { DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS, CLIENT_TIMEOUT_EXTRA, resolveTimeoutMs, clientQueryTimeoutMs };
