import { loadEnv } from 'vite';

const EXPECTED = 'https://qmevguegmyywualdrzxa.supabase.co';
const env = loadEnv('saas', process.cwd(), 'VITE_');
const problems = [];
try {
  const url = new URL(env.VITE_SUPABASE_URL || '');
  if (url.origin !== EXPECTED || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    problems.push('The customer build must use the original Supabase project.');
  }
} catch { problems.push('The original Supabase URL is missing or invalid.'); }
if (env.VITE_SAAS !== '1') problems.push('VITE_SAAS must be 1 for customer releases.');
if (env.VITE_SUPABASE_OWNER_EMAIL || env.VITE_SUPABASE_OWNER_PASSWORD) {
  problems.push('Owner credentials must not be present in a customer build.');
}
const key = env.VITE_SUPABASE_ANON_KEY || '';
let publicKey = /^sb_publishable_[A-Za-z0-9_-]+$/.test(key);
if (!publicKey && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key)) {
  try {
    const body = JSON.parse(Buffer.from(key.split('.')[1], 'base64url'));
    publicKey = body.role === 'anon' && body.ref === new URL(EXPECTED).hostname.split('.')[0];
  } catch { /* fail closed without logging URL or key */ }
}
if (!publicKey) problems.push('Only an anon/publishable key for the customer app is allowed.');
if (problems.length) {
  for (const message of problems) console.error(message);
  process.exitCode = 1;
} else {
  console.log('Customer release settings match the original project and edition.');
}
