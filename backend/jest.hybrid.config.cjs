// Read-only unit tests: no global setup, migrations, database resets or services.
module.exports = {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/tests/hybrid-intent.unit.test.js'],
  testTimeout: 10000,
};
