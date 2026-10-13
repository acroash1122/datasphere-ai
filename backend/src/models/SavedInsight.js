const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');

// A pinned chart (migration 0006): the trace of an approved query + chart
// settings. Never stores result rows — opening it re-runs the approved SQL.
// created_by is nullable (SET NULL when the pinning user is deleted).
const SavedInsight = sequelize.define('SavedInsight', {
  id:            { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  workspace_id:  { type: DataTypes.UUID, allowNull: false,
                   references: { model: 'workspaces', key: 'id' } },
  created_by:    { type: DataTypes.UUID, allowNull: true,
                   references: { model: 'users', key: 'id' } },
  connection_id: { type: DataTypes.UUID, allowNull: false,
                   references: { model: 'database_connections', key: 'id' } },
  title:         { type: DataTypes.STRING(255), allowNull: false },
  trace_id:      { type: DataTypes.UUID, allowNull: false },
  question:      { type: DataTypes.TEXT, allowNull: true },
  chart_config:  { type: DataTypes.JSONB, allowNull: false },
}, {
  tableName:  'saved_insights',
  underscored: true,
  timestamps:  true,
  createdAt:   'created_at',
  updatedAt:   false,
});

module.exports = SavedInsight;
