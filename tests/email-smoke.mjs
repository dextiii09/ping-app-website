// Explicit operational smoke check. Installs a missing notification webhook
// using a generated shared secret, then targets Resend's official delivery
// simulation address. No real member receives the smoke-test notification.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
if (process.env.PING_QA_LIVE !== '1') throw new Error('Set PING_QA_LIVE=1 for the email smoke test.');
const ref = 'iemhqbzlticeypaeecjd';
const base = `https://${ref}.supabase.co`;
const cli = args => execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['--yes', 'supabase', ...args], { encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'], timeout: 90000 });
const temp = mkdtempSync(join(tmpdir(), 'ping-email-qa-'));
const sql = (source, readOnly = false) => {
  const path = join(temp, 'query.sql'); writeFileSync(path, source);
  return JSON.parse(cli(['db', 'query', `--remote=${ref}`, '--file', `"${path}"`, ...(readOnly ? ['--read-only'] : ['--yes']), '--output', 'json'])).rows;
};
let uid;
let service;
let anon;
const api = async (path, method = 'GET', body) => {
  const response = await fetch(`${base}${path}`, { method, headers: { apikey: anon, Authorization: `Bearer ${service}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json().catch(() => null);
  assert.ok(response.ok, `${method} ${path}: HTTP ${response.status}`);
  return data;
};
try {
  const installed = sql("select exists(select 1 from pg_trigger where tgrelid='public.notifications'::regclass and tgname='notifications_send_email' and not tgisinternal) as installed", true)[0].installed;
  if (!installed) {
    const secret = randomBytes(32).toString('hex');
    const envPath = join(temp, 'webhook.env'); writeFileSync(envPath, `WEBHOOK_SECRET=${secret}\n`);
    cli(['secrets', 'set', `--remote=${ref}`, '--env-file', `"${envPath}"`, '--yes']);
    const template = readFileSync(new URL('../supabase/email_notifications.sql', import.meta.url), 'utf8');
    sql(template.replaceAll('CHANGE_ME_SECRET', secret));
    console.log('PASS missing notification email webhook installed');
  }
  // Older dashboard hooks can have a different owner/name and are not
  // necessarily listed by information_schema.triggers. Retire only duplicate
  // hooks that target this same email function, keeping unrelated hooks.
  sql(`do $$ declare hook record; begin
    for hook in select tgname from pg_trigger where tgrelid='public.notifications'::regclass
      and not tgisinternal and tgname <> 'notifications_send_email'
      and pg_get_triggerdef(oid) like '%send-notification-email%'
    loop execute format('drop trigger %I on public.notifications', hook.tgname); end loop;
  end $$;`);
  const keys = JSON.parse(cli(['projects', 'api-keys', `--remote=${ref}`, '--reveal', '--output', 'json']));
  anon = keys.find(k => k.name === 'anon').api_key;
  service = keys.find(k => k.name === 'service_role').api_key;
  const user = await api('/auth/v1/admin/users', 'POST', { email: 'delivered@resend.dev', password: randomBytes(24).toString('base64url'), email_confirm: true, user_metadata: { name: 'Ping QA email simulation', role: 'INFLUENCER', tags: [] } });
  uid = user.id;
  await api(`/rest/v1/profiles?id=eq.${uid}`, 'PATCH', { settings: { emailNotifications: true } });
  const baseline = Number(sql('select coalesce(max(id),0) as id from supabase_functions.hooks', true)[0].id);
  assert.ok(Number.isSafeInteger(baseline));
  await api('/rest/v1/notifications', 'POST', { user_id: uid, type: 'system', title: 'Ping QA delivery simulation', text: 'Automated smoke test to the Resend delivery simulator only.' });
  let response;
  for (let attempt = 0; attempt < 3; attempt++) {
    const rows = sql(`select r.status_code,r.content,r.timed_out,r.error_msg from supabase_functions.hooks h join net._http_response r on r.id=h.request_id where h.hook_name='notifications_send_email' and h.id > ${baseline} order by h.id`, true);
    assert.ok(rows.length <= 1, 'Concurrent notifications prevent unique smoke-test correlation');
    if (rows.length) { response = rows[0]; break; }
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  assert.ok(response, 'No webhook response arrived');
  console.log(JSON.stringify({ webhookStatus: response.status_code, response: response.content, timedOut: response.timed_out }));
  assert.equal(response.status_code, 200, 'Email function did not accept the notification');
  assert.equal(response.content, 'sent', 'Provider did not accept the simulated email');
  console.log('PASS notification row -> database webhook -> Edge Function -> Resend simulated delivery request accepted');
} finally {
  if (uid) {
    const user = await api(`/auth/v1/admin/users/${uid}`);
    assert.equal(user.email, 'delivered@resend.dev');
    assert.equal(user.user_metadata?.name, 'Ping QA email simulation');
    await api(`/auth/v1/admin/users/${uid}`, 'DELETE');
  }
  assert.ok(temp.startsWith(join(tmpdir(), 'ping-email-qa-')));
  rmSync(temp, { recursive: true, force: true });
}
