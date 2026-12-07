/**
 * Loads every model and wires the associations in one place.
 * Always require models through this file (require('../models')) so the
 * associations exist before the first query that uses `include`.
 */
const { sequelize } = require('../config/database');

const Role               = require('./Role');
const Workspace          = require('./Workspace');
const User               = require('./User');
const DatabaseConnection = require('./DatabaseConnection');
const SchemaCache        = require('./SchemaCache');
const AuditEvent         = require('./AuditEvent');
const SavedInsight       = require('./SavedInsight');
const Conversation       = require('./Conversation');
const ConversationTurn   = require('./ConversationTurn');
const UserInvitation     = require('./UserInvitation');

// ── Associations ─────────────────────────────────────────────────────────────
User.belongsTo(Role, { foreignKey: { name: 'role_id', field: 'role' }, as: 'Role' });
Role.hasMany(User,   { foreignKey: { name: 'role_id', field: 'role' }, as: 'Users' });

User.belongsTo(Workspace, { foreignKey: 'workspace_id', as: 'Workspace' });
Workspace.hasMany(User,   { foreignKey: 'workspace_id', as: 'Users' });

DatabaseConnection.belongsTo(Workspace, { foreignKey: 'workspace_id', as: 'Workspace' });
Workspace.hasMany(DatabaseConnection,   { foreignKey: 'workspace_id', as: 'Connections' });

DatabaseConnection.belongsTo(User, { foreignKey: 'created_by', as: 'Creator' });

DatabaseConnection.hasOne(SchemaCache, { foreignKey: 'connection_id', as: 'SchemaCache' });
SchemaCache.belongsTo(DatabaseConnection, { foreignKey: 'connection_id', as: 'Connection' });

// audit_events.user_id has no FK (see migration 0005) — join only, no constraint
AuditEvent.belongsTo(User, { foreignKey: 'user_id', as: 'User', constraints: false });

SavedInsight.belongsTo(User, { foreignKey: 'created_by', as: 'Creator' });
SavedInsight.belongsTo(Workspace, { foreignKey: 'workspace_id', as: 'Workspace' });
SavedInsight.belongsTo(DatabaseConnection, { foreignKey: 'connection_id', as: 'Connection' });

Conversation.belongsTo(User, { foreignKey: 'owner_id', as: 'Owner', onDelete: 'CASCADE' });
Conversation.belongsTo(Workspace, { foreignKey: 'workspace_id', as: 'Workspace' });
Conversation.belongsTo(DatabaseConnection, { foreignKey: 'connection_id', as: 'Connection' });
Conversation.hasMany(ConversationTurn, { foreignKey: 'conversation_id', as: 'Turns', onDelete: 'CASCADE' });
ConversationTurn.belongsTo(Conversation, { foreignKey: 'conversation_id', as: 'Conversation' });

UserInvitation.belongsTo(Workspace, { foreignKey: 'workspace_id', as: 'Workspace' });
UserInvitation.belongsTo(Role, { foreignKey: 'role_id', as: 'Role' });
UserInvitation.belongsTo(User, { foreignKey: 'invited_by', as: 'Inviter', onDelete: 'SET NULL' });

const Dashboard = require('./Dashboard');
Dashboard.belongsTo(DatabaseConnection, { foreignKey: 'connection_id', as: 'Connection' });

module.exports = {
  sequelize, Role, Workspace, User, DatabaseConnection, SchemaCache, AuditEvent, SavedInsight,
  Conversation, ConversationTurn, UserInvitation, Dashboard,
};
