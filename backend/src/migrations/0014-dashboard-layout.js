const up = `
ALTER TABLE dashboard_insights
  ADD COLUMN position INTEGER CHECK (position >= 0),
  ADD COLUMN width INTEGER NOT NULL DEFAULT 1 CHECK (width IN (1, 2));
`;

module.exports = {
  up: ({ context: { sequelize } }) => sequelize.query(up),
  down: ({ context: { sequelize } }) => sequelize.query(
    'ALTER TABLE dashboard_insights DROP COLUMN position, DROP COLUMN width',
  ),
};
