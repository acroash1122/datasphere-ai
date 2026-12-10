const path = require('path');

// Resolve from the backend directory even when launched from the repository root.
// Values provided by the process (including test settings) always take precedence.
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

function validateStartupEnv(env = process.env) {
  const required = ['SYSTEM_DB_HOST', 'SYSTEM_DB_NAME', 'SYSTEM_DB_USER', 'SYSTEM_DB_PASS', 'JWT_SECRET'];
  const missing = required.filter(key => typeof env[key] !== 'string' || !env[key].trim());
  if (missing.length) {
    throw new Error(`Backend configuration incomplete: set ${missing.join(', ')} in backend/.env or the process environment before starting the server.`);
  }
}

module.exports = { validateStartupEnv };
