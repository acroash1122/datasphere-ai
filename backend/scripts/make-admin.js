/**
 * Promote an existing user to ROLE_ADMIN of their workspace.
 *
 * Needed once on databases migrated from an earlier iteration (0007 maps legacy
 * EMPLOYEE/VIEWER users to ROLE_VIEWER, which can leave a workspace without an Admin).
 *
 *   npm run make-admin -- someone@example.com
 *
 * Writes a ROLE_CHANGED audit event. Prints no secrets.
 */
require('dotenv').config();

const { sequelize } = require('../src/config/database');
const { User, Role } = require('../src/models');
const audit = require('../src/services/audit.service');

async function main() {
  const email = (process.argv[2] || '').trim().toLowerCase();
  if (!email) {
    console.error('Usage: npm run make-admin -- <email>');
    process.exitCode = 1;
    return;
  }

  const user  = await User.findOne({ where: { email }, include: [{ model: Role, as: 'Role' }] });
  if (!user) {
    console.error(`No user with email ${email}.`);
    process.exitCode = 1;
    return;
  }
  const admin = await Role.findOne({ where: { role_name: 'ROLE_ADMIN' } });
  const from  = user.Role ? user.Role.role_name : null;

  if (from === 'ROLE_ADMIN') {
    console.log(`${email} is already ROLE_ADMIN.`);
    return;
  }

  await user.update({ role_id: admin.id });
  await audit.record({
    traceId:     audit.newTraceId(),
    workspaceId: user.workspace_id,
    userId:      user.id,
    eventType:   'ROLE_CHANGED',
    payload:     { target_user_id: user.id, from, to: 'ROLE_ADMIN', via: 'scripts/make-admin.js' },
  });
  console.log(`${email}: ${from} -> ROLE_ADMIN (workspace ${user.workspace_id}).`);
}

main()
  .catch(err => { console.error('make-admin failed:', err.message); process.exitCode = 1; })
  .finally(() => sequelize.close());
