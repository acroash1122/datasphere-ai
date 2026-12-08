jest.mock('../src/services/invitationEmail', () => ({ sendInvitation: jest.fn() }));
const request = require('supertest');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const app = require('../src/app');
const mail = require('../src/services/invitationEmail');
const audit = require('../src/services/audit.service');
const { UserInvitation, User, Role, AuditEvent } = require('../src/models');
const { tokenHash } = require('../src/services/invitation.service');
const { resetData, createUser, authHeader, closeAll } = require('./helpers/fixtures');

let admin, analyst, viewer, foreign, counter = 0;
const payload = extra => ({ name: 'New Teammate', email: `invite-${++counter}@example.com`, role: 'ROLE_EDITOR', ...extra });
const create = (body, user = admin) => request(app).post('/api/invitations').set(authHeader(user)).send(body);
const token = () => mail.sendInvitation.mock.calls.at(-1)[0].token;
const inspect = value => request(app).post('/api/auth/invitations/inspect').send({ token: value });
const accept = (value, extra = {}) => request(app).post('/api/auth/invitations/accept').send({ token: value, password: 'NewPassw0rd!', ...extra });
const list = (user = admin) => request(app).get('/api/invitations').set(authHeader(user));
const update = (id, action, user = admin) => request(app).post(`/api/invitations/${id}/${action}`).set(authHeader(user)).send({});

beforeAll(async () => {
  await resetData();
  admin = await createUser(); foreign = await createUser();
  analyst = await createUser({ role: 'ROLE_EDITOR', workspace: { id: admin.workspace_id } });
  viewer = await createUser({ role: 'ROLE_VIEWER', workspace: { id: admin.workspace_id } });
});
beforeEach(() => { mail.sendInvitation.mockReset(); mail.sendInvitation.mockResolvedValue({ accepted: true }); process.env.INVITATION_RESEND_COOLDOWN_SECONDS = '0'; delete process.env.INVITATION_EXPIRY_HOURS; });
afterAll(async () => { delete process.env.INVITATION_RESEND_COOLDOWN_SECONDS; await closeAll(); });

test('requires Administrator authorization for list/create/resend/revoke', async () => {
  expect((await request(app).post('/api/invitations').send(payload())).status).toBe(401);
  for (const user of [analyst, viewer]) {
    expect((await create(payload(), user)).status).toBe(403);
    expect((await list(user)).status).toBe(403);
    expect((await update(crypto.randomUUID(), 'resend', user)).status).toBe(403);
    expect((await update(crypto.randomUUID(), 'revoke', user)).status).toBe(403);
  }
  expect(mail.sendInvitation).not.toHaveBeenCalled();
});

test('stores only a hash, derives workspace, preserves internal role, and creates no account until acceptance', async () => {
  const body = payload({ email: '  Jane.Smith+Team@Example.com  ', workspace_id: foreign.workspace_id });
  const r = await create(body);
  expect(r.status).toBe(201);
  expect(r.body.message).toContain('Inbox delivery is not confirmed');
  expect(r.body.invitation).toMatchObject({ email: 'jane.smith+team@example.com', role: 'ROLE_EDITOR', status: 'PENDING', email_status: 'SENT' });
  const raw = await UserInvitation.findByPk(r.body.invitation.id);
  expect(raw.workspace_id).toBe(admin.workspace_id);
  expect(raw.token_hash).toBe(tokenHash(token()));
  expect(raw.token_hash).not.toBe(token());
  expect(new Date(raw.expires_at) - Date.now()).toBeGreaterThan(23.9 * 3600000);
  expect(await User.findOne({ where: { email: raw.email } })).toBeNull();
  expect(JSON.stringify(r.body)).not.toContain(token());
  expect(JSON.stringify((await list()).body)).not.toContain('token_hash');
  const events = await AuditEvent.findAll({ where: { workspace_id: admin.workspace_id } });
  expect(JSON.stringify(events)).not.toContain(token());
});

test.each(['ROLE_ADMIN', 'ROLE_EDITOR', 'ROLE_VIEWER'])('acceptance creates the existing User model with stored %s and existing JWT/login behavior', async role => {
  const body = payload({ role });
  await create(body);
  const secret = token();
  const r = await accept(secret, { role: 'ROLE_ADMIN', workspace_id: foreign.workspace_id, email: 'attacker@example.com', name: 'attacker' });
  expect(r.status).toBe(201);
  expect(r.body.user).toMatchObject({ email: body.email, name: body.name, role, workspace_id: admin.workspace_id });
  expect(jwt.verify(r.body.token, process.env.JWT_SECRET)).toMatchObject({ role, workspace_id: admin.workspace_id });
  const user = await User.findByPk(r.body.user.id);
  expect(user.status).toBe('ACTIVE');
  expect(await bcrypt.compare('NewPassw0rd!', user.password_hash)).toBe(true);
  expect(user.password_hash).toMatch(/^\$2[ab]\$12\$/);
  expect((await accept(secret)).status).toBe(400);
  expect((await inspect(secret)).status).toBe(400);
  const login = await request(app).post('/api/auth/login').send({ email: body.email, password: 'NewPassw0rd!' });
  expect(login.status).toBe(200);
  expect(login.body.user.role).toBe(role);
});

test('duplicate and case-variant invitations are rejected; existing accounts are never overwritten', async () => {
  const body = payload();
  expect((await create(body)).status).toBe(201);
  expect((await create({ ...body, email: body.email.toUpperCase() })).status).toBe(409);
  expect((await create(payload({ email: analyst.email }))).status).toBe(409);
  expect(mail.sendInvitation).toHaveBeenCalledTimes(1);
});

test('parallel creation sends one invitation only', async () => {
  const body = payload();
  const responses = await Promise.all([create(body), create(body)]);
  expect(responses.map(r => r.status).sort()).toEqual([201, 409]);
  expect(mail.sendInvitation).toHaveBeenCalledTimes(1);
});

test('parallel acceptance activates exactly one account', async () => {
  const body = payload(); await create(body); const secret = token();
  const responses = await Promise.all([accept(secret), accept(secret)]);
  expect(responses.map(r => r.status).sort()).toEqual([201, 400]);
  expect(await User.count({ where: { email: body.email } })).toBe(1);
});

test('expiry is enforced and expired invitations can be resent with a fresh token', async () => {
  process.env.INVITATION_EXPIRY_HOURS = '2';
  const r = await create(payload()), old = token();
  const row = await UserInvitation.findByPk(r.body.invitation.id);
  expect(new Date(row.expires_at) - Date.now()).toBeLessThanOrEqual(2 * 3600000);
  await row.update({ expires_at: new Date(Date.now() - 1000) });
  expect((await inspect(old)).status).toBe(400);
  expect((await accept(old)).status).toBe(400);
  expect((await list()).body.invitations.find(i => i.id === row.id).status).toBe('EXPIRED');
  expect((await update(row.id, 'resend')).status).toBe(200);
  expect(token()).not.toBe(old);
  expect((await inspect(token())).status).toBe(200);
  expect((await inspect(old)).status).toBe(400);
});

test('resend rotates tokens, respects cooldown, and cannot alter the assigned role', async () => {
  const r = await create(payload()), old = token();
  process.env.INVITATION_RESEND_COOLDOWN_SECONDS = '60';
  expect((await update(r.body.invitation.id, 'resend')).status).toBe(429);
  await UserInvitation.update({ last_sent_at: new Date(Date.now() - 61000) }, { where: { id: r.body.invitation.id } });
  const resent = await request(app).post(`/api/invitations/${r.body.invitation.id}/resend`).set(authHeader(admin)).send({ role: 'ROLE_ADMIN' });
  expect(resent.status).toBe(200);
  expect(resent.body.invitation.role).toBe('ROLE_EDITOR');
  const { last_sent_at, resend_available_at } = resent.body.invitation;
  expect(Date.parse(resend_available_at) - Date.parse(last_sent_at)).toBe(60000);
  expect((await accept(old)).status).toBe(400);
});

test('revocation invalidates tokens; accepted and revoked invitations cannot be resent', async () => {
  const r = await create(payload()), secret = token();
  expect((await update(r.body.invitation.id, 'revoke')).status).toBe(200);
  expect((await update(r.body.invitation.id, 'revoke')).status).toBe(200);
  expect((await accept(secret)).status).toBe(400);
  expect((await update(r.body.invitation.id, 'resend')).status).toBe(409);
  const second = await create(payload()); await accept(token());
  expect((await update(second.body.invitation.id, 'revoke')).status).toBe(409);
  expect((await update(second.body.invitation.id, 'resend')).status).toBe(409);
});

test('workspace isolation prevents listing, resend, and revoke by foreign admins', async () => {
  const r = await create(payload());
  expect((await list(foreign)).body.invitations).toEqual([]);
  expect((await update(r.body.invitation.id, 'resend', foreign)).status).toBe(404);
  expect((await update(r.body.invitation.id, 'revoke', foreign)).status).toBe(404);
});

test('same email may receive separate workspace invites but can activate only one account', async () => {
  const body = payload(); await create(body); const first = token();
  await create(body, foreign); const second = token();
  expect((await accept(first)).status).toBe(201);
  expect((await accept(second)).status).toBe(400);
  const user = await User.findOne({ where: { email: body.email } });
  expect(user.workspace_id).toBe(admin.workspace_id);
});

test.each(['SUSPENDED', 'DEMOTED'])('acceptance fails when the inviter is %s', async state => {
  const inviter = await createUser({ workspace: { id: admin.workspace_id } });
  await create(payload(), inviter); const secret = token();
  if (state === 'SUSPENDED') await inviter.update({ status: 'SUSPENDED' });
  else await inviter.update({ role_id: (await Role.findOne({ where: { role_name: 'ROLE_VIEWER' } })).id });
  expect((await inspect(secret)).status).toBe(400);
  expect((await accept(secret)).status).toBe(400);
});

test('SMTP failure is explicit, creates no active user, disables its token, and is recoverable by resend', async () => {
  mail.sendInvitation.mockRejectedValueOnce(new Error('secret provider message'));
  const body = payload(); const r = await create(body); const failed = token();
  expect(r.status).toBe(503);
  expect(r.body.error).toContain('email submission was not confirmed');
  expect(JSON.stringify(r.body)).not.toContain('secret provider message');
  expect(r.body.invitation.email_status).toBe('FAILED');
  expect((await UserInvitation.findByPk(r.body.invitation.id)).token_hash).toBeNull();
  expect((await accept(failed)).status).toBe(400);
  expect(await User.findOne({ where: { email: body.email } })).toBeNull();
  expect((await update(r.body.invitation.id, 'resend')).status).toBe(200);
  expect((await inspect(token())).status).toBe(200);
});

test('unconfirmed provider result is a failure, not a delivery claim', async () => {
  mail.sendInvitation.mockResolvedValueOnce({ accepted: false });
  expect((await create(payload())).status).toBe(503);
});

test('revocation wins while SMTP is in flight', async () => {
  let finish; mail.sendInvitation.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const body = payload(); const pending = create(body).then(r => r);
  while (!finish) await new Promise(resolve => setTimeout(resolve, 10));
  const row = await UserInvitation.findOne({ where: { email: body.email } });
  const secret = token();
  expect((await update(row.id, 'revoke')).status).toBe(200);
  finish({ accepted: true });
  expect((await pending).status).toBe(409);
  expect((await accept(secret)).status).toBe(400);
});

test('audit failure rolls back account creation and leaves token usable', async () => {
  const body = payload(); await create(body); const secret = token();
  const spy = jest.spyOn(audit, 'record').mockResolvedValueOnce(null);
  const r = await accept(secret); spy.mockRestore();
  expect(r.status).toBe(503);
  expect(await User.findOne({ where: { email: body.email } })).toBeNull();
  expect((await accept(secret)).status).toBe(201);
});

test.each([
  { role: 'Analyst' }, { role: 'ROLE_OWNER' }, { email: 'invalid' }, { name: '' }, { name: 'bad\r\nBcc: injected@example.com' },
])('rejects invalid invitation fields', async invalid => {
  expect((await create(payload(invalid))).status).toBe(422);
  expect(mail.sendInvitation).not.toHaveBeenCalled();
});
test('rejects invalid tokens/passwords and leaves existing stored assignments unchanged', async () => {
  expect((await inspect('bad')).status).toBe(422);
  expect((await accept(crypto.randomBytes(32).toString('base64url'))).status).toBe(400);
  await create(payload()); const secret = token();
  expect((await accept(secret, { password: 'short' })).status).toBe(422);
  expect((await accept(secret, { password: '😀'.repeat(30) })).status).toBe(422);
  const existing = await User.findByPk(analyst.id);
  expect(existing.role_id).toBe(analyst.role_id);
  expect((await list()).headers['cache-control']).toBe('no-store');
});

test('public token inspection is rate-limited per IP', async () => {
  const saved = process.env.RATE_LIMIT_IN_TESTS;
  process.env.RATE_LIMIT_IN_TESTS = 'on';
  try {
    for (let i = 0; i < 30; i++) expect((await inspect(crypto.randomBytes(32).toString('base64url'))).status).toBe(400);
    expect((await inspect(crypto.randomBytes(32).toString('base64url'))).status).toBe(429);
  } finally { process.env.RATE_LIMIT_IN_TESTS = saved || 'off'; }
});
