// Isolated mocked tests: deliberately excludes the DB-resetting globalSetup.
module.exports = {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/tests/recommendations.unit.test.js'],
  testTimeout: 10000,
};
