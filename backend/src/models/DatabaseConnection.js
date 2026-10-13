const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');

const DatabaseConnection = sequelize.define('DatabaseConnection', {
  id:                { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  connection_name:   { type: DataTypes.STRING(255), allowNull: false },
  db_type:           { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'postgresql' },
  host:              { type: DataTypes.STRING(255), allowNull: false },
  port:              { type: DataTypes.INTEGER, allowNull: false, defaultValue: 5432 },
  database_name:     { type: DataTypes.STRING(255), allowNull: false },
  db_username:       { type: DataTypes.STRING(255), allowNull: false },
  encrypted_password:{ type: DataTypes.TEXT, allowNull: false },
  encrypted_uri:     { type: DataTypes.TEXT, allowNull: false },
  status:            { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'CONNECTED' },
  created_by:        { type: DataTypes.UUID, allowNull: false,
                       references: { model: 'users', key: 'id' } },
}, {
  tableName: 'database_connections',
  underscored: true,
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: false,
});

module.exports = DatabaseConnection;
