const { Sequelize } = require('sequelize');
require('dotenv').config();   // never overrides variables already set (tests set their own)

const sequelize = new Sequelize(
  process.env.SYSTEM_DB_NAME,
  process.env.SYSTEM_DB_USER,
  process.env.SYSTEM_DB_PASS,
  {
    host:    process.env.SYSTEM_DB_HOST,
    port:    parseInt(process.env.SYSTEM_DB_PORT) || 5432,
    dialect: 'postgres',
    // SQL echo only in development, at debug level (never parameters: no secrets)
    logging: process.env.NODE_ENV === 'development' ? (sql) => require('./logger').debug(sql) : false,
    pool:    { max: 10, min: process.env.NODE_ENV === 'test' ? 0 : 2, acquire: 30000, idle: 10000 },
  }
);

// Seed the three system roles if they don't exist yet.
// Called after the migrations have run (server.js, migrate.js, test setup).
async function seedRoles() {
  const Role = require('../models/Role');
  const ROLES = [
    { role_name: 'ROLE_ADMIN',  description: 'Full system access, user management, workspace configuration' },
    { role_name: 'ROLE_EDITOR', description: 'Create & edit dashboards, generate reports, access analytics' },
    { role_name: 'ROLE_VIEWER', description: 'Read-only access to dashboards, reports, and KPIs' },
  ];
  for (const r of ROLES) {
    await Role.findOrCreate({ where: { role_name: r.role_name }, defaults: r });
  }
}

module.exports = { sequelize, seedRoles };
