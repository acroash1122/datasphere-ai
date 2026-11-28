/**
 * Auth: registration (creates a workspace + Admin), validation, login,
 * lockout (atomic under parallel guesses), no account enumeration,
 * case-insensitive emails without Gmail dot / +tag stripping, JWT expiry,
 * suspension.
 */
const request = require('supertest');
const jwt     = require('jsonwebtoken');
const bcrypt  = require('bcryptjs');
const app     = require('../src/app');
const { User, Workspace, Role, AuditEvent } = require('../src/models');
const { resetData, createUser, authHeader, PASSWORD, closeAll } = require('./helpers/fixtures');

beforeAll(resetData);
afterAll(closeAll);

const register = (body) => request(app).post('/api/auth/register').send(body);
const login    = (body) => request(app).post('/api/auth/login').send(body);
const INVALID  = { error: 'Invalid email or password.' };

describe('POST /api/auth/register', () => {
  test('creates a new workspace and makes the registrant its Admin', async () => {
    const res = await register({ name: 'Ayesha', email: 'Ayesha@Example.com', password: 'longenough1' });

    expect(res.status).toBe(201);
    expect(res.body.token).toEqual(expect.any(String));
    expect(res.body.user).toEqual({
      id:             expect.any(String),
      name:           'Ayesha',
      email:          'ayesha@example.com',
      role:           'ROLE_ADMIN',
      workspace_id:   expect.any(String),
      workspace_name: "Ayesha's Workspace",
    });
    expect(res.body.user).not.toHaveProperty('password_hash');

    const ws = await Workspace.findByPk(res.body.user.workspace_id);
    expect(ws.name).toBe("Ayesha's Workspace");

    const user = await User.findByPk(res.body.user.id, { include: [{ model: Role, as: 'Role' }] });
    expect(user.Role.role_name).toBe('ROLE_ADMIN');
    expect(user.workspace_id).toBe(ws.id);

    const claims = jwt.verify(res.body.token, process.env.JWT_SECRET);
    expect(claims).toMatchObject({
      user_id: user.id, email: 'ayesha@example.com', role: 'ROLE_ADMIN', workspace_id: ws.id,
    });
    expect(claims.exp - claims.iat).toBe(60 * 60);
  });

  test('every registration gets its own workspace (no shared global pool)', async () => {
    const a = await register({ name: 'Bilal', email: 'bilal@example.com', password: 'longenough1' });
    const b = await register({ name: 'Sana',  email: 'sana@example.com',  password: 'longenough1' });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.body.user.role).toBe('ROLE_ADMIN');
    expect(a.body.user.workspace_id).not.toBe(b.body.user.workspace_id);
  });

  test('duplicate email → 409', async () => {
    await register({ name: 'Dup', email: 'dup@example.com', password: 'longenough1' });
    const res = await register({ name: 'Dup 2', email: 'DUP@example.com', password: 'longenough1' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/already exists/);
  });

  test.each([
    ['missing name',   { email: 'v1@example.com', password: 'longenough1' }, /Name is required/],
    ['blank name',     { name: '   ', email: 'v2@example.com', password: 'longenough1' }, /Name is required/],
    ['invalid email',  { name: 'V', email: 'not-an-email', password: 'longenough1' }, /Valid email/],
    ['missing email',  { name: 'V', password: 'longenough1' }, /Valid email/],
    ['short password', { name: 'V', email: 'v3@example.com', password: 'short' }, /at least 8/],
  ])('validation: %s → 422', async (_label, body, message) => {
    const res = await register(body);
    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(message);
  });

  test('a failed registration leaves no orphan workspace', async () => {
    const before = await Workspace.count();
    await register({ name: 'X', email: 'dup@example.com', password: 'longenough1' });   // 409
    expect(await Workspace.count()).toBe(before);
  });

  test('GET /api/auth/user-count is removed', async () => {
    const res = await request(app).get('/api/auth/user-count');
    expect(res.status).toBe(404);
  });
});

describe('POST /api/auth/login', () => {
  test('valid credentials → 200 with token, workspace_id and workspace_name', async () => {
    const user = await createUser({ role: 'ROLE_EDITOR' });
    const res  = await login({ email: user.email, password: PASSWORD });

    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({
      id: user.id, role: 'ROLE_EDITOR', workspace_id: user.workspace_id, workspace_name: expect.any(String),
    });
    const claims = jwt.verify(res.body.token, process.env.JWT_SECRET);
    expect(claims.workspace_id).toBe(user.workspace_id);
  });

  // (Previously asserted "Invalid password. 4 attempt(s) remaining before
  // lockout." — that told an attacker the email exists. Now one generic 401.)
  test('wrong password → generic 401 (no attempts count) and counts the attempt', async () => {
    const user = await createUser();
    const res  = await login({ email: user.email, password: 'wrong-password' });
    expect(res.status).toBe(401);
    expect(res.body).toEqual(INVALID);
    await user.reload();
    expect(user.login_attempts).toBe(1);
  });

  test('unknown email → the same 401 body, after a (dummy) bcrypt compare', async () => {
    const compare = jest.spyOn(bcrypt, 'compare');
    try {
      const res = await login({ email: 'nobody@example.com', password: 'whatever1' });
      expect(res.status).toBe(401);
      expect(res.body).toEqual(INVALID);
      expect(compare).toHaveBeenCalledTimes(1);           // same work as a real wrong password
      expect(compare.mock.calls[0][1]).toMatch(/^\$2[aby]\$12\$/);
    } finally {
      compare.mockRestore();
    }
  });

  test('validation: missing password → 422', async () => {
    const res = await login({ email: 'a@example.com' });
    expect(res.status).toBe(422);
  });

  test('lockout after 5 failures → 423, even with the right password', async () => {
    const user = await createUser();
    for (let i = 1; i <= 5; i++) {
      const res = await login({ email: user.email, password: 'wrong-password' });
      expect(res.status).toBe(401);
    }
    const locked = await login({ email: user.email, password: PASSWORD });
    expect(locked.status).toBe(423);
    expect(locked.body.error).toMatch(/Account locked/);
  });

  test('a successful login resets the failure count', async () => {
    const user = await createUser();
    for (let i = 0; i < 3; i++) await login({ email: user.email, password: 'wrong-password' });
    expect((await login({ email: user.email, password: PASSWORD })).status).toBe(200);
    await user.reload();
    expect(user.login_attempts).toBe(0);
  });

  test('suspended account + correct password → 403', async () => {
    const user = await createUser({ status: 'SUSPENDED' });
    const res  = await login({ email: user.email, password: PASSWORD });
    expect(res.status).toBe(403);
  });

  test('suspended account + wrong password → the generic 401 (suspension not revealed)', async () => {
    const user = await createUser({ status: 'SUSPENDED' });
    const res  = await login({ email: user.email, password: 'wrong-password' });
    expect(res.status).toBe(401);
    expect(res.body).toEqual(INVALID);
  });

  test('30 parallel wrong passwords lock the account (atomic count); the right password then gets 423', async () => {
    const user = await createUser();
    const results = await Promise.all(Array.from({ length: 30 },
      () => login({ email: user.email, password: 'wrong-password' })));
    expect(results.every(r => r.status === 401 || r.status === 423)).toBe(true);

    await user.reload();
    expect(user.login_attempts).toBeGreaterThanOrEqual(5);
    expect(user.locked_until.getTime()).toBeGreaterThan(Date.now());
    expect(await AuditEvent.count({ where: { user_id: user.id, event_type: 'LOCKOUT' } })).toBe(1);

    const correct = await login({ email: user.email, password: PASSWORD });
    expect(correct.status).toBe(423);
    expect(correct.body.error).toMatch(/Account locked/);
  });

  test('an expired lock starts a fresh count', async () => {
    const user = await createUser();
    await user.update({ login_attempts: 5, locked_until: new Date(Date.now() - 1000) });
    expect((await login({ email: user.email, password: 'wrong-password' })).status).toBe(401);
    await user.reload();
    expect(user.login_attempts).toBe(1);
    expect(user.locked_until).toBeNull();
    expect((await login({ email: user.email, password: PASSWORD })).status).toBe(200);
  });
});

describe('emails: lower-cased only, matched case-insensitively', () => {
  test('register keeps Gmail dots and +tags (only lower-cases)', async () => {
    const res = await register({ name: 'Dotty', email: 'First.Last+Demo@Gmail.com', password: 'longenough1' });
    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe('first.last+demo@gmail.com');
    expect((await login({ email: 'first.last+demo@gmail.com', password: 'longenough1' })).status).toBe(200);
    // the stripped form is a DIFFERENT address, not this account
    expect((await login({ email: 'firstlast@gmail.com', password: 'longenough1' })).status).toBe(401);
  });

  test('a legacy mixed-case row (dots, +tag) can log in, and blocks a case-variant sign-up', async () => {
    const user = await createUser({ email: 'Legacy.User+Tag@Example.COM' });
    for (const typed of ['legacy.user+tag@example.com', 'LEGACY.USER+TAG@EXAMPLE.COM', ' Legacy.User+Tag@Example.COM ']) {
      const res = await login({ email: typed, password: PASSWORD });
      expect({ typed, status: res.status }).toEqual({ typed, status: 200 });
      expect(res.body.user.id).toBe(user.id);
    }
    const dup = await register({ name: 'Copy', email: 'legacy.user+tag@example.com', password: 'longenough1' });
    expect(dup.status).toBe(409);
  });

  test('an Admin cannot create a case-variant of an existing email', async () => {
    const admin = await createUser({ role: 'ROLE_ADMIN' });
    await createUser({ email: 'Taken.Person@Example.com' });
    const res = await request(app).post('/api/users').set(authHeader(admin))
      .send({ name: 'X', email: 'taken.person@example.com', password: 'longenough1', role: 'ROLE_VIEWER' });
    expect(res.status).toBe(409);
    const kept = await request(app).post('/api/users').set(authHeader(admin))
      .send({ name: 'Y', email: 'Jo.Doe+team@Gmail.com', password: 'longenough1', role: 'ROLE_VIEWER' });
    expect(kept.status).toBe(201);
    expect(kept.body.user.email).toBe('jo.doe+team@gmail.com');
  });
});

describe('auth middleware', () => {
  test('no token → 401', async () => {
    expect((await request(app).get('/api/connections')).status).toBe(401);
  });

  test('garbage token → 401', async () => {
    const res = await request(app).get('/api/connections').set('Authorization', 'Bearer not.a.jwt');
    expect(res.status).toBe(401);
  });

  test('expired JWT → 401', async () => {
    const user = await createUser();
    const res  = await request(app).get('/api/connections').set(authHeader(user, { expiresIn: -10 }));
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/expired/i);
  });

  test('token signed with another secret → 401', async () => {
    const user  = await createUser();
    const token = jwt.sign({ user_id: user.id }, 'some-other-secret');
    const res   = await request(app).get('/api/connections').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  test('suspended after login → the still-valid token gets 403', async () => {
    const user = await createUser();
    await user.update({ status: 'SUSPENDED' });
    const res = await request(app).get('/api/connections').set(authHeader(user));
    expect(res.status).toBe(403);
  });

  test('live role wins over the JWT claim', async () => {
    const viewer = await createUser({ role: 'ROLE_VIEWER' });
    // Token claims ROLE_ADMIN, DB says ROLE_VIEWER → still forbidden
    const res = await request(app).get('/api/users').set(authHeader(viewer, { roleName: 'ROLE_ADMIN' }));
    expect(res.status).toBe(403);
  });

  test('deleted user → 401', async () => {
    const user    = await createUser();
    const headers = authHeader(user);
    await user.destroy();
    expect((await request(app).get('/api/connections').set(headers)).status).toBe(401);
  });
});

describe('global error handling', () => {
  test('malformed JSON body → 400', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email": ');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Malformed JSON/);
  });
});
