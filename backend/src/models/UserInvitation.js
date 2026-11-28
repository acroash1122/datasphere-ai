const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');
module.exports = sequelize.define('UserInvitation', {
  id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
  workspace_id: { type: DataTypes.UUID, allowNull: false },
  invited_by: { type: DataTypes.UUID, allowNull: true },
  role_id: { type: DataTypes.UUID, allowNull: false },
  name: { type: DataTypes.STRING(200), allowNull: false },
  email: { type: DataTypes.STRING(255), allowNull: false },
  token_hash: { type: DataTypes.CHAR(64), allowNull: true },
  status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'PENDING' },
  expires_at: { type: DataTypes.DATE, allowNull: false },
  email_status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'SENDING' },
  last_sent_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  accepted_at: { type: DataTypes.DATE, allowNull: true },
  revoked_at: { type: DataTypes.DATE, allowNull: true },
  accepted_user_id: { type: DataTypes.UUID, allowNull: true },
}, { tableName: 'user_invitations', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });
