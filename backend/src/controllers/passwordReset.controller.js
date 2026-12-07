const { createHash, randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');
const { Op } = require('sequelize');
const { User, sequelize } = require('../models');
const { emailWhere, pickByEmail } = require('../utils/email');
const { configuration } = require('../services/invitationEmail');
const logger = require('../config/logger');

const expiryMs = 30 * 60 * 1000;
const digest = token => createHash('sha256').update(token).digest('hex');
const invalid = 'This reset link is invalid or expired. Request a new one.';

async function sendReset(email) {
  const user = pickByEmail(await User.findAll({ where: emailWhere(email) }), email);
  if (!user || user.status !== 'ACTIVE') return;
  const { appUrl, from, options } = configuration();
  const token = randomBytes(32).toString('base64url');
  const hash = digest(token);
  const [updated] = await User.update({
    password_reset_hash: hash,
    password_reset_expires_at: new Date(Date.now() + expiryMs),
  }, { where: {
    id: user.id,
    status: 'ACTIVE',
    [Op.or]: [
      { password_reset_expires_at: null },
      { password_reset_expires_at: { [Op.lte]: new Date(Date.now() + expiryMs - 60_000) } },
    ],
  } });
  if (!updated) return;

  const url = new URL('reset-password', appUrl.href.replace(/\/$/, '') + '/');
  url.hash = 'token=' + token;
  const transport = nodemailer.createTransport(options);
  try {
    const result = await transport.sendMail({
      from, to: user.email, subject: 'Reset your DataSphere AI password',
      text: `Reset your password using this single-use link (expires in 30 minutes):\n${url.href}\n\nIf you did not request a reset, you can ignore this email.`,
    });
    if (!result.accepted?.length || result.rejected?.length) throw new Error('SMTP rejected reset email');
  } catch (err) {
    await User.update({ password_reset_hash: null, password_reset_expires_at: null },
      { where: { id: user.id, password_reset_hash: hash } });
    throw err;
  } finally {
    transport.close();
  }
}

exports.request = (req, res) => {
  res.status(202).json({ message: 'If that account can receive a reset email, a link will be sent.' });
  sendReset(req.body.email).catch(() => logger.warn('Password reset email could not be sent.'));
};

exports.complete = async (req, res, next) => {
  try {
    const where = {
      password_reset_hash: digest(req.body.token),
      password_reset_expires_at: { [Op.gt]: sequelize.fn('now') },
      status: 'ACTIVE',
    };
    if (!(await User.count({ where }))) return res.status(400).json({ error: invalid });
    const passwordHash = await bcrypt.hash(req.body.password, 12);
    const [changed] = await User.update({
      password_hash: passwordHash,
      password_reset_hash: null,
      password_reset_expires_at: null,
      login_attempts: 0,
      locked_until: null,
      auth_version: sequelize.literal('"auth_version" + 1'),
    }, { where });
    if (!changed) return res.status(400).json({ error: invalid });
    return res.json({ message: 'Password updated. Sign in with your new password.' });
  } catch (err) {
    return next(err);
  }
};
