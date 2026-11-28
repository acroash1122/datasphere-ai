const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');
module.exports = sequelize.define('ConversationTurn', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  conversation_id: { type: DataTypes.UUID, allowNull: false },
  sequence: { type: DataTypes.INTEGER, allowNull: false },
  client_request_id: { type: DataTypes.UUID, allowNull: false },
  trace_id: { type: DataTypes.UUID, allowNull: false },
  question: { type: DataTypes.TEXT, allowNull: false },
  state: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'PENDING' },
  response: { type: DataTypes.JSONB, allowNull: true },
  chart_config: { type: DataTypes.JSONB, allowNull: true },
  http_status: { type: DataTypes.INTEGER, allowNull: true },
}, { tableName: 'conversation_turns', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });
