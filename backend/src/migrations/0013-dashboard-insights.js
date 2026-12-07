const up = `
CREATE TABLE dashboard_insights (
  dashboard_id UUID NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  insight_id UUID NOT NULL REFERENCES saved_insights(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (dashboard_id, insight_id)
);
CREATE INDEX dashboard_insights_insight_id_idx ON dashboard_insights (insight_id);
`;

module.exports = {
  up: ({ context: { sequelize } }) => sequelize.transaction(transaction => sequelize.query(up, { transaction })),
  down: ({ context: { sequelize } }) => sequelize.query('DROP TABLE dashboard_insights'),
};
