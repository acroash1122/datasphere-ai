require('dotenv').config();

/**
 * Builds and exports the Express app. No listen(), no DB sync, no migrations —
 * server.js does the startup; tests import this file directly with Supertest.
 */
const express              = require('express');
const cors                 = require('cors');
const helmet               = require('helmet');
const { apiLimiter }       = require('./middleware/rateLimits');
const logger               = require('./config/logger');

// ── Models + associations (one place: models/index.js) ───────────────────────
require('./models');

// ── Routes ────────────────────────────────────────────────────────────────────
const authRoutes       = require('./routes/auth.routes');
const userRoutes       = require('./routes/user.routes');
const connectionRoutes = require('./routes/connection.routes');
const askRoutes        = require('./routes/ask.routes');
const insightRoutes    = require('./routes/insight.routes');
const auditRoutes      = require('./routes/audit.routes');

const app = express();

// ── Security middleware ───────────────────────────────────────────────────────
app.use(helmet());
app.use(cors({
  origin:      process.env.FRONTEND_URL || 'http://localhost:5173',
  credentials: true,
}));

// ── Rate limiting (middleware/rateLimits.js; skipped in automated tests) ─────
// General API limit per IP (RATE_LIMIT_MAX, default 1000 / 15 min). The strict
// per-account limiter sits on the login / register routes only.
app.use('/api', apiLimiter);

// ── Body parsing ──────────────────────────────────────────────────────────────
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// ── Health check ──────────────────────────────────────────────────────────────
app.get('/health', (_req, res) =>
  res.json({ status: 'ok', service: 'datasphere-backend', timestamp: new Date().toISOString() })
);

// ── API Routes ────────────────────────────────────────────────────────────────
app.use('/api/auth',        authRoutes);
app.use('/api/users',       userRoutes);
app.use('/api/invitations', require('./routes/invitation.routes'));
app.use('/api/connections', connectionRoutes);
app.use('/api/insights',    insightRoutes);
app.use('/api/dashboards', require('./routes/dashboard.routes'));
app.use('/api/audit',       auditRoutes);
app.use('/api/conversations', require('./routes/conversation.routes'));
app.use('/api',             askRoutes);         // POST /api/ask, POST /api/queries/:traceId/rerun

// ── 404 ───────────────────────────────────────────────────────────────────────
app.use((_req, res) => res.status(404).json({ error: 'Route not found.' }));

// ── Global error handler ──────────────────────────────────────────────────────
app.use((err, _req, res, _next) => {
  // Malformed JSON / oversized body from express.json()
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Malformed JSON in request body.' });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body too large.' });
  }
  logger.error('Unhandled error', { error: err.message, stack: err.stack });
  res.status(500).json({ error: 'Internal server error.' });
});

module.exports = app;
