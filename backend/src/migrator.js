/**
 * Umzug migrator (replaces sequelize.sync()).
 *
 * Migrations live in src/migrations/NNNN-name.js and run in file-name order.
 * Each exports { up, down } and receives { context: { queryInterface, sequelize } }.
 * Applied migrations are recorded in the "SequelizeMeta" table.
 *
 * The file list is read with fs (not a glob) so Windows paths work.
 */
const fs   = require('fs');
const path = require('path');
const { Umzug, SequelizeStorage } = require('umzug');
const appLogger = require('./config/logger');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

function loadMigrations() {
  return fs.readdirSync(MIGRATIONS_DIR)
    .filter(f => /^\d{4}-.+\.js$/.test(f))
    .sort()
    .map(file => {
      const migration = require(path.join(MIGRATIONS_DIR, file));
      return {
        name: file.replace(/\.js$/, ''),
        up:   params => migration.up(params),
        down: params => migration.down(params),
      };
    });
}

function createMigrator(sequelize, { logger } = {}) {
  return new Umzug({
    migrations: loadMigrations(),
    context:    { queryInterface: sequelize.getQueryInterface(), sequelize },
    storage:    new SequelizeStorage({ sequelize }),
    logger:     logger === undefined ? appLogger : logger,
  });
}

// Apply every pending migration; returns the names that ran.
async function runMigrations(sequelize, opts) {
  const applied = await createMigrator(sequelize, opts).up();
  return applied.map(m => m.name);
}

module.exports = { createMigrator, runMigrations };
