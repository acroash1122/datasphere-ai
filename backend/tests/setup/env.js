/**
 * Jest setupFiles + globalSetup: test environment.
 *
 * Runs BEFORE any app module is loaded, so these values win over backend/.env
 * (dotenv never overrides variables that are already set). The system DB is
 * the throwaway datasphere_test database on the test cluster (port 5433).
 */
const env = process.env;

env.NODE_ENV = 'test';

env.SYSTEM_DB_HOST = env.TEST_DB_HOST || 'localhost';
env.SYSTEM_DB_PORT = env.TEST_DB_PORT || '5433';
env.SYSTEM_DB_NAME = env.TEST_DB_NAME || 'datasphere_test';
env.SYSTEM_DB_USER = env.TEST_DB_USER || 'postgres';
env.SYSTEM_DB_PASS = env.TEST_DB_PASS || 'postgres';

env.JWT_SECRET     = 'test-jwt-secret-not-for-production';
env.JWT_EXPIRY     = '60m';
env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

// The AI service is always mocked in tests; this URL is never reachable
env.AI_SERVICE_URL    = 'http://127.0.0.1:9';
env.AI_SERVICE_SECRET = 'test-service-key';
env.AI_TIMEOUT_MS     = '180000';

// Connection policy + rate limits: defaults, whatever backend/.env says
// (individual tests switch them on and restore them)
env.ALLOWED_DB_HOSTS            = '';
env.BLOCK_SUPERUSER_CONNECTIONS = 'false';
env.RATE_LIMIT_IN_TESTS         = 'off';
env.RATE_LIMIT_MAX              = '1000';
env.AUTH_RATE_LIMIT_MAX         = '20';

// Demo database (same cluster) used by the connection tests
env.TEST_DEMO_DB_NAME = env.TEST_DEMO_DB_NAME || 'datasphere_demo';
env.TEST_DEMO_RO_USER = env.TEST_DEMO_RO_USER || 'datasphere_ro';
env.TEST_DEMO_RO_PASS = env.TEST_DEMO_RO_PASS || 'datasphere_ro_demo';
