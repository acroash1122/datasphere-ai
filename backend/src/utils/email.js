const { sequelize } = require('../config/database');

/**
 * Email handling shared by auth and user management.
 *
 *   NORMALIZE_EMAIL        express-validator normalizeEmail() options that ONLY
 *                          lower-case the address. The defaults also strip Gmail
 *                          dots and "+tags" (and other providers' sub-addresses,
 *                          and rewrite googlemail.com / yandex.* domains),
 *                          so an account was stored under an address the user
 *                          never typed, and legacy rows (migration 0007) with
 *                          dots / +tags could not log in at all.
 *   emailWhere(email, col) case-insensitive match: lower(email) = lower(input)
 *   pickByEmail(rows, e)   among case-insensitive matches prefer the exact one;
 *                          two rows differing only in case (left by migration
 *                          0008 when lower-casing would collide) are ambiguous
 *                          without an exact match → null.
 */
// (Not frozen: validator.js merges its defaults INTO the options object.)
const NORMALIZE_EMAIL = {
  all_lowercase:                    true,
  gmail_lowercase:                  true,
  gmail_remove_dots:                false,
  gmail_remove_subaddress:          false,
  gmail_convert_googlemaildotcom:   false,
  outlookdotcom_lowercase:          true,
  outlookdotcom_remove_subaddress:  false,
  yahoo_lowercase:                  true,
  yahoo_remove_subaddress:          false,
  icloud_lowercase:                 true,
  icloud_remove_subaddress:         false,
  yandex_lowercase:                 true,
  yandex_convert_yandexru:          false,
};

function emailWhere(email, column = 'email') {
  return sequelize.where(sequelize.fn('lower', sequelize.col(column)), String(email).trim().toLowerCase());
}

function pickByEmail(rows, email) {
  const exact = rows.find(u => u.email === email);
  if (exact) return exact;
  return rows.length === 1 ? rows[0] : null;
}

module.exports = { NORMALIZE_EMAIL, emailWhere, pickByEmail };
