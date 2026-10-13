const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');

const SchemaCache = sequelize.define('SchemaCache', {
  id:            { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  connection_id: { type: DataTypes.UUID, allowNull: false, unique: true,
                   references: { model: 'database_connections', key: 'id' } },
  schema_json:   { type: DataTypes.JSONB, allowNull: false },
  schema_hash:   { type: DataTypes.CHAR(64), allowNull: true },   // SHA-256 of the tables part
  last_synced_at:{ type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
}, {
  tableName: 'schema_cache',
  underscored: true,
  timestamps: false,
});

module.exports = SchemaCache;
