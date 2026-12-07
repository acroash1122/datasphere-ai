const up = `
ALTER TABLE users
  ADD COLUMN google_subject VARCHAR(255) UNIQUE,
  ADD COLUMN password_reset_hash VARCHAR(64) UNIQUE,
  ADD COLUMN password_reset_expires_at TIMESTAMPTZ,
  ADD COLUMN auth_version INTEGER NOT NULL DEFAULT 0;
`;
const down = `
ALTER TABLE users DROP COLUMN google_subject, DROP COLUMN password_reset_hash,
  DROP COLUMN password_reset_expires_at, DROP COLUMN auth_version;
`;
module.exports = {
  up: ({ context: { sequelize } }) => sequelize.query(up),
  down: ({ context: { sequelize } }) => sequelize.query(down),
};
