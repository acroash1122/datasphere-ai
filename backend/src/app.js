require('dotenv').config();

const express              = require('express');
const cors                 = require('cors');
const helmet               = require('helmet');
const rateLimit            = require('express-rate-limit');
const { sequelize, seedRoles } = require('./config/database');

// ── Models (must be required before sync so Sequelize knows about them) ──────
const User = require('./models/User');
const Role = require('./models/Role');

// ── Associations ─────────────────────────────────────────────────────────────
User.belongsTo(Role, { foreignKey: { name: 'role_id', field: 'role' }, as: 'Role' });
Role.hasMany(User,   { foreignKey: { name: 'role_id', field: 'role' }, as: 'Users' });

// ── Routes ────────────────────────────────────────────────────────────────────
const authRoutes       = require('./routes/auth.routes');
const userRoutes       = require('./routes/user.routes');
const connectionRoutes = require('./routes/connection.routes');
const queryRoutes      = require('./routes/query.routes');

const app = express();

// ── Security middleware ───────────────────────────────────────────────────────
app.use(helmet());
app.use(cors({
  origin:      process.env.FRONTEND_URL || 'http://localhost:5173',
  credentials: true,
}));

// ── Rate limiting ─────────────────────────────────────────────────────────────
app.use(rateLimit({
  windowMs: 15 * 60 * 1000,
  max:      100,
  message:  { error: 'Too many requests. Please try again later.' },
}));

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
app.use('/api/connections', connectionRoutes);
app.use('/api/query',       queryRoutes);

// ── 404 ───────────────────────────────────────────────────────────────────────
app.use((_req, res) => res.status(404).json({ error: 'Route not found.' }));

// ── Global error handler ──────────────────────────────────────────────────────
app.use((err, _req, res, _next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error.' });
});

// ── Startup ───────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 5000;
const shouldAlterSync = process.env.DB_SYNC_ALTER === 'true';
const shouldForceSync = process.env.DB_SYNC_FORCE === 'true';
const syncOptions = {};

if (shouldAlterSync) syncOptions.alter = true;
if (shouldForceSync) syncOptions.force = true;

sequelize
  .sync(syncOptions)
  .then(async () => {
    await seedRoles();          // ensure ROLE_ADMIN / ROLE_EDITOR / ROLE_VIEWER exist
    console.log('✅ Database synced and roles seeded.');
    app.listen(PORT, () =>
      console.log(`🚀 DataSphere Backend running on http://localhost:${PORT}`)
    );
  })
  .catch(err => {
    console.error('❌ Database sync failed:', err);
    process.exit(1);
  });

module.exports = app;
