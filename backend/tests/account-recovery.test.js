jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));
const { randomBytes, createHash } = require('node:crypto');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const { OAuth2Client } = require('google-auth-library');
const app = require('../src/app');
const { User } = require('../src/models');
const { resetData, createUser, authHeader, PASSWORD, closeAll } = require('./helpers/fixtures');

beforeAll(resetData);
afterAll(closeAll);

test('Remember me issues an explicitly selected seven-day session', async () => {
  const user = await createUser({ role: 'ROLE_EDITOR' });
  const result = await request(app).post('/api/auth/login').send({ email: user.email, password: PASSWORD, remember: true });
  expect(result.status).toBe(200);
  const { exp, iat } = jwt.verify(result.body.token, process.env.JWT_SECRET);
  expect(exp - iat).toBe(7 * 86400);
  expect(result.body.user.role).toBe('ROLE_EDITOR');
});

test('resets a password once and invalidates previously issued sessions', async () => {
  const user = await createUser();
  const token = randomBytes(32).toString('base64url');
  await user.update({
    password_reset_hash: createHash('sha256').update(token).digest('hex'),
    password_reset_expires_at: new Date(Date.now() + 60_000),
  });
  const reset = () => request(app).post('/api/auth/password-reset/complete').send({ token, password: 'New-pass-1234' });
  const results = await Promise.all([reset(), reset()]);
  expect(results.map(result => result.status).sort()).toEqual([200, 400]);
  expect((await request(app).get('/api/connections').set(authHeader(user))).status).toBe(401);
  const login = await request(app).post('/api/auth/login').send({ email: user.email, password: 'New-pass-1234' });
  expect(login.status).toBe(200);
  expect((await request(app).get('/api/connections').set('Authorization', 'Bearer ' + login.body.token)).status).toBe(200);
});

test('the reset email contains a token fragment and the request responds generically', async () => {
  const user = await createUser();
  process.env.SMTP_HOST = 'smtp.example.test';
  process.env.SMTP_FROM = 'sender@example.test';
  process.env.INVITATION_APP_URL = 'https://app.example.test';
  let delivered;
  const sent = new Promise(resolve => { delivered = resolve; });
  nodemailer.createTransport.mockReturnValue({
    sendMail: async message => {
      delivered(message);
      return { accepted: [user.email], rejected: [] };
    },
    close: jest.fn(),
  });
  try {
    const recover = email => request(app).post('/api/auth/password-reset/request').send({ email });
    const known = await recover(user.email);
    const unknown = await recover('unknown@example.test');
    expect(known.status).toBe(202);
    expect(known.body).toEqual(unknown.body);
    const mail = await sent;
    expect(mail.to).toBe(user.email);
    expect(mail.text).toMatch(/https:\/\/app\.example\.test\/reset-password#token=[A-Za-z0-9_-]{43}/);
  } finally {
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_FROM;
    delete process.env.INVITATION_APP_URL;
  }
});

describe('Google sign-in and explicit linking', () => {
  beforeEach(() => {
    process.env.GOOGLE_CLIENT_ID = 'fixture-client';
    process.env.GOOGLE_CLIENT_SECRET = 'fixture-secret';
    process.env.FRONTEND_URL = 'http://localhost:5173';
  });
  afterEach(() => {
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.FRONTEND_URL;
    jest.restoreAllMocks();
  });

  async function start(profile, header) {
    const base = '/api/auth/google/' + (header ? 'link/' : '');
    const session = request.agent(app);
    const initial = await session.post(base + 'start').set(header || {}).send({});
    expect(initial.status).toBe(200);
    const url = new URL(initial.body.url);
    const state = url.searchParams.get('state');
    jest.spyOn(OAuth2Client.prototype, 'getToken').mockResolvedValue({ tokens: { id_token: 'fixture' } });
    jest.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockResolvedValue({
      getPayload: () => ({ ...profile, email_verified: true, nonce: url.searchParams.get('nonce') }),
    });
    return (submittedState = state) => session.post(base + 'finish').set(header || {}).send({ code: 'fixture', state: submittedState });
  }

  test('rejects unmatched state and signs a new Google user into a personal workspace', async () => {
    const finish = await start({ sub: 'new-google-id', email: 'new-google@example.test', name: 'Google User' });
    expect((await finish('login.' + 'a'.repeat(43))).status).toBe(400);
    const signedIn = await finish();
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.user.role).toBe('ROLE_ADMIN');
    expect((await finish()).status).toBe(400);
  });

  test('preserves an existing Analyst role and workspace after explicit linking', async () => {
    const user = await createUser({ role: 'ROLE_EDITOR' });
    const profile = { sub: 'existing-google-id', email: user.email, name: user.name };
    expect((await (await start(profile))()).status).toBe(409);
    expect((await (await start(profile, authHeader(user)))()).body).toEqual({ linked: true });
    const signedIn = await (await start(profile))();
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.user).toMatchObject({ id: user.id, role: 'ROLE_EDITOR', workspace_id: user.workspace_id });
  });
});
