const rateLimit = require('express-rate-limit');

/**
 * Request rate limits (express-rate-limit, in-memory store, per process).
 *
 *   apiLimiter   every /api request, per IP — RATE_LIMIT_MAX per 15 min
 *                (default 1000: a demo clicking through the UI must never be
 *                locked out; the old 100 / 15 min did exactly that)
 *   authLimiter  POST /api/auth/login and /register, per IP + lower(email) —
 *                AUTH_RATE_LIMIT_MAX per 15 min (default 20). Slows password
 *                guessing on one account from one machine; the per-account
 *                lockout (auth.controller.js) still applies on top.
 *
 * Both are skipped when NODE_ENV=test unless RATE_LIMIT_IN_TESTS=on, so the
 * suites can hammer the API but a test can still switch them on. Limits are
 * read per request, so a test can change them without reloading the app.
 */
const WINDOW_MS = 15 * 60 * 1000;

const positiveInt = (name, fallback) => {
  const n = parseInt(process.env[name], 10);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

const skipInTests = () => process.env.NODE_ENV === 'test' && process.env.RATE_LIMIT_IN_TESTS !== 'on';

const apiLimiter = rateLimit({
  windowMs:        WINDOW_MS,
  limit:           () => positiveInt('RATE_LIMIT_MAX', 1000),
  standardHeaders: 'draft-7',
  legacyHeaders:   false,
  skip:            skipInTests,
  message:         { error: 'Too many requests. Please try again later.' },
});

const authLimiter = rateLimit({
  windowMs:        WINDOW_MS,
  limit:           () => positiveInt('AUTH_RATE_LIMIT_MAX', 20),
  standardHeaders: 'draft-7',
  legacyHeaders:   false,
  skip:            skipInTests,
  // One bucket per client IP and target account (body is parsed by then)
  keyGenerator:    (req) => `${req.ip}|${String(req.body?.email ?? '').trim().toLowerCase()}`,
  message:         { error: 'Too many sign-in attempts. Please wait 15 minutes and try again.' },
});

const invitationPublicLimiter = rateLimit({
  windowMs: WINDOW_MS, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
  skip: skipInTests, message: { error: 'Too many invitation attempts. Please wait 15 minutes.' },
});
const invitationAdminLimiter = rateLimit({
  windowMs: WINDOW_MS, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
  skip: skipInTests, keyGenerator: req => req.user.id,
  message: { error: 'Too many invitation changes. Please wait 15 minutes.' },
});
module.exports = { WINDOW_MS, apiLimiter, authLimiter, invitationPublicLimiter, invitationAdminLimiter };
