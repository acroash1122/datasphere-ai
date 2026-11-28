const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');
module.exports = sequelize.define('Conversation', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  workspace_id: { type: DataTypes.UUID, allowNull: false },
  owner_id: { type: DataTypes.UUID, allowNull: false },
  connection_id: { type: DataTypes.UUID, allowNull: false },
  database_type: { type: DataTypes.STRING(20), allowNull: false },
  title: { type: DataTypes.STRING(255), allowNull: false, defaultValue: 'New conversation' },
  next_sequence: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
}, { tableName: 'conversations', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });
