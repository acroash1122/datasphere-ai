const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');

// One workspace per self-registered account. Users and connections are scoped
// to a workspace (not to whoever created them) — see API_CONTRACT.md §2.
const Workspace = sequelize.define('Workspace', {
  id:   { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  name: { type: DataTypes.STRING(255), allowNull: false },
}, {
  tableName:  'workspaces',
  underscored: true,
  timestamps:  true,
  createdAt:   'created_at',
  updatedAt:   false,
});

module.exports = Workspace;
