/**
 * Jest globalSetup — runs once per `npm test`.
 *
 * Gives the run a FRESH system schema: drops and recreates the public schema
 * of the test database, then builds it by running every migration (the same
 * path production takes) and seeds the roles.
 */
require('./env');

module.exports = async function globalSetup() {
  const dbName = process.env.SYSTEM_DB_NAME;
  if (!/test/i.test(dbName)) {
    throw new Error(`Refusing to reset '${dbName}': the test database name must contain 'test'.`);
  }

  const { sequelize, seedRoles } = require('../../src/config/database');
  const { runMigrations }        = require('../../src/migrator');
  try {
    await require('./assertDisposable')(sequelize);
    await sequelize.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
    await runMigrations(sequelize, { logger: null });
    await seedRoles();
  } finally {
    await sequelize.close();
  }
};
