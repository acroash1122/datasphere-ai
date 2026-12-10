const { validateStartupEnv } = require('./config/env');

/**
 * Startup: run pending migrations (Umzug — replaces sequelize.sync()),
 * seed the three roles, then listen.
 */
const app                      = require('./app');
const { sequelize, seedRoles } = require('./config/database');
const { runMigrations }        = require('./migrator');
const { closeAllPools }        = require('./services/poolRegistry');
const logger                   = require('./config/logger');

const PORT = process.env.PORT || 5000;

async function start() {
  validateStartupEnv();
  await sequelize.authenticate();
  const applied = await runMigrations(sequelize);
  await seedRoles();          // ensure ROLE_ADMIN / ROLE_EDITOR / ROLE_VIEWER exist
  logger.info(`Database ready (${applied.length} migration(s) applied) and roles seeded.`);

  const server = app.listen(PORT, () =>
    logger.info(`DataSphere Backend running on http://localhost:${PORT}`)
  );

  // Graceful shutdown: stop accepting requests, close user-DB pools + system DB
  const shutdown = (signal) => {
    logger.info(`${signal} received — shutting down.`);
    server.close(async () => {
      await closeAllPools();
      await sequelize.close().catch(() => {});
      process.exit(0);
    });
  };
  process.on('SIGINT',  () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

start().catch(err => {
  logger.error('Startup failed', { error: err.message });
  // give the file transport a moment to flush
  setTimeout(() => process.exit(1), 200);
});
