jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));
const nodemailer = require('nodemailer');
const { configuration, render, sendInvitation } = require('../src/services/invitationEmail');
const { redactString, redactValue } = require('../src/utils/redact');
const configured = { SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587', SMTP_FROM: 'DataSphere AI <team@example.com>', SMTP_USER: 'test', SMTP_PASS: 'secret', INVITATION_APP_URL: 'https://app.example.com', SMTP_SECURE: 'false' };
const saved = {};
beforeEach(() => { for (const key of Object.keys(configured)) { saved[key] = process.env[key]; process.env[key] = configured[key]; } });
afterEach(() => { for (const key of Object.keys(configured)) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } jest.clearAllMocks(); });
const details = { name: '<script>alert(1)</script>', email: 'recipient@example.com', workspaceName: 'Team & Data', role: 'ROLE_EDITOR', expiresAt: new Date(Date.now() + 86400000), token: 'a'.repeat(43) };
test('HTML escapes user content and includes both formats and Analyst label', () => {
  const result = render({ ...details, acceptanceUrl: 'https://app.example.com/accept-invitation#token=secret' });
  expect(result.html).not.toContain('<script>');
  expect(result.html).toContain('&lt;script&gt;');
  expect(result.text).toContain('as Analyst');
  expect(result.html).toContain('Team &amp; Data');
});
test('SMTP uses TLS, fixed trusted URL, protected content handling and checks recipient acceptance', async () => {
  const sendMail = jest.fn().mockResolvedValue({ accepted: ['recipient@example.com'], rejected: [] });
  const close = jest.fn(); nodemailer.createTransport.mockReturnValue({ sendMail, close });
  expect(await sendInvitation(details)).toEqual({ accepted: true });
  expect(nodemailer.createTransport).toHaveBeenCalledWith(expect.objectContaining({ requireTLS: true, disableFileAccess: true, disableUrlAccess: true, tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' } }));
  const message = sendMail.mock.calls[0][0];
  expect(message.text).toContain('https://app.example.com/accept-invitation#token=');
  expect(message.html).not.toContain('<script>');
  expect(close).toHaveBeenCalled();
});
test('rejected recipients never produce a success', async () => {
  nodemailer.createTransport.mockReturnValue({ sendMail: jest.fn().mockResolvedValue({ accepted: [], rejected: ['recipient@example.com'] }), close: jest.fn() });
  await expect(sendInvitation(details)).rejects.toMatchObject({ code: 'EMAIL_REJECTED' });
});
test.each(['https://app.example.com?next=evil', 'https://user:pass@app.example.com', 'http://public.example.com'])('rejects unsafe acceptance base URL %s', url => {
  process.env.INVITATION_APP_URL = url;
  expect(configuration).toThrow();
});
test('missing SMTP produces a configuration error and no fake email', async () => {
  delete process.env.SMTP_HOST;
  await expect(sendInvitation(details)).rejects.toMatchObject({ code: 'EMAIL_CONFIGURATION' });
  expect(nodemailer.createTransport).not.toHaveBeenCalled();
});
test('tokens and link fragments are redacted from logs/audit helpers', () => {
  expect(redactString('https://example.com/accept-invitation#token=abcdefgh')).not.toContain('abcdefgh');
  expect(redactValue({ invitation_token: 'secret', token_hash: 'secret', acceptance_url: 'secret', smtp_pass: 'secret' }, { dropSecretKeys: true })).toEqual({});
});
