const crypto = require('crypto');

const ALGORITHM = 'aes-256-cbc';

// ENCRYPTION_KEY must be exactly 64 hex chars (32 bytes)
function getKey() {
  const hex = process.env.ENCRYPTION_KEY;
  if (!hex || hex.length !== 64) {
    throw new Error('ENCRYPTION_KEY must be exactly 64 hex characters (32 bytes).');
  }
  return Buffer.from(hex, 'hex');
}

// Returns: '<ivHex>:<encryptedHex>'
function encrypt(plaintext) {
  const key = getKey();
  const iv  = crypto.randomBytes(16);  // Fresh IV every time
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  let encrypted = cipher.update(plaintext, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  return iv.toString('hex') + ':' + encrypted;
}

// Input: '<ivHex>:<encryptedHex>'  Returns: original plaintext
function decrypt(encryptedString) {
  const [ivHex, encryptedHex] = encryptedString.split(':');
  if (!ivHex || !encryptedHex) throw new Error('Invalid encrypted string format.');
  const key = getKey();
  const iv  = Buffer.from(ivHex, 'hex');
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

module.exports = { encrypt, decrypt };
