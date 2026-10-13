const crypto = require('crypto');

/**
 * Credential encryption (plan 7.1): AES-256-GCM with a fresh 12-byte IV and a
 * 16-byte authentication tag. Tampered ciphertext, tag or IV fails to decrypt
 * (CBC had no integrity check and could silently return garbage).
 *
 *   encrypt(plaintext) → 'v2:<ivHex>:<tagHex>:<ctHex>'
 *   decrypt(stored)    → plaintext; also reads the legacy AES-256-CBC format
 *                        '<ivHex>:<ctHex>' so existing rows keep working until
 *                        scripts/reencrypt-credentials.js upgrades them
 *   isLegacy(stored)   → true for the old CBC format
 *
 * Errors never include the plaintext or the key.
 */
const GCM       = 'aes-256-gcm';
const CBC       = 'aes-256-cbc';
const PREFIX    = 'v2';
const IV_BYTES  = 12;
const TAG_BYTES = 16;
const HEX_RE    = /^[0-9a-f]*$/i;

// ENCRYPTION_KEY must be exactly 64 hex chars (32 bytes)
function getKey() {
  const hex = process.env.ENCRYPTION_KEY;
  if (!hex || hex.length !== 64 || !HEX_RE.test(hex)) {
    throw new Error('ENCRYPTION_KEY must be exactly 64 hex characters (32 bytes).');
  }
  return Buffer.from(hex, 'hex');
}

// Returns: 'v2:<ivHex>:<tagHex>:<ctHex>'
function encrypt(plaintext) {
  const key    = getKey();
  const iv     = crypto.randomBytes(IV_BYTES);   // fresh IV every time — never reuse with GCM
  const cipher = crypto.createCipheriv(GCM, key, iv, { authTagLength: TAG_BYTES });
  const ct     = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag    = cipher.getAuthTag();
  return [PREFIX, iv.toString('hex'), tag.toString('hex'), ct.toString('hex')].join(':');
}

const isV2 = (s) => typeof s === 'string' && s.startsWith(`${PREFIX}:`);

function isLegacy(s) {
  if (typeof s !== 'string' || isV2(s)) return false;
  const parts = s.split(':');
  return parts.length === 2 && /^[0-9a-f]{32}$/i.test(parts[0]) && parts[1].length > 0 && HEX_RE.test(parts[1]);
}

function decryptGcm(stored) {
  const parts = stored.split(':');
  if (parts.length !== 4) throw new Error('Invalid encrypted string format.');
  const [, ivHex, tagHex, ctHex] = parts;
  if (ivHex.length !== IV_BYTES * 2 || tagHex.length !== TAG_BYTES * 2 ||
      !HEX_RE.test(ivHex) || !HEX_RE.test(tagHex) || !HEX_RE.test(ctHex) || ctHex.length % 2) {
    throw new Error('Invalid encrypted string format.');
  }
  const decipher = crypto.createDecipheriv(GCM, getKey(), Buffer.from(ivHex, 'hex'),
    { authTagLength: TAG_BYTES });
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  try {
    return Buffer.concat([decipher.update(Buffer.from(ctHex, 'hex')), decipher.final()]).toString('utf8');
  } catch {
    // GCM authentication failed: wrong key, or the IV / tag / ciphertext was altered
    throw new Error('Decryption failed: ciphertext is corrupted or was tampered with.');
  }
}

// Legacy AES-256-CBC: '<ivHex>:<encryptedHex>' (no integrity check)
function decryptCbc(stored) {
  const [ivHex, encryptedHex] = stored.split(':');
  if (!ivHex || !encryptedHex) throw new Error('Invalid encrypted string format.');
  const decipher = crypto.createDecipheriv(CBC, getKey(), Buffer.from(ivHex, 'hex'));
  try {
    return decipher.update(encryptedHex, 'hex', 'utf8') + decipher.final('utf8');
  } catch {
    throw new Error('Decryption failed: ciphertext is corrupted.');
  }
}

function decrypt(stored) {
  if (typeof stored !== 'string') throw new Error('Invalid encrypted string format.');
  return isV2(stored) ? decryptGcm(stored) : decryptCbc(stored);
}

// Legacy CBC encryption — ONLY for tests of the migration path. Never used by the app.
function encryptLegacyCbc(plaintext) {
  const iv     = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv(CBC, getKey(), iv);
  return `${iv.toString('hex')}:${cipher.update(String(plaintext), 'utf8', 'hex')}${cipher.final('hex')}`;
}

module.exports = { encrypt, decrypt, isLegacy, isV2, encryptLegacyCbc };
