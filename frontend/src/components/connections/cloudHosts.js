// ── Cloud PostgreSQL host detection ──────────────────────────────────────────
// Managed providers require TLS, so the SSL toggle defaults on for them
// (plan 1.4: "defaulting on for cloud hosts (Supabase, Neon, RDS)").

const CLOUD_HOST_PATTERNS = [
  /\.supabase\.(co|com)$/i,            // incl. *.pooler.supabase.com
  /\.neon\.tech$/i,
  /\.amazonaws\.com$/i,                // RDS / Aurora
  /\.postgres\.database\.azure\.com$/i,
  /\.database\.windows\.net$/i,
  /\.aivencloud\.com$/i,
  /\.render\.com$/i,
  /\.railway\.(app|internal)$/i,
  /\.rlwy\.net$/i,
  /\.db\.ondigitalocean\.com$/i,
  /\.cockroachlabs\.cloud$/i,
  /\.timescale\.com$/i,
  /\.elephantsql\.com$/i,
  /\.crunchydata\.com$/i,
  /\.heroku(app)?\.com$/i,
];

export function isCloudHost(host) {
  const h = String(host || '').trim();
  if (!h) return false;
  return CLOUD_HOST_PATTERNS.some(re => re.test(h));
}
