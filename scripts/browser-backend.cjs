// Process entry point used only by Playwright; no test endpoints in the app.
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { assertOwned } = require('./test-run.cjs');
async function main() {
  if (process.env.NODE_ENV !== 'test' || !process.env.DATASPHERE_TEST_RESOURCE_FILE) throw new Error('Test resource manifest required');
  const file = process.env.DATASPHERE_TEST_RESOURCE_FILE;
  const state = JSON.parse(fs.readFileSync(file));
  await assertOwned(state, path.dirname(file));
  const mailbox = process.env.DATASPHERE_TEST_MAILBOX;
  if (path.dirname(mailbox) !== process.env.DATASPHERE_EVIDENCE_DIR) throw new Error('Mailbox must be inside current evidence directory');
  fs.writeFileSync(mailbox, '[]');
  const req = createRequire(path.resolve(__dirname, '../backend/package.json'));
  req('nodemailer').createTransport = () => ({
    async sendMail(message) {
      const token = message.text.match(/#token=([A-Za-z0-9_-]{43})/)?.[1];
      if (!token) throw new Error('Invitation token missing from rendered email');
      const messages = JSON.parse(fs.readFileSync(mailbox));
      messages.push({ email: message.to.address, token });
      fs.writeFileSync(mailbox, JSON.stringify(messages));
      return { accepted: [message.to.address], rejected: [] };
    }, close() {},
  });
  process.chdir(path.resolve(__dirname, '../backend'));
  require('../backend/src/server');
}
main().catch(err => { console.error(err.message); process.exitCode = 1; });
