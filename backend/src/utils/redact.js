/**
 * Secret redaction shared by the Winston logger (config/logger.js) and the
 * audit service (services/audit.service.js).
 *
 *   redactString(s)   → s with postgres URI credentials, JWTs and Bearer tokens masked
 *   redactValue(v)    → deep copy of v; secret-looking KEYS are dropped/masked and
 *                       every string goes through redactString()
 *   isSecretKey(key)  → true for password, db_password, encrypted_*, token, uri, ...
 *
 * Never throws; circular references become '[Circular]'.
 */
const MASK = '[REDACTED]';

// Keys whose values are secrets (case-insensitive, matched on the whole key)
const SECRET_KEY_RE = /^(password|passwd|pass|db_password|password_hash|new_password|secret|client_secret|api_key|apikey|token|access_token|refresh_token|authorization|cookie|uri|url_with_credentials|connection_?string|connectionstring|encryption_key|jwt|jwt_secret)$/i;
const ENCRYPTED_KEY_RE = /^encrypted_/i;

const isSecretKey = (key) =>
  typeof key === 'string' && (SECRET_KEY_RE.test(key) || ENCRYPTED_KEY_RE.test(key)
    || /^(?:invitation_?token|invite_?token|token_hash|acceptance_?url|invitation_?link|smtp_pass)$/i.test(key));

// postgres://user:pass@host  /  postgresql://user@host  → postgres://[REDACTED]@host
const PG_URI_RE = /\b(postgres(?:ql)?:\/\/)[^\s@/'"]+@/gi;
// JWTs: three base64url segments, the first one starting with eyJ ('{"')
const JWT_RE    = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g;
// Authorization: Bearer <anything>
const BEARER_RE = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi;
// password=... inside libpq-style strings or query strings
const KV_PASSWORD_RE = /\b(password|pwd)=([^\s&;'"]+)/gi;

function redactString(s) {
  if (typeof s !== 'string' || s.length === 0) return s;
  return s
    .replace(PG_URI_RE, `$1${MASK}@`)
    .replace(JWT_RE, MASK)
    .replace(BEARER_RE, `$1 ${MASK}`)
    .replace(/([#?&]token=)[A-Za-z0-9_-]+/gi, `$1${MASK}`)
    .replace(KV_PASSWORD_RE, `$1=${MASK}`);
}

/**
 * @param {*} value
 * @param {object} [opts]
 * @param {boolean} [opts.dropSecretKeys=false] drop secret keys entirely instead of masking
 * @param {Set<string>} [opts.dropKeys]         extra keys to drop (e.g. 'rows')
 * @param {number} [opts.maxString=0]           truncate long strings (0 = no limit)
 * @param {Set<string>} [opts.verbatimKeys]     keys whose STRING values are kept exactly
 *                                              (no pattern masking, no truncation) — the
 *                                              audit trail's sql / previous_sql are the
 *                                              business record and the SQL that executes
 */
function redactValue(value, opts = {}, seen = new WeakSet(), depth = 0) {
  const { dropSecretKeys = false, dropKeys, maxString = 0, verbatimKeys } = opts;
  if (typeof value === 'string') {
    const r = redactString(value);
    return maxString && r.length > maxString ? `${r.slice(0, maxString)}…[truncated]` : r;
  }
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value;
  if (seen.has(value)) return '[Circular]';
  if (depth > 12) return '[Depth limit]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map(v => redactValue(v, opts, seen, depth + 1));
  }
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message), code: value.code,
             stack: redactString(value.stack) };
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (dropKeys && dropKeys.has(k)) continue;
    if (isSecretKey(k)) {
      if (!dropSecretKeys) out[k] = MASK;
      continue;
    }
    if (verbatimKeys && verbatimKeys.has(k) && typeof v === 'string') {
      out[k] = v;
      continue;
    }
    out[k] = redactValue(v, opts, seen, depth + 1);
  }
  return out;
}

module.exports = { MASK, isSecretKey, redactString, redactValue };
