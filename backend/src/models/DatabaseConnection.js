const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');

// Only the password is stored (AES-encrypted). Connections are opened with a
// pg config object built by services/connectionConfig.js — never a URI string,
// so passwords containing '@' or ':' work. encrypted_uri is a legacy column
// that is no longer written (nullable since migration 0003).
//
// paranoid: destroy() sets deleted_at (soft delete) and every find excludes
// soft-deleted rows, so audit events that reference a connection keep a valid FK.
const DatabaseConnection = sequelize.define('DatabaseConnection', {
  id:                { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  workspace_id:      { type: DataTypes.UUID, allowNull: false,
                       references: { model: 'workspaces', key: 'id' } },
  connection_name:   { type: DataTypes.STRING(255), allowNull: false },
  db_type:           { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'postgresql' },
  host:              { type: DataTypes.STRING(255), allowNull: false },
  port:              { type: DataTypes.INTEGER, allowNull: false, defaultValue: 5432 },
  database_name:     { type: DataTypes.STRING(255), allowNull: false },
  db_username:       { type: DataTypes.STRING(255), allowNull: false },
  encrypted_password:{ type: DataTypes.TEXT, allowNull: false },
  encrypted_uri:     { type: DataTypes.TEXT, allowNull: true },   // legacy, not written
  ssl:               { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  privilege_warning: { type: DataTypes.TEXT, allowNull: true },
  status:            { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'CONNECTED' },
  created_by:        { type: DataTypes.UUID, allowNull: true,      // SET NULL when the user is deleted
                       references: { model: 'users', key: 'id' } },
}, {
  tableName: 'database_connections',
  underscored: true,
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  paranoid:  true,
  deletedAt: 'deleted_at',
});

module.exports = DatabaseConnection;
