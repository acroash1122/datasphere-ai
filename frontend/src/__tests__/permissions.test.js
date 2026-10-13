import { describe, it, expect } from 'vitest';
import { can, PERMISSIONS as P, ROLE_ADMIN, ROLE_EDITOR, ROLE_VIEWER } from '../lib/permissions';

// Mirror of API_CONTRACT §1 — [admin, editor, viewer]
const MATRIX = {
  [P.USERS_MANAGE]:       [true,  false, false],
  [P.CONNECTIONS_MANAGE]: [true,  false, false],
  [P.CONNECTIONS_VIEW]:   [true,  true,  true],
  [P.SCHEMA_REFRESH]:     [true,  true,  false],
  [P.QUERY_ASK]:          [true,  true,  false],
  [P.INSIGHTS_PIN]:       [true,  true,  false],
  [P.INSIGHTS_VIEW]:      [true,  true,  true],
  [P.AUDIT_VIEW]:         [true,  false, false],
};

describe('can(role, permission)', () => {
  for (const [perm, [admin, editor, viewer]] of Object.entries(MATRIX)) {
    it(`${perm}: admin=${admin} editor=${editor} viewer=${viewer}`, () => {
      expect(can(ROLE_ADMIN, perm)).toBe(admin);
      expect(can(ROLE_EDITOR, perm)).toBe(editor);
      expect(can(ROLE_VIEWER, perm)).toBe(viewer);
    });
  }

  it('denies unknown roles and permissions', () => {
    expect(can(undefined, P.INSIGHTS_VIEW)).toBe(false);
    expect(can('ROLE_ROOT', P.USERS_MANAGE)).toBe(false);
    expect(can(ROLE_ADMIN, 'db:drop')).toBe(false);
  });
});
