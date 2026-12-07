const up = `
CREATE TABLE dashboards (
  id UUID PRIMARY KEY,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  connection_id UUID NOT NULL REFERENCES database_connections(id) ON DELETE RESTRICT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  name VARCHAR(120) NOT NULL CHECK (length(btrim(name)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX dashboards_workspace_name_unique ON dashboards (workspace_id, lower(name));
`;

module.exports = {
  up: ({ context: { sequelize } }) => sequelize.transaction(transaction => sequelize.query(up, { transaction })),
  down: ({ context: { sequelize } }) => sequelize.query('DROP TABLE dashboards'),
};
