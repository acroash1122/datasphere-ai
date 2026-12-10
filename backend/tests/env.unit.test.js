const path = require('path');
jest.mock('dotenv', () => ({ config: jest.fn() }));
const { validateStartupEnv } = require('../src/config/env');

const configured = {
  SYSTEM_DB_HOST: 'localhost', SYSTEM_DB_NAME: 'datasphere',
  SYSTEM_DB_USER: 'postgres', SYSTEM_DB_PASS: 'private-db-password',
  JWT_SECRET: 'private-signing-secret',
};

test('loads backend/.env using an absolute path', () => {
  expect(require('dotenv').config).toHaveBeenCalledWith({
    path: path.resolve(__dirname, '../.env'),
  });
});

test('accepts a configured backend', () => {
  expect(() => validateStartupEnv(configured)).not.toThrow();
});

test('reports missing database credentials before connecting, without exposing secrets', () => {
  const env = { ...configured, SYSTEM_DB_PASS: '' };
  expect(() => validateStartupEnv(env)).toThrow(/SYSTEM_DB_PASS.*backend\/\.env/);
  try { validateStartupEnv(env); } catch (err) {
    expect(err.message).not.toContain(configured.JWT_SECRET);
  }
});

test('rejects a missing signing key before registration can create an account', () => {
  expect(() => validateStartupEnv({ ...configured, JWT_SECRET: '  ' })).toThrow(/JWT_SECRET/);
});
