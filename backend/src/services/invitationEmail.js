const nodemailer = require('nodemailer');
const { ROLE_LABELS } = require('../config/roleLabels');

const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const configurationError = () => Object.assign(new Error('Invitation email is not configured. Set SMTP and INVITATION_APP_URL settings, then resend.'), { code: 'EMAIL_CONFIGURATION' });

function configuration() {
  const { SMTP_HOST: host, SMTP_FROM: from, SMTP_USER: user, SMTP_PASS: pass } = process.env;
  const port = Number(process.env.SMTP_PORT || 587);
  const secure = process.env.SMTP_SECURE === 'true';
  if (!host || !from || /[\r\n]/.test(host + from) || !Number.isInteger(port) || port < 1 || port > 65535 || Boolean(user) !== Boolean(pass)) throw configurationError();
  let appUrl;
  try { appUrl = new URL(process.env.INVITATION_APP_URL || process.env.FRONTEND_URL); } catch { throw configurationError(); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(appUrl.hostname);
  if ((appUrl.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && local && appUrl.protocol === 'http:')) || appUrl.username || appUrl.password || appUrl.search || appUrl.hash) throw configurationError();
  return { appUrl, from, options: {
    host, port, secure, requireTLS: !secure,
    ...(user ? { auth: { user, pass } } : {}),
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 30000,
    disableFileAccess: true, disableUrlAccess: true, logger: false, debug: false,
  } };
}

function render({ name, workspaceName, role, expiresAt, acceptanceUrl }) {
  const roleLabel = ROLE_LABELS[role] || role;
  const expires = new Date(expiresAt).toISOString().replace('T', ' ').replace('.000Z', ' UTC');
  const text = `Hello ${name},\n\nYou have been invited to join ${workspaceName} on DataSphere AI as ${roleLabel}.\n\nCreate your password and accept your invitation:\n${acceptanceUrl}\n\nThis single-use link expires on ${expires}. Do not forward it.\n\nIf you were not expecting this invitation, you can ignore this email. No account is activated until you accept.\n\nDataSphere AI`;
  const e = escapeHtml;
  const html = `<div style="background:#f1f5f9;padding:32px;font-family:Arial,sans-serif;color:#0f172a"><div style="max-width:560px;margin:auto;background:white;border-radius:12px;padding:32px"><p style="color:#2563eb;font-weight:bold;font-size:20px">DataSphere AI</p><h1 style="font-size:24px">You're invited</h1><p>Hello ${e(name)},</p><p>Join <strong>${e(workspaceName)}</strong> as an <strong>${e(roleLabel)}</strong> and explore your team's data.</p><p style="margin:28px 0"><a href="${e(acceptanceUrl)}" style="background:#2563eb;color:white;padding:14px 22px;border-radius:8px;text-decoration:none;display:inline-block">Accept invitation</a></p><p>Create your own password to activate your account. This single-use link expires on <strong>${e(expires)}</strong>.</p><p style="font-size:13px;color:#475569">Do not forward this link. If you weren't expecting an invitation, ignore this email; your account will not be activated.</p><hr style="border:0;border-top:1px solid #e2e8f0"><p style="font-size:12px;color:#64748b">Button not working? Copy this link into your browser:<br><a href="${e(acceptanceUrl)}">${e(acceptanceUrl)}</a></p></div></div>`;
  return { text, html, subject: 'Your invitation to DataSphere AI' };
}

async function sendInvitation({ token, ...invitation }) {
  const { appUrl, from, options } = configuration();
  const url = new URL('accept-invitation', `${appUrl.href.replace(/\/$/, '')}/`);
  // Fragment stays out of HTTP access logs and Referrer headers.
  url.hash = `token=${token}`;
  const transport = nodemailer.createTransport(options);
  try {
    const result = await transport.sendMail({
      from, to: { address: invitation.email, name: invitation.name },
      ...render({ ...invitation, acceptanceUrl: url.href }),
      disableFileAccess: true, disableUrlAccess: true,
    });
    const accepted = (result.accepted || []).some(recipient => String(typeof recipient === 'string' ? recipient : recipient.address).toLowerCase() === invitation.email.toLowerCase());
    if (!accepted || (result.rejected || []).length) throw Object.assign(new Error('Mail server did not accept the recipient'), { code: 'EMAIL_REJECTED' });
    return { accepted: true }; // SMTP acceptance is not proof of inbox delivery.
  } finally { transport.close(); }
}
module.exports = { sendInvitation, render, configuration };
