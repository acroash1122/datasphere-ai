const { createHash, randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const { Op, UniqueConstraintError } = require('sequelize');
const { sequelize, User, Role, Workspace, UserInvitation } = require('../models');
const { emailWhere } = require('../utils/email');
const { issueToken, safeUser } = require('./auth.controller');
const audit = require('../services/audit.service');

const cookieName = 'ds_google_flow';
const audience = 'datasphere-google-flow';
const random = () => randomBytes(32).toString('base64url');
const settings = () => {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret, FRONTEND_URL } = process.env;
  if (!clientId || !clientSecret || !FRONTEND_URL) return null;
  let url;
  try { url = new URL(FRONTEND_URL); } catch { return null; }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && local && process.env.NODE_ENV !== 'production'))) return null;
  return { clientId, clientSecret, redirectUri: new URL('/auth/google/callback', url.origin).href, secure: url.protocol === 'https:' };
};
const options = secure => ({ httpOnly: true, secure, sameSite: 'lax', path: '/api/auth/google' });

exports.start = (req, res) => {
  const config = settings();
  if (!config) return res.status(503).json({ error: 'Google sign-in is not configured.' });
  const state = (req.user ? 'link.' : 'login.') + random();
  const verifier = random();
  const nonce = random();
  const cookie = jwt.sign({
    state, verifier, nonce, userId: req.user?.id, remember: req.body.remember === true,
  }, process.env.JWT_SECRET, { audience, expiresIn: '10m' });
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: config.redirectUri, response_type: 'code',
    scope: 'openid email profile', state, nonce, prompt: 'select_account',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  res.cookie(cookieName, cookie, { ...options(config.secure), maxAge: 600_000 });
  return res.json({ url: url.href });
};

async function verifyGoogle(config, code, flow) {
  const client = new OAuth2Client(config.clientId, config.clientSecret, config.redirectUri);
  const { tokens } = await client.getToken({ code, codeVerifier: flow.verifier });
  const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: config.clientId });
  const profile = ticket.getPayload();
  if (!profile?.sub || !profile.email || profile.email_verified !== true || profile.nonce !== flow.nonce) {
    throw new Error('Invalid Google identity.');
  }
  return profile;
}

exports.finish = async (req, res, next) => {
  const config = settings();
  if (!config) return res.status(503).json({ error: 'Google sign-in is not configured.' });
  const cookie = (req.headers.cookie || '').split(/;\s*/).find(value => value.startsWith(cookieName + '='));
  let flow;
  try {
    flow = jwt.verify(cookie?.slice(cookieName.length + 1), process.env.JWT_SECRET, { audience, algorithms: ['HS256'] });
  } catch {
    return res.status(400).json({ error: 'Google sign-in expired. Please start again.' });
  }
  if (flow.state !== req.body.state || flow.userId !== req.user?.id) {
    return res.status(400).json({ error: 'Google sign-in could not be matched to this browser.' });
  }
  res.clearCookie(cookieName, options(config.secure));
  let profile;
  try {
    profile = await verifyGoogle(config, req.body.code, flow);
  } catch {
    return res.status(401).json({ error: 'Google could not verify your sign-in. Please try again.' });
  }
  const email = profile.email.trim().toLowerCase();
  try {
    if (req.user) {
      if (req.user.email.toLowerCase() !== email) {
        return res.status(409).json({ error: 'Use the Google account that matches your DataSphere email.' });
      }
      const [linked] = await User.update({ google_subject: profile.sub }, { where: {
        id: req.user.id, email: req.user.email, status: 'ACTIVE', google_subject: null,
      } });
      if (!linked) return res.status(409).json({ error: 'Use the Google account that matches your DataSphere email. This account may already be linked.' });
      return res.json({ linked: true });
    }

    let user = await User.findOne({ where: { google_subject: profile.sub } });
    if (!user) {
      const existing = await User.findOne({ where: emailWhere(email) });
      if (existing) return res.status(409).json({ error: 'Sign in with your password first, then use Link Google account.' });
      const invitation = await UserInvitation.findOne({ where: { email, status: 'PENDING', expires_at: { [Op.gt]: new Date() } } });
      if (invitation) return res.status(409).json({ error: 'Accept your workspace invitation first, then link Google from your account.' });
      const role = await Role.findOne({ where: { role_name: 'ROLE_ADMIN' } });
      if (!role) throw new Error('Missing workspace administrator role.');
      const name = String(profile.name || email).trim().slice(0, 200) || 'Google user';
      const passwordHash = await bcrypt.hash(random(), 12);
      user = await sequelize.transaction(async transaction => {
        const workspace = await Workspace.create({ name: `${name}'s Workspace` }, { transaction });
        return User.create({
          email, name, password_hash: passwordHash, google_subject: profile.sub,
          workspace_id: workspace.id, role_id: role.id,
        }, { transaction });
      });
      await audit.record({ workspaceId: user.workspace_id, userId: user.id, eventType: 'WORKSPACE_CREATED', payload: { via: 'google' } });
    }
    if (user.status !== 'ACTIVE') return res.status(403).json({ error: 'Your account is unavailable. Contact your Administrator.' });
    const [role, workspace] = await Promise.all([Role.findByPk(user.role_id), Workspace.findByPk(user.workspace_id)]);
    if (!role || !workspace) return res.status(403).json({ error: 'Your workspace access is unavailable.' });
    await audit.record({ workspaceId: user.workspace_id, userId: user.id, eventType: 'LOGIN_SUCCESS', payload: { via: 'google' } });
    return res.json({ token: issueToken(user, role.role_name, flow.remember), user: safeUser(user, role.role_name, workspace.name), remember: flow.remember });
  } catch (err) {
    if (err instanceof UniqueConstraintError) return res.status(409).json({ error: 'This Google account or email is already in use. Sign in again or use your password.' });
    return next(err);
  }
};
