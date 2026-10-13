const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');

const Role = sequelize.define('Role', {
  id:          { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  role_name:   {
    type:   DataTypes.ENUM('ROLE_ADMIN', 'ROLE_EDITOR', 'ROLE_VIEWER'),
    unique: true,
    allowNull: false,
  },
  description: { type: DataTypes.STRING(255), allowNull: true },
}, {
  tableName:  'roles',
  timestamps: false,
});

module.exports = Role;
