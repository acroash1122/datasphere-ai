import { describe, it, expect } from 'vitest';
import { errorMessage } from '../services/api';

describe('API error messages', () => {
  it.each([
    [500, ''],
    [502, '<html>Bad gateway</html>'],
    [503, undefined],
  ])('explains backend availability for a non-JSON %s response', (status, data) => {
    expect(errorMessage({ response: { status, data } }, 'Registration failed. Please try again.'))
      .toMatch(/server is unavailable.*backend.*database/);
  });

  it('preserves server validation and authentication messages', () => {
    expect(errorMessage({ response: { status: 409, data: { error: 'An account with this email already exists.' } } }))
      .toBe('An account with this email already exists.');
    expect(errorMessage({ response: { status: 401, data: { error: 'Invalid email or password.' } } }))
      .toBe('Invalid email or password.');
  });

  it('preserves JSON server errors for diagnosis', () => {
    expect(errorMessage({ response: { status: 500, data: { error: 'Role configuration missing. Contact support.' } } }))
      .toBe('Role configuration missing. Contact support.');
  });

  it('explains connection failures and timeouts', () => {
    expect(errorMessage({ request: {} })).toMatch(/Cannot reach the server/);
    expect(errorMessage({ code: 'ECONNABORTED' })).toMatch(/timed out/);
  });
});
