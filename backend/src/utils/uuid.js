// Any RFC 4122-shaped UUID (versions 1-8). Used to reject malformed ids with a
// 404 before they reach PostgreSQL (which would otherwise raise a 500).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isUuid = (value) => typeof value === 'string' && UUID_RE.test(value);

module.exports = { isUuid };
