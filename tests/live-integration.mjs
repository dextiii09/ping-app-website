// Explicit opt-in: creates disposable QA accounts in the named production
// project. API keys stay in process memory; only QA IDs go to a local manifest.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.PING_QA_LIVE !== '1') throw new Error('Set PING_QA_LIVE=1 to authorize live disposable QA records.');
const ref = 'iemhqbzlticeypaeecjd';
const base = `https://${ref}.supabase.co`;
const cli = args => execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['--yes', 'supabase', ...args], { encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'], timeout: 90000 });
const keys = JSON.parse(cli(['projects', 'api-keys', `--remote=${ref}`, '--reveal', '--output', 'json']));
const anon = keys.find(k => k.name === 'anon').api_key;
const service = keys.find(k => k.name === 'service_role').api_key;
const run = `qa${Date.now()}`;
const password = randomBytes(24).toString('base64url');
const users = [];
const results = [];
const cleanupFailures = [];
const manifest = join(tmpdir(), 'ping-qa-integration.json');
const temp = mkdtempSync(join(tmpdir(), 'ping-qa-'));
let failed = false;

async function request(path, { token = anon, method = 'GET', body, headers = {}, allowError = false } = {}) {
  const response = await fetch(`${base}${path}`, { method, headers: { apikey: anon, Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body), signal: AbortSignal.timeout(45000) });
  const text = await response.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  if (!response.ok && !allowError) throw new Error(`${method} ${path.split('?')[0]}: HTTP ${response.status}, ${data?.error_description || data?.msg || data?.message || data?.error || data?.code || 'request failed'}`);
  return { status: response.status, ok: response.ok, data };
}
const rest = (table, user, options = {}) => request(`/rest/v1/${table}`, { token: user?.token || service, ...options });
const rpc = (name, user, body, allowError = false) => rest(`rpc/${name}`, user, { method: 'POST', body, allowError });
async function check(name, fn) {
  try { await fn(); results.push({ name, passed: true }); console.log(`PASS ${name}`); }
  catch (error) { failed = true; results.push({ name, passed: false, error: error.message }); console.log(`FAIL ${name}: ${error.message}`); }
}
async function account(role, type, index) {
  const email = `${run}-${index}@example.com`;
  const created = await request('/auth/v1/admin/users', { token: service, method: 'POST', body: { email, password, email_confirm: true, user_metadata: { name: `Ping QA ${index}`, role, talent_type: type, location: 'Kharar, Punjab', tags: ['Food & Café'], company: 'Disposable QA only' } } });
  const id = created.data.id;
  const user = { id, email, type };
  users.push(user);
  writeFileSync(manifest, JSON.stringify({ run, users: users.map(({ id, email }) => ({ id, email })) }));
  await rest(`profiles?id=eq.${id}`, null, { method: 'PATCH', body: { settings: { emailNotifications: false }, bio: 'Disposable QA profile for functional verification only. No commercial commitments.' } });
  // Administrative fixture sign-in sends no email and does not automate or
  // disable the CAPTCHA protecting the member-facing password login.
  const link = await request('/auth/v1/admin/generate_link', { token: service, method: 'POST', body: { type: 'magiclink', email } });
  const signed = await request('/auth/v1/verify', { method: 'POST', body: { type: 'magiclink', token_hash: link.data.hashed_token || link.data.properties?.hashed_token } });
  user.token = signed.data.access_token;
  return user;
}
function day(offset) { return new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10); }
async function campaign(brand, type = 'ANY', offset = 15, slots = 1) {
  const response = await rest('live_briefs', brand, { method: 'POST', headers: { Prefer: 'return=representation' }, body: { brand_id: brand.id, title: `${run} test only ${type} ${offset}`, description: 'Disposable non-commercial QA campaign. No hiring or payment.', deliverables: 'QA demo only', budget: '₹0', slots, talent_type: type, deadline: `${day(offset)}T23:59:59Z`, ends_on: day(offset), location: 'Kharar, Punjab', tags: ['Food & Café'] } });
  return response.data[0];
}
const apply = (brief, creator, allowError = false) => rest('brief_applications', creator, { method: 'POST', body: { brief_id: brief.id, creator_id: creator.id, pitch: `${run} QA only` }, allowError });
const decide = (brief, creator, brand, decision = 'SELECT') => rpc('decide_application', brand, { p_brief: brief.id, p_creator: creator.id, p_decision: decision }, true);
const sql = source => { const path = join(temp, 'test.sql'); writeFileSync(path, source); return cli(['db', 'query', `--remote=${ref}`, '--file', `"${path}"`, '--yes', '--output', 'json']); };

try {
  const brand = await account('BUSINESS', null, 'brand');
  const types = ['INFLUENCER', 'COMEDIAN', 'DJ', 'BAND', 'ARTIST'];
  const creators = [];
  for (const type of types) creators.push(await account('INFLUENCER', type, type.toLowerCase()));
  const extra = await account('INFLUENCER', 'INFLUENCER', 'extra');
  const creator = creators[0];

  await check('each talent type can save details, apply and be rejected', async () => {
    for (let i = 0; i < creators.length; i++) {
      const user = creators[i];
      await rest(`profiles?id=eq.${user.id}`, user, { method: 'PATCH', body: { talent_details: { bookFor: 'QA demo', languages: 'Hindi, English', genres: 'QA', gigs: '1', style: 'QA', shows: '1', genre: 'QA', lineup: 'Solo', discipline: 'QA', projects: '1' } } });
      const brief = await campaign(brand, user.type, 15 + i);
      await apply(brief, user);
      assert.equal((await decide(brief, user, brand, 'REJECT')).data.status, 'REJECTED');
      assert.equal((await rest(`brief_applications?brief_id=eq.${brief.id}&creator_id=eq.${user.id}`, user)).data[0].status, 'REJECTED');
    }
  });
  await check('wrong talent type cannot apply', async () => {
    const brief = await campaign(brand, 'DJ', 25);
    assert.equal((await apply(brief, creator, true)).ok, false);
  });
  await check('manual unavailable dates persist and block applications', async () => {
    await rest(`profiles?id=eq.${creator.id}`, creator, { method: 'PATCH', body: { blocked_dates: [{ from: day(26), to: day(27) }] } });
    const brief = await campaign(brand, 'ANY', 26);
    assert.equal((await apply(brief, creator, true)).ok, false);
    const invalid = await rest(`profiles?id=eq.${creator.id}`, creator, { method: 'PATCH', body: { blocked_dates: [{ from: day(27), to: day(26) }] }, allowError: true });
    assert.equal(invalid.ok, false);
    await rest(`profiles?id=eq.${creator.id}`, creator, { method: 'PATCH', body: { blocked_dates: [] } });
    await apply(brief, creator);
    await rest(`profiles?id=eq.${creator.id}`, creator, { method: 'PATCH', body: { blocked_dates: [{ from: day(26), to: day(26) }] } });
    assert.equal((await decide(brief, creator, brand)).data.status, 'CONFLICT');
    await rest(`profiles?id=eq.${creator.id}`, creator, { method: 'PATCH', body: { blocked_dates: [] } });
  });
  await check('one last slot cannot be overfilled and remaining applicants auto-reject', async () => {
    const brief = await campaign(brand, 'ANY', 28);
    await apply(brief, creator); await apply(brief, extra);
    const replies = await Promise.all([decide(brief, creator, brand), decide(brief, extra, brand)]);
    assert.equal(replies.filter(r => r.data.status === 'SELECTED').length, 1);
    const saved = (await rest(`live_briefs?id=eq.${brief.id}`, brand)).data[0];
    assert.equal(saved.slots_filled, 1); assert.equal(saved.status, 'FILLED');
    const applications = (await rest(`brief_applications?brief_id=eq.${brief.id}`, brand)).data;
    assert.equal(applications.filter(a => a.status === 'SELECTED').length, 1);
    assert.equal(applications.filter(a => a.status === 'AUTO_REJECTED').length, 1);
  });
  await check('cross-campaign concurrent selection never double-books one creator', async () => {
    for (let round = 0; round < 3; round++) {
      const a = await campaign(brand, 'ANY', 30 + round);
      const b = await campaign(brand, 'ANY', 30 + round);
      await apply(a, creators[2]); await apply(b, creators[2]);
      const replies = await Promise.all([decide(a, creators[2], brand), decide(b, creators[2], brand)]);
      assert.equal(replies.filter(r => r.data.status === 'SELECTED').length, 1);
      assert.equal(replies.every(r => r.ok), true, 'concurrent review should return a decision, not a database error');
      const saved = (await rest(`brief_applications?creator_id=eq.${creators[2].id}&brief_id=in.(${a.id},${b.id})`, brand)).data;
      assert.equal(saved.filter(x => x.status === 'SELECTED').length, 1);
    }
  });
  await check('already booked creator cannot apply for another overlapping date', async () => {
    const brief = await campaign(brand, 'ANY', 30);
    assert.equal((await apply(brief, creators[2], true)).ok, false);
  });
  await check('public kit exposes approved fields only and hides when disabled', async () => {
    const handle = `${run}creator`;
    await rest(`profiles?id=eq.${creator.id}`, creator, { method: 'PATCH', body: { handle, public_kit: true, settings: { emailNotifications: false, rateCard: { reel: 'QA_PRIVATE_RATE' } }, doc_url: 'QA_PRIVATE_DOCUMENT' } });
    const kit = (await rpc('public_media_kit', { token: anon }, { p_handle: handle })).data;
    assert.equal(kit.name, 'Ping QA influencer');
    assert.equal(kit.talentType, 'INFLUENCER');
    const text = JSON.stringify(kit);
    for (const secret of ['QA_PRIVATE_RATE', 'QA_PRIVATE_DOCUMENT', creator.email, 'settings', 'doc_url']) assert.equal(text.includes(secret), false);
    await rest(`profiles?id=eq.${creator.id}`, creator, { method: 'PATCH', body: { public_kit: false } });
    assert.equal((await rpc('public_media_kit', { token: anon }, { p_handle: handle })).data, null);
  });
  await check('block and unblock persist, and another member cannot read private block rows', async () => {
    await rest('blocked_users', creator, { method: 'POST', body: { user_id: creator.id, blocked_id: brand.id } });
    assert.equal((await rest(`blocked_users?user_id=eq.${creator.id}`, creator)).data.length, 1);
    assert.equal((await rest(`blocked_users?user_id=eq.${creator.id}`, extra)).data.length, 0);
    await rest(`blocked_users?user_id=eq.${creator.id}&blocked_id=eq.${brand.id}`, creator, { method: 'DELETE' });
    assert.equal((await rest(`blocked_users?user_id=eq.${creator.id}`, creator)).data.length, 0);
  });
  await check('member cannot grant themselves verification or administrator access', async () => {
    for (const body of [{ role: 'ADMIN' }, { verified: true }, { status: 'BANNED' }]) {
      assert.equal((await rest(`profiles?id=eq.${creator.id}`, creator, { method: 'PATCH', body, allowError: true })).ok, false);
    }
    assert.equal((await rpc('admin_broadcast', creator, { p_title: 'QA', p_body: 'Must not send' }, true)).ok, false);
  });
  await check('admin approval, suspension, reactivation and announcements execute then roll back', async () => {
    sql(`begin;
      select set_config('request.jwt.claims', json_build_object('sub', (select id from public.profiles where role='ADMIN' limit 1), 'role','authenticated')::text, true);
      set local role authenticated;
      do $$ declare result jsonb; begin
        if not public.is_admin() then raise exception 'Missing administrator context'; end if;
        update public.profiles set verified=true, verification_status='VERIFIED' where id='${creator.id}';
        if not exists(select 1 from public.profiles where id='${creator.id}' and verified) then raise exception 'Approval did not persist'; end if;
        update public.profiles set status='BANNED' where id='${creator.id}';
        if not exists(select 1 from public.profiles where id='${creator.id}' and status='BANNED') then raise exception 'Suspension did not persist'; end if;
        update public.profiles set status='ACTIVE' where id='${creator.id}';
        result := public.admin_broadcast('${run} rollback only','QA rollback only; no member receives this.');
        if (result->>'recipients')::int < 1 then raise exception 'Announcement fan-out failed'; end if;
      end $$;
      rollback;`);
    const saved = (await rest(`profiles?id=eq.${creator.id}`, creator)).data[0];
    assert.equal(saved.verified, false); assert.equal(saved.status, 'ACTIVE');
    assert.equal((await rest(`announcements?title=eq.${run}%20rollback%20only`, null)).data.length, 0);
  });
  await check('avatar upload, public read and removal use owner storage policies', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNYQAAAAASUVORK5CYII=', 'base64');
    const path = `${creator.id}/${run}.png`;
    await request(`/storage/v1/object/avatars/${path}`, { token: creator.token, method: 'POST', body: png, headers: { 'Content-Type': 'image/png' } });
    await rest(`profiles?id=eq.${creator.id}`, creator, { method: 'PATCH', body: { avatar: `${base}/storage/v1/object/public/avatars/${path}` } });
    assert.equal((await fetch(`${base}/storage/v1/object/public/avatars/${path}`)).status, 200);
    await request('/storage/v1/object/avatars', { token: creator.token, method: 'DELETE', body: { prefixes: [path] } });
  });
  await check('portfolio limits, save and removal', async () => {
    const links = Array.from({ length: 10 }, (_, i) => ({ label: `QA ${i}`, url: 'https://example.com/qa' }));
    await rest(`profiles?id=eq.${creator.id}`, creator, { method: 'PATCH', body: { portfolio: links } });
    assert.equal((await rest(`profiles?id=eq.${creator.id}`, creator)).data[0].portfolio.length, 10);
    assert.equal((await rest(`profiles?id=eq.${creator.id}`, creator, { method: 'PATCH', body: { portfolio: [...links, links[0]] }, allowError: true })).ok, false);
    await rest(`profiles?id=eq.${creator.id}`, creator, { method: 'PATCH', body: { portfolio: [] } });
    assert.equal((await rest(`profiles?id=eq.${creator.id}`, creator)).data[0].portfolio.length, 0);
  });
  await check('trusted Instagram provenance cannot be forged and survives older clients', async () => {
    const params = { p_user: creator.id, p_username: 'qa_creator', p_followers: 243, p_token: null };
    assert.equal((await rpc('save_instagram_media_kit', creator, params, true)).ok, false);
    assert.equal((await rpc('save_instagram_media_kit', null, params)).data, true);
    const profile = (await rest(`profiles?id=eq.${creator.id}`, creator)).data[0];
    assert.equal(profile.social_stats.instagramSync.followers, '243');
    const forged = { ...profile.social_stats, instagramSync: { ...profile.social_stats.instagramSync, followers: '999' } };
    assert.equal((await rest(`profiles?id=eq.${creator.id}`, creator, { method: 'PATCH', body: { social_stats: forged }, allowError: true })).ok, false);
    await rest(`profiles?id=eq.${creator.id}`, creator, { method: 'PATCH', body: { social_stats: { instagramFollowers: '999' } } });
    const saved = (await rest(`profiles?id=eq.${creator.id}`, creator)).data[0];
    assert.equal(saved.social_stats.instagramSync.followers, '243');
    assert.equal(saved.social_stats.instagramFollowers, '999');
    const onboarding = await account(null, null, 'onboarding');
    assert.equal((await rest('profiles', onboarding, { method: 'POST', body: { id: onboarding.id, name: 'QA forged snapshot', role: 'INFLUENCER', social_stats: forged }, allowError: true })).ok, false);
  });
  await check('Instagram OAuth start and unconnected refresh respond correctly', async () => {
    const started = await request('/functions/v1/instagram-media-kit', { token: creator.token, method: 'POST', body: { action: 'start' } });
    const url = new URL(started.data.url);
    assert.equal(url.hostname, 'www.instagram.com');
    assert.ok(started.data.state?.length > 20);
    assert.equal(url.searchParams.get('redirect_uri'), 'https://pingapp.site/instagram-callback');
    const refreshed = await request('/functions/v1/instagram-media-kit', { token: creator.token, method: 'POST', body: { action: 'refresh' } });
    assert.equal(refreshed.data.reconnect, true);
  });
  await check('live AI returns model-generated text for authenticated member', async () => {
    const response = await request('/functions/v1/generate-ai-text', { token: creator.token, method: 'POST', body: { prompt: 'Reply with one short sentence about testing a creator marketplace.' }, allowError: true });
    assert.equal(response.status, 200, `AI returned HTTP ${response.status}: ${response.data?.code || response.data?.error || ''} ${JSON.stringify(response.data?.failures || [])}`);
    assert.ok(response.data.text?.length > 10);
  });
  await check('anonymous AI requests are refused', async () => {
    assert.equal((await request('/functions/v1/generate-ai-text', { method: 'POST', body: { prompt: 'QA' }, allowError: true })).status, 401);
  });
  // Last: the auth provider can revoke prior sessions after password changes.
  await check('recovery links create the correct disposable-user session and cannot be replayed', async () => {
    const generated = await request('/auth/v1/admin/generate_link', { token: service, method: 'POST', body: { type: 'recovery', email: creator.email } });
    const token_hash = generated.data.hashed_token || generated.data.properties?.hashed_token;
    const verified = await request('/auth/v1/verify', { method: 'POST', body: { type: 'recovery', token_hash } });
    assert.equal(verified.data.user.id, creator.id);
    await request('/auth/v1/user', { token: verified.data.access_token, method: 'PUT', body: { password: randomBytes(24).toString('base64url') } });
    assert.equal((await request('/auth/v1/verify', { method: 'POST', body: { type: 'recovery', token_hash }, allowError: true })).ok, false);
  });
} finally {
  for (const user of users) {
    try {
      // Only delete IDs created by this run, after checking their QA-only email.
      const current = await request(`/auth/v1/admin/users/${user.id}`, { token: service });
      assert.equal(current.data.email, user.email);
      assert.ok(user.email.startsWith(`${run}-`) && user.email.endsWith('@example.com'));
      await request(`/auth/v1/admin/users/${user.id}`, { token: service, method: 'DELETE' });
    } catch (error) { failed = true; cleanupFailures.push({ id: user.id, email: user.email }); console.log(`CLEANUP FAILED ${user.id}: ${error.message}`); }
  }
  assert.ok(temp.startsWith(join(tmpdir(), 'ping-qa-')));
  rmSync(temp, { recursive: true, force: true });
  writeFileSync(manifest, JSON.stringify({ run, results, cleanupAttempted: true, remainingFixtures: cleanupFailures }, null, 2));
  console.log(JSON.stringify({ passed: results.filter(r => r.passed).length, failed: results.filter(r => !r.passed).length, cleanupFailures: cleanupFailures.length, manifest }));
}
if (failed) process.exitCode = 1;
