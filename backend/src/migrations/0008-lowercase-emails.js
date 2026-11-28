/**
 * 0008 — Lower-case stored emails.
 *
 * Logins and sign-ups now match emails case-insensitively
 * (lower(email) = lower(input)) and store them lower-cased, without the old
 * Gmail dot / +tag stripping. Rows created before that (legacy users from
 * 0007, or "Ayesha@Example.com" typed at an earlier sign-up) are lower-cased
 * here so every stored email has one canonical form.
 *
 * A row is skipped when lower-casing it would collide with another row
 * (users.email is UNIQUE): "A@x.com" and "a@x.com" both stay as they are and
 * login prefers the exact match (utils/email.js pickByEmail). The number of
 * skipped rows is logged so an admin can merge them by hand.
 *
 * Idempotent: a second run finds nothing to change.
 *
 * down() is a deliberate no-op: the original casing is not kept anywhere, and
 * lower-cased emails keep working with the case-insensitive lookups, so there
 * is nothing to restore and nothing that needs restoring.
 */
const logger = require('../config/logger');

const UP = `
UPDATE "users" u SET "email" = lower(u."email")
WHERE u."email" <> lower(u."email")
  AND NOT EXISTS (SELECT 1 FROM "users" o
                  WHERE o."id" <> u."id" AND lower(o."email") = lower(u."email"))
`;

const COLLISIONS = `
SELECT count(*)::int AS n FROM "users" u
WHERE u."email" <> lower(u."email")
  AND EXISTS (SELECT 1 FROM "users" o
              WHERE o."id" <> u."id" AND lower(o."email") = lower(u."email"))
`;

async function up({ context: { sequelize } }) {
  return sequelize.transaction(async (transaction) => {
    const [, result] = await sequelize.query(UP, { transaction });
    const [[{ n: skipped }]] = await sequelize.query(COLLISIONS, { transaction });
    const changed = result?.rowCount ?? 0;
    if (changed || skipped) {
      logger.info('0008: lower-cased stored emails', { changed, skipped_collisions: skipped });
    }
    if (skipped) {
      logger.warn(`0008: ${skipped} email(s) left unchanged: lower-casing would collide with another account`);
    }
    return { changed, skipped };
  });
}

async function down() {
  // No-op (see above): the original casing was never stored.
}

module.exports = { up, down, UP, COLLISIONS };
