# Account authentication setup

## Password login and Remember me

Regular sign-in keeps the session in the current tab and uses the configured JWT expiry.
Selecting **Remember me for 7 days** keeps the session in browser storage and issues
a seven-day token. The backend still checks current role and account status on every
protected request. This option is intended for a private device.

## Password recovery

Configure the same backend SMTP settings used for invitations. Reset links use
`INVITATION_APP_URL` (or `FRONTEND_URL` if unset). Use an address recipients can open.
On an installation running only on your machine, use `http://localhost:5173` and open
the link on that machine. Production requires HTTPS.

Use **Forgot password?** on the login page. The request response is the same for
known and unknown accounts. A valid email contains a single-use link that expires
after 30 minutes. Completing recovery signs out existing sessions when they next
make an authenticated API request.

## Google sign-in

1. In Google Cloud, create an OAuth client of type **Web application**. Configure the
   consent screen and add your Gmail account as a test user if the app is in testing.
2. Register the exact redirect URI. For local Vite development use
   `http://localhost:5173/auth/google/callback`. Open DataSphere using the same host
   and port as the backend's `FRONTEND_URL`.
3. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in the backend's private `.env`.
   Set `VITE_GOOGLE_SIGN_IN=true` in `frontend/.env.local`. Restart the backend and
   Vite after changing their settings. Supply the Vite flag before building for production.
4. A new user can choose **Continue with Google** to create a personal workspace.
   An existing user signs in normally, then selects **Link Google account** in the
   sidebar using the Google account with the same email. Subsequent Google sign-ins
   use that user's existing workspace and current role. An invited user accepts
   their workspace invitation before linking Google.

The Google client secret belongs only in the backend configuration. Never put it
in a `VITE_` variable. Keep the `/api` proxy on the same public origin as the frontend
so the browser returns the short-lived OAuth cookie.

## Installation and checks

Install backend dependencies with `npm --prefix backend ci`. The normal backend
startup applies migration 0011. Use a system database backup before upgrading a
persistent installation.

Check regular and remembered login, a real password reset in a private test inbox,
a second attempt to use the same link, and Google sign-up plus linking an existing
Analyst. The automated backend checks stub Google and SMTP. The real-provider
checks require your OAuth client and email configuration.
