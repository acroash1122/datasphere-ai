// Application/system PostgreSQL only. Never run against a business connection.
const UP = `
CREATE TABLE "conversations" (
  id UUID PRIMARY KEY,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connection_id UUID NOT NULL REFERENCES database_connections(id) ON DELETE RESTRICT,
  database_type VARCHAR(20) NOT NULL,
  title VARCHAR(255) NOT NULL DEFAULT 'New conversation',
  next_sequence INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX conversations_owner_updated_idx ON conversations(workspace_id, owner_id, updated_at DESC, id);
CREATE TABLE "conversation_turns" (
  id UUID PRIMARY KEY,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  client_request_id UUID NOT NULL,
  trace_id UUID NOT NULL UNIQUE,
  question TEXT NOT NULL,
  state VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING', 'COMPLETE', 'INTERRUPTED')),
  response JSONB,
  chart_config JSONB,
  http_status INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(conversation_id, sequence),
  UNIQUE(conversation_id, client_request_id)
);
CREATE UNIQUE INDEX conversation_one_pending_idx ON conversation_turns(conversation_id) WHERE state = 'PENDING';
`;
const run = (sequelize, sql) => sequelize.transaction(transaction => sequelize.query(sql, { transaction }));
module.exports = {
  up: ({ context: { sequelize } }) => run(sequelize, UP),
  down: ({ context: { sequelize } }) => run(sequelize, 'DROP TABLE conversation_turns; DROP TABLE conversations;'),
};
