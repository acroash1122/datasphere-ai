#!/usr/bin/env node
/**
 * Migration CLI.
 *
 *   npm run migrate              → apply all pending migrations (+ seed roles)
 *   npm run migrate:down         → revert the last migration
 *   node src/migrate.js down all → revert every migration
 *   node src/migrate.js status   → list executed / pending
 */
require('dotenv').config();

const { sequelize, seedRoles } = require('./config/database');
const { createMigrator }       = require('./migrator');
const logger                   = require('./config/logger');

async function main() {
  const [cmd = 'up', arg] = process.argv.slice(2);
  const migrator = createMigrator(sequelize);

  if (cmd === 'up') {
    const applied = await migrator.up();
    await seedRoles();
    logger.info(`✅ ${applied.length} migration(s) applied; roles seeded.`);
  } else if (cmd === 'down') {
    const reverted = await migrator.down(arg === 'all' ? { to: 0 } : undefined);
    logger.info(`↩️  ${reverted.length} migration(s) reverted.`);
  } else if (cmd === 'status') {
    const executed = await migrator.executed();
    const pending  = await migrator.pending();
    logger.info(`Executed: ${executed.map(m => m.name).join(', ') || '(none)'}`);
    logger.info(`Pending:  ${pending.map(m => m.name).join(', ') || '(none)'}`);
  } else {
    throw new Error(`Unknown command '${cmd}'. Use up | down [all] | status.`);
  }
}

main()
  .then(() => sequelize.close())
  .catch(async err => {
    logger.error(`Migration failed: ${err.message}`);
    await sequelize.close().catch(() => {});
    process.exit(1);
  });
