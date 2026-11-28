// Application/system PostgreSQL only. Accounts are created in users on acceptance.
const UP = `
CREATE TABLE user_invitations (
  id UUID PRIMARY KEY,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  invited_by UUID REFERENCES users(id) ON DELETE SET NULL,
  role_id UUID NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  name VARCHAR(200) NOT NULL,
  email VARCHAR(255) NOT NULL,
  token_hash CHAR(64) UNIQUE,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACCEPTED','REVOKED')),
  expires_at TIMESTAMPTZ NOT NULL,
  email_status VARCHAR(20) NOT NULL DEFAULT 'SENDING' CHECK (email_status IN ('SENDING','SENT','FAILED')),
  last_sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  accepted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  accepted_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (email = lower(btrim(email)))
);
CREATE UNIQUE INDEX user_invitations_pending_email_idx ON user_invitations(workspace_id, email) WHERE status = 'PENDING';
CREATE INDEX user_invitations_workspace_created_idx ON user_invitations(workspace_id, created_at DESC, id);
`;
module.exports = {
  up: ({ context: { sequelize } }) => sequelize.transaction(transaction => sequelize.query(UP, { transaction })),
  down: ({ context: { sequelize } }) => sequelize.transaction(transaction => sequelize.query('DROP TABLE user_invitations;', { transaction })),
};
