// Five additional real-browser UI workflows; AI HTTP and mail transport controlled.
const { test, expect, fs, path, api, password, headers, sql, login, useSession,
  createConnection, ask, screenshot, noOverflow } = require('./support/defence-fixtures.cjs');
test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: process.env.PWDEBUG ? 0 : 60000 });

test('UI-01: login validation, password visibility and logout route protection', async ({ page, workspace }, info) => {
  await page.goto('/users'); await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Email', { exact: true }).fill('admin@defence.test');
  const input = page.getByLabel('Password', { exact: true });
  await input.fill('WrongPassword123!');
  await page.getByRole('button', { name: 'Show password', exact: true }).click();
  await expect(input).toHaveAttribute('type', 'text');
  await expect(input).toHaveValue('WrongPassword123!');
  await page.getByRole('button', { name: 'Hide password', exact: true }).click();
  await expect(input).toHaveAttribute('type', 'password');
  const failed = page.waitForResponse(r => r.url().endsWith('/api/auth/login') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  expect((await failed).status()).toBe(401); await expect(page.getByRole('alert')).toBeVisible();
  await input.fill(password); await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page).toHaveURL(/\/connections$/);
  await expect(page.getByRole('heading', { name: 'Database Connections', exact: true })).toBeVisible();
  await screenshot(page, info, 'UI-01-login');
  await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate(() => localStorage.getItem('ds_token'))).toBeNull();
  await page.goto('/users'); await expect(page).toHaveURL(/\/login$/);
});

test('UI-02: schema search, keys, refresh and mobile keyboard navigation', async ({ page, request, workspace }, info) => {
  const connection = await createConnection(request, workspace.admin);
  await useSession(page, workspace.admin, `/schema/${connection.id}`);
  await expect(page.getByTestId('schema-table')).toHaveCount(4);
  const search = page.getByRole('searchbox', { name: 'Filter tables or columns', exact: true });
  await search.fill('order_date'); await expect(page.getByTestId('schema-table')).toHaveCount(1);
  await page.getByTestId('schema-table').getByRole('button').click();
  await expect(page.getByRole('cell', { name: 'order_date', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: /customers\.id/ })).toBeVisible();
  await search.fill('no_such_table_or_column');
  await expect(page.getByText('No tables match the filter.')).toBeVisible();
  await search.clear(); await page.getByRole('button', { name: 'Expand all', exact: true }).click();
  await expect(page.getByRole('table')).toHaveCount(4);
  await page.getByRole('button', { name: 'Collapse all', exact: true }).click();
  await expect(page.getByRole('table')).toHaveCount(0);
  const refreshed = page.waitForResponse(r => r.url().endsWith(`/connections/${connection.id}/refresh`));
  await page.getByRole('button', { name: /Refresh schema/i }).click();
  const response = await refreshed; expect(response.status()).toBe(200); expect((await response.json()).changed).toBe(false);
  for (const width of [360, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 }); await noOverflow(page);
    if (width < 1024) {
      const trigger = page.getByRole('button', { name: 'Open navigation', exact: true });
      await trigger.focus(); await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: 'Navigation', exact: true });
      await expect(dialog).toBeVisible(); expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
      await page.keyboard.press('Escape'); await expect(trigger).toBeFocused();
    }
    await screenshot(page, info, `UI-02-schema-${width}`);
  }
});

test('UI-03: Administrator invites a user through the UI, then changes role and suspension', async ({ page, request, workspace }, info) => {
  const email = 'invited@defence.test';
  await useSession(page, workspace.admin, '/users');
  await page.getByRole('button', { name: /Invite User/ }).click();
  const form = page.getByRole('form', { name: 'Invite user', exact: true });
  await form.getByRole('button', { name: 'Send invitation', exact: true }).click();
  await expect(form.getByLabel('Invitee name', { exact: true })).toBeFocused();
  await form.getByLabel('Invitee name', { exact: true }).fill('Defence Invitee');
  await form.getByLabel('Invitee email', { exact: true }).fill(email);
  await form.getByRole('combobox', { name: 'Invitation role', exact: true }).selectOption('ROLE_EDITOR');
  const sent = page.waitForResponse(r => r.url().endsWith('/api/invitations') && r.request().method() === 'POST');
  await form.getByRole('button', { name: 'Send invitation', exact: true }).click();
  expect((await sent).status()).toBe(201);
  await expect(page.getByRole('row').filter({ hasText: email })).toContainText('PENDING');
  await screenshot(page, info, 'UI-03-invitation-created');
  const messages = JSON.parse(fs.readFileSync(path.join(process.env.DATASPHERE_EVIDENCE_DIR, 'mailbox.json')));
  const token = messages.find(m => m.email === email)?.token; expect(token).toBeTruthy();
  await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
  await page.goto(`/accept-invitation#token=${token}`);
  await page.getByLabel('Create password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password', { exact: true }).fill('DifferentPassword123!');
  await page.getByRole('button', { name: /accept invitation & activate account/i }).click();
  await expect(page.getByRole('alert')).toHaveText('Passwords must match.');
  await page.getByLabel('Confirm password', { exact: true }).fill(password);
  await page.getByRole('button', { name: /accept invitation & activate account/i }).click();
  await expect(page).toHaveURL(/\/chat$/); await expect(page.getByTestId('role-badge')).toHaveText('Analyst');
  const invitee = await login(request, email);
  expect(invitee.user.role).toBe('ROLE_EDITOR'); expect(invitee.user.workspace_id).toBe(workspace.admin.user.workspace_id);
  await useSession(page, workspace.admin, '/users');
  const row = page.getByRole('region', { name: 'Workspace members', exact: true }).getByRole('row').filter({ hasText: email });
  await expect(row).toBeVisible();
  const roleChanged = page.waitForResponse(r => /\/api\/users\/[^/]+\/role$/.test(r.url()) && r.request().method() === 'PATCH');
  await row.getByRole('combobox', { name: 'Role for Defence Invitee', exact: true }).selectOption('ROLE_VIEWER');
  expect((await roleChanged).status()).toBe(200);
  expect((await request.post(`${api}/ask`, { headers: headers(invitee), data: { question: 'Count customers' } })).status()).toBe(403);
  await row.getByRole('button', { name: 'Suspend', exact: true }).click(); await expect(row).toContainText('SUSPENDED');
  expect((await request.get(`${api}/connections`, { headers: headers(invitee) })).status()).toBe(403);
  await row.getByRole('button', { name: 'Activate', exact: true }).click(); await expect(row).toContainText('ACTIVE');
  expect((await request.get(`${api}/connections`, { headers: headers(invitee) })).status()).toBe(200);
  await screenshot(page, info, 'UI-03-user-active');
});

test('UI-04: edit connection without replacing its password, cancel deletion, then confirm', async ({ page, request, workspace }, info) => {
  const connection = await createConnection(request, workspace.admin);
  await useSession(page, workspace.admin, '/connections');
  const card = page.getByTestId('connection-card'); await expect(card).toHaveCount(1);
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  const edit = page.getByRole('dialog', { name: /^Edit / });
  await expect(edit.getByLabel('Password', { exact: true })).toHaveValue('');
  await edit.getByLabel('Connection Name', { exact: true }).fill('Renamed defence source');
  const saved = page.waitForResponse(r => r.url().endsWith(`/api/connections/${connection.id}`) && r.request().method() === 'PUT');
  await edit.getByRole('button', { name: 'Test & Save', exact: true }).click();
  const response = await saved; expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).not.toHaveProperty('db_password');
  await expect(edit).toHaveCount(0); await expect(card).toContainText('Renamed defence source');
  expect((await request.get(`${api}/connections/${connection.id}/schema`, { headers: headers(workspace.admin) })).status()).toBe(200);
  const trigger = card.getByRole('button', { name: 'Delete', exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Delete connection?', exact: true });
  await expect(dialog).toContainText('Renamed defence source');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(trigger).toBeFocused(); await expect(card).toHaveCount(1);
  await trigger.click(); await screenshot(page, info, 'UI-04-delete-confirmation');
  const deleted = page.waitForResponse(r => r.url().endsWith(`/api/connections/${connection.id}`) && r.request().method() === 'DELETE');
  await dialog.getByRole('button', { name: 'Delete connection', exact: true }).click(); expect((await deleted).ok()).toBe(true);
  await expect(card).toHaveCount(0); await expect(page.getByRole('heading', { name: 'No connections yet', exact: true })).toBeVisible();
  expect((await request.get(`${api}/connections/${connection.id}/schema`, { headers: headers(workspace.admin) })).status()).toBe(404);
  expect(await sql('SELECT deleted_at IS NOT NULL AS deleted FROM database_connections WHERE id=$1', [connection.id])).toEqual([{ deleted: true }]);
});

test('UI-05: pin and search an insight, confirm deletion, then inspect and export its audit trace', async ({ page, request, workspace }, info) => {
  await createConnection(request, workspace.admin); await useSession(page, workspace.admin, '/chat');
  const answer = await ask(page);
  await page.getByRole('button', { name: 'Pin to insights', exact: true }).click();
  const pin = page.getByRole('dialog', { name: 'Pin to Saved Insights', exact: true });
  await pin.getByLabel('Title', { exact: true }).fill('Defence customer count');
  await pin.getByRole('button', { name: 'Save insight', exact: true }).click(); await expect(pin).toHaveCount(0);
  await page.goto('/insights'); const card = page.getByTestId('insight-card'); await expect(card).toHaveCount(1);
  const search = page.getByRole('searchbox', { name: 'Search insights', exact: true });
  await search.fill('no_such_insight'); await expect(card).toHaveCount(0); await expect(page.getByText(/No insights match/)).toBeVisible();
  await search.fill('Defence customer'); await expect(card).toHaveCount(1);
  await card.getByRole('button', { name: 'Delete', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete insight?', exact: true });
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click(); await expect(card).toHaveCount(1);
  await card.getByRole('button', { name: 'Delete', exact: true }).click();
  await dialog.getByRole('button', { name: 'Delete insight', exact: true }).click(); await expect(card).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'No saved insights yet', exact: true })).toBeVisible();
  await page.goto('/audit'); await page.getByLabel('Event type', { exact: true }).selectOption('INSIGHT_DELETED');
  await page.getByLabel('Trace ID', { exact: true }).fill(answer.trace_id);
  const filtered = page.waitForResponse(r => {
    const url = new URL(r.url()); return url.pathname === '/api/audit' && url.searchParams.get('event_type') === 'INSIGHT_DELETED';
  });
  await page.getByRole('button', { name: 'Apply filters', exact: true }).click(); expect((await filtered).status()).toBe(200);
  const row = page.getByTestId('audit-row'); await expect(row).toHaveCount(1); await expect(row).toContainText('INSIGHT_DELETED');
  await row.getByRole('button').click();
  const trace = page.getByRole('dialog', { name: 'Trace journey', exact: true });
  await expect(trace.getByTestId('trace-journey')).toContainText('INSIGHT_SAVED');
  await expect(trace.getByTestId('trace-journey')).toContainText('INSIGHT_DELETED');
  await expect(trace.getByTestId('trace-journey')).toContainText('EXECUTED');
  await screenshot(page, info, 'UI-05-audit-trace'); await page.keyboard.press('Escape');
  const download = page.waitForEvent('download'); await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
  const csv = fs.readFileSync(await (await download).path(), 'utf8');
  expect(csv).toContain('INSIGHT_DELETED'); expect(csv).not.toContain('INSIGHT_SAVED');
});
