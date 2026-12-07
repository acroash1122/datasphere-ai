const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');

const User = sequelize.define('User', {
  id:              { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  name:            { type: DataTypes.STRING(255), allowNull: false },
  email:           { type: DataTypes.STRING(255), allowNull: false, unique: true,
                     validate: { isEmail: true } },
  password_hash:   { type: DataTypes.STRING(255), allowNull: false },
  role_id:         { type: DataTypes.UUID, allowNull: false, field: 'role' },
  workspace_id:    { type: DataTypes.UUID, allowNull: false,
                     references: { model: 'workspaces', key: 'id' } },
  organization_id: { type: DataTypes.UUID, allowNull: true },   // unused, kept for old rows
  status:          { type: DataTypes.ENUM('ACTIVE', 'SUSPENDED'), defaultValue: 'ACTIVE' },
  google_subject:  { type: DataTypes.STRING(255), unique: true },
  password_reset_hash: { type: DataTypes.STRING(64), unique: true },
  password_reset_expires_at: { type: DataTypes.DATE },
  auth_version:    { type: DataTypes.INTEGER, defaultValue: 0, allowNull: false },
  login_attempts:  { type: DataTypes.INTEGER, defaultValue: 0 },
  locked_until:    { type: DataTypes.DATE, allowNull: true },
}, {
  tableName:  'users',
  underscored: true,
  timestamps:  true,
  createdAt:   'created_at',
  updatedAt:   'updated_at',
});

module.exports = User;
