/**
 * Rate limits (middleware/rateLimits.js), switched on for this file only
 * (RATE_LIMIT_IN_TESTS=on): the general /api limit is generous (default 1000
 * per 15 min — the old 100 locked a clicking demo out), and login / register
 * have their own strict limit keyed by client IP + email.
 * Its own file: the limiters keep their counters in memory per app instance.
 */
const request = require('supertest');
const app     = require('../src/app');
const { resetData, closeAll } = require('./helpers/fixtures');

const saved = {};
const setEnv = (vars) => {
  for (const [k, v] of Object.entries(vars)) {
    if (!(k in saved)) saved[k] = process.env[k];
    process.env[k] = v;
  }
};

beforeAll(async () => {
  await resetData();
  setEnv({ RATE_LIMIT_IN_TESTS: 'on' });
});
afterAll(async () => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  await closeAll();
});

const login = (email) => request(app).post('/api/auth/login').send({ email, password: 'wrong-password' });

describe('general /api limit', () => {
  test('150 requests from one IP in a window are fine with the default limit (old limit: 100)', async () => {
    delete process.env.RATE_LIMIT_MAX;                     // → default 1000
    for (let i = 0; i < 150; i++) {
      const res = await request(app).get('/api/no-such-route');
      expect(res.status).toBe(404);
    }
  });
});

describe('login / register limit (per IP + email)', () => {
  test('the 4th attempt for one email is 429 with AUTH_RATE_LIMIT_MAX=3; other emails are unaffected', async () => {
    setEnv({ AUTH_RATE_LIMIT_MAX: '3' });
    for (let i = 0; i < 3; i++) {
      expect((await login('target@example.com')).status).toBe(401);
    }
    const limited = await login('Target@Example.com');      // same account, other casing
    expect(limited.status).toBe(429);
    expect(limited.body.error).toMatch(/Too many sign-in attempts/);

    expect((await login('someone-else@example.com')).status).toBe(401);
    const reg = await request(app).post('/api/auth/register')
      .send({ name: 'T', email: 'target@example.com', password: 'longenough1' });
    expect(reg.status).toBe(429);                           // register shares the limiter
  });

  test('RATE_LIMIT_MAX is read per request; /health is never limited', async () => {
    setEnv({ RATE_LIMIT_MAX: '1' });
    const res = await request(app).get('/api/no-such-route');
    expect(res.status).toBe(429);
    expect(res.body.error).toMatch(/Too many requests/);
    expect((await request(app).get('/health')).status).toBe(200);
  });
});
