/**
 * Credential encryption (encryption.service.js, plan 7.1): AES-256-GCM round
 * trip, tamper detection, legacy CBC compatibility, and the one-off
 * re-encryption script (scripts/reencrypt-credentials.js) on test rows.
 */
const path         = require('path');
const { execFile } = require('child_process');
const { encrypt, decrypt, isLegacy, isV2, encryptLegacyCbc } = require('../src/services/encryption.service');
const { reencryptAll } = require('../scripts/reencrypt-credentials');
const { sequelize, DatabaseConnection } = require('../src/models');
const { resetData, createUser, createConnection, closeAll } = require('./helpers/fixtures');

afterAll(closeAll);

// Flip one hex digit of part `index` of a 'v2:iv:tag:ct' string
function tamper(stored, index) {
  const parts = stored.split(':');
  const p = parts[index];
  parts[index] = (p[0] === '0' ? '1' : '0') + p.slice(1);
  return parts.join(':');
}

describe('encryption.service — AES-256-GCM', () => {
  test.each([
    ['simple password', 'hunter2'],
    ['URI-hostile characters', 'p@ss:w/rd?#%&=+ ;'],
    ['unicode', 'пароль-密码-🔐'],
    ['empty string', ''],
  ])('round trip: %s', (_label, plaintext) => {
    const ciphertext = encrypt(plaintext);
    expect(ciphertext).not.toContain(plaintext || '\u0000');
    expect(decrypt(ciphertext)).toBe(plaintext);
  });

  test('format is v2:<12-byte iv>:<16-byte tag>:<ciphertext>', () => {
    const c = encrypt('same-secret');
    const [v, iv, tag, ct] = c.split(':');
    expect(v).toBe('v2');
    expect(iv).toMatch(/^[0-9a-f]{24}$/);
    expect(tag).toMatch(/^[0-9a-f]{32}$/);
    expect(ct).toMatch(/^[0-9a-f]+$/);
    expect(isV2(c)).toBe(true);
    expect(isLegacy(c)).toBe(false);
  });

  test('a fresh IV every time: same plaintext → different ciphertexts', () => {
    const a = encrypt('same-secret');
    const b = encrypt('same-secret');
    expect(a).not.toBe(b);
    expect(a.split(':')[1]).not.toBe(b.split(':')[1]);   // IV part differs
    expect(decrypt(a)).toBe('same-secret');
    expect(decrypt(b)).toBe('same-secret');
  });

  test.each([
    ['ciphertext', 3],
    ['auth tag', 2],
    ['IV', 1],
  ])('tampered %s is rejected (never garbage)', (_label, index) => {
    const good = encrypt('a-long-enough-database-password');
    expect(() => decrypt(tamper(good, index))).toThrow(/tampered|corrupted/);
  });

  test('truncated ciphertext / missing parts are rejected', () => {
    const good = encrypt('secret-value');
    const [v, iv, tag, ct] = good.split(':');
    expect(() => decrypt(`${v}:${iv}:${tag}:${ct.slice(0, -2)}`)).toThrow();
    expect(() => decrypt(`${v}:${iv}:${tag}`)).toThrow(/format/);
    expect(() => decrypt(`${v}:${iv}:${tag.slice(0, 10)}:${ct}`)).toThrow(/format/);
  });

  test('a different key cannot decrypt (and the error carries no secret)', () => {
    const c = encrypt('top-secret-pw');
    const saved = process.env.ENCRYPTION_KEY;
    process.env.ENCRYPTION_KEY = 'f'.repeat(64);
    try {
      let message = '';
      try { decrypt(c); } catch (err) { message = err.message; }
      expect(message).toMatch(/Decryption failed/);
      expect(message).not.toContain('top-secret-pw');
    } finally {
      process.env.ENCRYPTION_KEY = saved;
    }
  });

  test('malformed input is rejected', () => {
    expect(() => decrypt('not-encrypted')).toThrow();
    expect(() => decrypt(null)).toThrow();
  });

  test('a wrong-length ENCRYPTION_KEY is rejected', () => {
    const saved = process.env.ENCRYPTION_KEY;
    process.env.ENCRYPTION_KEY = 'abcd';
    try {
      expect(() => encrypt('x')).toThrow(/64 hex characters/);
    } finally {
      process.env.ENCRYPTION_KEY = saved;
    }
  });
});

describe('legacy AES-256-CBC values still decrypt', () => {
  test('legacy iv:ct round trip', () => {
    const legacy = encryptLegacyCbc('old-password@host');
    expect(isLegacy(legacy)).toBe(true);
    expect(isV2(legacy)).toBe(false);
    expect(legacy.split(':')[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(decrypt(legacy)).toBe('old-password@host');
  });
});

describe('scripts/reencrypt-credentials.js', () => {
  let rows;

  beforeAll(async () => {
    await resetData();
    const admin = await createUser({ role: 'ROLE_ADMIN' });
    const mk = (overrides) => createConnection({
      workspace_id: admin.workspace_id, created_by: admin.id, withSchema: false, overrides,
    });
    rows = {
      legacyBoth: await mk({ encrypted_password: encryptLegacyCbc('pw-one'),
                             encrypted_uri: encryptLegacyCbc('postgres://u:pw-one@h/db') }),
      legacyPw:   await mk({ encrypted_password: encryptLegacyCbc('p@ss:two') }),
      alreadyV2:  await mk({ encrypted_password: encrypt('pw-three') }),
      deleted:    await mk({ encrypted_password: encryptLegacyCbc('pw-four') }),
    };
    await rows.deleted.destroy();             // soft-deleted rows are upgraded too
  });

  const raw = async (id) => (await sequelize.query(
    'SELECT "encrypted_password", "encrypted_uri" FROM "database_connections" WHERE "id" = $1',
    { bind: [id], plain: true }));

  test('upgrades every legacy value in one transaction and keeps the plaintext', async () => {
    const before = await raw(rows.alreadyV2.id);
    const counts = await reencryptAll(sequelize);
    expect(counts).toEqual({ rows: 4, upgraded: 4, already_v2: 1, empty: 3, unrecognised: 0 });

    const a = await raw(rows.legacyBoth.id);
    expect(isV2(a.encrypted_password) && isV2(a.encrypted_uri)).toBe(true);
    expect(decrypt(a.encrypted_password)).toBe('pw-one');
    expect(decrypt(a.encrypted_uri)).toBe('postgres://u:pw-one@h/db');
    expect(decrypt((await raw(rows.legacyPw.id)).encrypted_password)).toBe('p@ss:two');
    expect(decrypt((await raw(rows.deleted.id)).encrypted_password)).toBe('pw-four');
    expect(await raw(rows.alreadyV2.id)).toEqual(before);          // untouched
  });

  test('is idempotent: a second run upgrades nothing', async () => {
    const counts = await reencryptAll(sequelize);
    expect(counts.upgraded).toBe(0);
    expect(counts.already_v2).toBe(5);
  });

  test('the app still connects with an upgraded row', async () => {
    const conn = await DatabaseConnection.findByPk(rows.legacyPw.id);
    expect(decrypt(conn.encrypted_password)).toBe('p@ss:two');
  });

  test('the CLI (npm run reencrypt) prints counts only — no secrets, no ciphertext', async () => {
    await DatabaseConnection.update(
      { encrypted_password: encryptLegacyCbc('cli-secret-pw') },
      { where: { id: rows.legacyPw.id } });
    const script = path.join(__dirname, '..', 'scripts', 'reencrypt-credentials.js');
    const { stdout, stderr } = await new Promise((resolve, reject) => {
      execFile(process.execPath, [script], { env: process.env, timeout: 30000 }, (err, out, errOut) =>
        (err ? reject(Object.assign(err, { stderr: errOut })) : resolve({ stdout: out, stderr: errOut })));
    });
    const output = stdout + stderr;
    expect(output).toMatch(/Re-encryption complete: 4 connection row\(s\); 1 value\(s\) upgraded/);
    expect(output).not.toMatch(/cli-secret-pw|v2:|[0-9a-f]{32}/);
    expect(decrypt((await raw(rows.legacyPw.id)).encrypted_password)).toBe('cli-secret-pw');
  });
});
