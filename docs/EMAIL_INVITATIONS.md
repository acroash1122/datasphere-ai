# Email invitations and role display names

## Integration

Authorization and existing user assignments still use `ROLE_ADMIN`, `ROLE_EDITOR`,
and `ROLE_VIEWER`. The UI displays Administrator, **Analyst**, and Viewer. This is a
presentation change only; no role rows, user assignments, JWT claims or permission
matrix were migrated. Frontend labels are centralized in `src/lib/roleLabels.js`;
email labels use backend `config/roleLabels.js`.

The Admin's Users page now invites by name, email and role; the recipient sets their
own password. The legacy `POST /api/users` API remains compatible for existing
authorized integrations, but the Users page no longer asks an Admin to set passwords.

Umzug migration `0010-user-invitations` adds only `user_invitations` in the existing
application/system PostgreSQL database. No business-database tables or collections
are created. No MongoDB functionality or separate authentication system was added.

Invitations are not user accounts. An account is created in the existing `users`
table only after acceptance, with bcrypt cost 12, the stored role/workspace and ACTIVE
status. Acceptance consumes the token in the same transaction and returns the existing
JWT/user response so AuthContext can sign in and use its existing role landing page.

## SMTP setup

Install the backend's updated dependencies (`npm.cmd ci`), then configure these values
in `backend/.env` or deployment environment. Examples also appear in `.env.example`.
Never commit credentials or post them in logs/chat.

```dotenv
INVITATION_APP_URL=https://your-datasphere-frontend.example
INVITATION_EXPIRY_HOURS=24
INVITATION_RESEND_COOLDOWN_SECONDS=60
SMTP_HOST=smtp.your-provider.example
SMTP_PORT=587
SMTP_SECURE=false
SMTP_FROM=DataSphere AI <invitations@your-verified-domain.example>
SMTP_USER=muhammadahsanshahid005@gmail.com
SMTP_PASS=
```

Use provider-issued SMTP credentials and an authorized sender. Port 587 requires
STARTTLS. For implicit TLS on port 465, set `SMTP_PORT=465` and `SMTP_SECURE=true`.
Certificate verification is enabled and cannot be disabled by these settings.
Authenticated SMTP requires both user and password; a trusted private relay
may instead be configured without either if its policy permits. No plaintext SMTP,
console-email fallback or Ethereal account is created automatically.

The trusted frontend base URL comes from `INVITATION_APP_URL`, falling back to the
configured `FRONTEND_URL`; never from request Host/Origin headers. Production requires
HTTPS. Development permits HTTP only for localhost/loopback. Do not put credentials,
query strings or fragments in the configured base URL. The frontend must serve its
SPA at `/accept-invitation`. For local development use `http://localhost:5173`.

Expiry defaults to 24 hours and accepts a positive value up to 168 hours. Resend
cooldown defaults to 60 seconds. SMTP connection/greeting timeouts are 10 seconds;
socket timeout is 30 seconds. Admin mutation and public token APIs also have separate
30-request / 15-minute limits, alongside existing API limits.

Check/apply the additive migration from `backend/`:

```powershell
npm.cmd run migrate:status
npm.cmd run migrate
```

Normal backend startup also applies pending migrations. Restart the backend after
setting SMTP configuration. No migration rollback or destructive application-database
operation is needed for installation.

## Lifecycle and email truthfulness

1. An authenticated active Administrator selects an allowlisted internal role.
   The server derives the workspace and inviter from the live authenticated account.
2. A 32-byte cryptographic random token is created. Only its SHA-256 hash is stored;
   the raw token exists transiently for the email. The application/API never returns it.
3. HTML and plain-text emails contain a single-use acceptance link. Personal/workspace
   content is HTML-escaped. Tokens are in `#token=...`, so HTTP access logs and Referrer
   headers do not carry them. The acceptance page clears the fragment, keeps the token
   only in component memory, and sends it in POST bodies. Refresh after clearing the
   fragment requires reopening the email link. Inspection does not consume the token.
4. `SENT` means the SMTP server accepted the recipient. It **does not** establish inbox
   delivery. The UI says "Mail server accepted", never "Delivered". Final delivery,
   bounces, SPF/DKIM/DMARC and provider suppression policies need provider-side evidence.
5. Failure, rejection or an unconfirmed SMTP response sets `email_status=FAILED`, clears
   the token hash and returns 503 with the saved invitation metadata and safe guidance.
   Configure/fix SMTP and resend. No account has been activated. A timeout can still
   result in an email arriving later, but its link is disabled. Do not claim it delivered.
6. Resend rotates the token and expiry. Old links are immediately invalid, including
   when the new send fails. Revoke invalidates the hash. Late SMTP callbacks cannot
   restore a revoked or superseded link. A crashed SENDING operation can be retried
   after two minutes (and the resend cooldown); there is no durable email worker.
7. Acceptance locks and rechecks the invitation, expiry, hash and inviter authority,
   creates one account, records audit events and consumes the invitation atomically.
   The inviter must still be an active Admin in the same workspace. A different Admin
   can resend a pending invitation to become its new grantor. Role/workspace/email/name
   submitted by the recipient are ignored. Existing accounts are never overwritten,
   moved between workspaces, unsuspended or granted additional roles by an invitation.

States exposed by the API/UI are PENDING, ACCEPTED, EXPIRED and REVOKED. EXPIRED is
derived from a pending row's `expires_at`; no scheduler is required to enforce expiry.
An expired invitation can be resent or revoked. Accepted/revoked invitations cannot
be resent. To change the role of a pending invitation, revoke it and create a new one.
Accepted users are managed through existing user APIs.

There is one pending record per normalized email/workspace, including expired records
until resend/revoke. Global existing-account duplicates are rejected, matching the
current single-workspace-per-user model. Separate workspaces may invite the same
unregistered email; only the first accepted invitation can create its account.

## API

Admin APIs require existing authentication and `users:manage`. Foreign/unknown IDs
produce the same 404. All invitation responses use `Cache-Control: no-store`.

| API | Request / response |
|---|---|
| GET `/api/invitations?page=1&limit=30` | `{invitations,total,page,limit}`; metadata only, never token/hash |
| POST `/api/invitations` | `{name,email,role}`; 201 after confirmed SMTP acceptance, 503 with invitation metadata on email failure |
| POST `/api/invitations/:id/resend` | Body ignored; 200/503; rotates token and extends expiry |
| POST `/api/invitations/:id/revoke` | Body ignored; 200; accepted records return 409 |
| POST `/api/auth/invitations/inspect` | `{token}`; safe recipient/workspace/role/expiry metadata, no consumption |
| POST `/api/auth/invitations/accept` | `{token,password}`; 201 `{token:JWT,user,message}` using existing auth shapes |

Invalid/expired/revoked/consumed tokens use a common 400 response; malformed fields
422, duplicates/conflicts 409, cooldown/rate limit 429. Passwords require the existing
minimum eight characters and a 72 UTF-8 byte maximum to avoid bcrypt truncation.
Public token APIs are independent of login; an already-signed-in browser must sign
out before activating another account.

Audit events: INVITATION_CREATED, INVITATION_RESENT, INVITATION_REVOKED,
INVITATION_ACCEPTED, INVITATION_EMAIL_ACCEPTED, INVITATION_EMAIL_FAILED and USER_CREATED
on acceptance. Security-relevant state changes are recorded within the same database
transaction; audit failure rolls them back. Payloads contain IDs/email/internal roles,
never passwords, token hashes, raw tokens, acceptance links or SMTP credentials.

## Verification and manual delivery check

Local verification on 17 October 2026: **435 backend tests and 154 frontend tests
passed**, including existing auth/RBAC regressions; the production build passed
(932 modules). The final frontend run used one worker after parallel cold-import
timeouts. Migration status lists all ten migrations applied, none pending. Normal
backend startup applied 0010 additively. Current SMTP host/from/credentials are unset;
no live email was submitted or delivered. No application user assignments or connected
business schemas were modified by this migration.

Tests use the existing Jest/Supertest and Vitest frameworks. SMTP/Nodemailer delivery
is mocked; no live email is sent during automated tests. Backend coverage includes
authorization, case normalization, duplicates, workspace isolation, expiry, rotation,
reuse, concurrency, role preservation, inviter suspension/demotion, audit rollback,
SMTP failure recovery, template escaping and TLS settings. Frontend tests cover forms,
labels, resend/revoke, failures, token handling and acceptance using AuthContext.
Existing login and RBAC suites remain regression gates.

After configuring SMTP, an Administrator can invite a consenting test recipient from
Users. Check that the provider accepted the message, separately confirm receipt,
inspect both mail formats, activate the account, and confirm role/workspace. Reusing
the email link must fail. Do not claim inbox delivery from the SMTP acceptance result.

Security references: [OWASP token guidance](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html),
[Nodemailer SMTP](https://nodemailer.com/smtp), [message controls](https://nodemailer.com/message).
