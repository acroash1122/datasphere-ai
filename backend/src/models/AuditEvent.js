const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');

// Append-only audit trail (migration 0005). The table's triggers reject every
// UPDATE / DELETE / TRUNCATE, so only create() / bulkCreate() / find*() work.
// Write through services/audit.service.js (redaction + never throws), not here.
//
// user_id / connection_id are plain UUIDs without a FK on purpose (see 0005):
// associations to them are declared with constraints: false.
const AuditEvent = sequelize.define('AuditEvent', {
  id:            { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
  trace_id:      { type: DataTypes.UUID, allowNull: false },
  workspace_id:  { type: DataTypes.UUID, allowNull: false },
  user_id:       { type: DataTypes.UUID, allowNull: true },
  connection_id: { type: DataTypes.UUID, allowNull: true },
  event_type:    { type: DataTypes.TEXT, allowNull: false },
  severity:      { type: DataTypes.TEXT, allowNull: false, defaultValue: 'INFO' },
  payload:       { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
  latency_ms:    { type: DataTypes.INTEGER, allowNull: true },
  created_at:    { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
}, {
  tableName:  'audit_events',
  underscored: true,
  timestamps: false,
});

module.exports = AuditEvent;
