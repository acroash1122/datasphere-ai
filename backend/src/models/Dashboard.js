const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');

module.exports = sequelize.define('Dashboard', {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  workspace_id: { type: DataTypes.UUID, allowNull: false },
  connection_id: { type: DataTypes.UUID, allowNull: false },
  created_by: { type: DataTypes.UUID },
  name: { type: DataTypes.STRING(120), allowNull: false },
}, {
  tableName: 'dashboards',
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
});
