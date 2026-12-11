import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
if (process.env.PING_QA_LIVE !== '1') throw new Error('Set PING_QA_LIVE=1 for a disposable public preview.');
const output = execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['--yes', 'supabase', 'projects', 'api-keys', '--remote=iemhqbzlticeypaeecjd', '--reveal', '--output', 'json'], { encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
const keys = JSON.parse(output);
const anon = keys.find(k => k.name === 'anon').api_key;
const service = keys.find(k => k.name === 'service_role').api_key;
const base = 'https://iemhqbzlticeypaeecjd.supabase.co';
const file = join(tmpdir(), 'ping-public-qa.json');
async function api(path, method = 'GET', body) {
  const response = await fetch(`${base}${path}`, { method, headers: { apikey: anon, Authorization: `Bearer ${service}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  assert.ok(response.ok, `${method} ${path}: HTTP ${response.status}`);
  return response.json().catch(() => null);
}
if (process.argv[2] === 'cleanup') {
  assert.ok(existsSync(file));
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  const user = await api(`/auth/v1/admin/users/${saved.id}`);
  assert.equal(user.email, saved.email);
  assert.equal(user.user_metadata?.name, 'Ping QA Public Preview');
  await api(`/auth/v1/admin/users/${saved.id}`, 'DELETE');
  unlinkSync(file);
  console.log('Disposable public preview removed.');
} else {
  assert.equal(existsSync(file), false, 'Clean up the previous fixture first.');
  const handle = `qapreview${Date.now()}`;
  const email = `${handle}@example.com`;
  const user = await api('/auth/v1/admin/users', 'POST', { email, password: randomBytes(24).toString('base64url'), email_confirm: true, user_metadata: { name: 'Ping QA Public Preview', role: 'INFLUENCER', talent_type: 'DJ', tags: ['Events'], location: 'Kharar, Punjab' } });
  writeFileSync(file, JSON.stringify({ id: user.id, email, handle }));
  const day = new Date(Date.now() + 86400000 * 20).toISOString().slice(0, 10);
  await api(`/rest/v1/profiles?id=eq.${user.id}`, 'PATCH', { public_kit: true, handle, company: 'QA demo studio', bio: 'Automated QA preview only. This is a disposable test profile, not a real talent listing or booking offer.', settings: { emailNotifications: false, rateCard: { reel: 'PRIVATE_QA_RATE' } }, talent_details: { genres: 'House · QA demo', gigs: '1 QA demo', bookFor: 'QA demo event', languages: 'Hindi, English', travel: 'Chandigarh' }, portfolio: [{ label: 'QA test link', url: 'https://example.com/qa' }], blocked_dates: [{ from: day, to: day }] });
  console.log(`http://localhost:3001/@${handle}`);
}
