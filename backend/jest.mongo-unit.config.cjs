// Pure parser/compiler tests; no database reset or services.
module.exports = {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/tests/mongo-rules.unit.test.js', '<rootDir>/tests/mongo-transport.unit.test.js', '<rootDir>/tests/mongo-grammar.unit.test.js'],
};
