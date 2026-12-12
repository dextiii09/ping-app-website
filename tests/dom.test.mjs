import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';

async function mediaKitHarness(view = 'mediaKitPlatform') {
  const { window, document } = parseHTML('<html><body><main id="test" data-mount="qa"></main></body></html>');
  window.location = { host: 'pingapp.site', origin: 'https://pingapp.site' };
  window.confirm = () => true;
  const user = { id: 'qa', name: 'QA Creator', role: 'INFLUENCER', company: 'QA Studio', talentType: 'INFLUENCER', location: 'Kharar, Punjab', bio: 'QA saved biography. This text must survive an Instagram refresh and an unsaved edit.', tags: ['Food & Café'], handle: 'qa_creator', publicKit: false, avatar: '', settings: { rateCard: {} }, talentDetails: {}, portfolio: [], blockedDates: [], socials: { instagram: 'qa_creator' }, socialStats: { instagramFollowers: '247', updatedAt: Date.now() - 86400000 * 35 } };
  const store = { currentUser: user, getMyApplications: () => [], getOpenBriefsForTalent: () => [], getMatchesForCurrentUser: () => [], subscribe: () => () => {}, removeWorkPhotos: async () => {}, isRealAccount: true };
  let resolveRefresh;
  let onStoreChange;
  let scrollTarget;
  window.HTMLElement.prototype.scrollIntoView = function () { scrollTarget = this.id; };
  store.subscribe = callback => { onStoreChange = callback; return () => {}; };
  const refresh = new Promise(resolve => { resolveRefresh = resolve; });
  const supabase = { functions: { invoke: () => refresh }, auth: { onAuthStateChange() {} } };
  const storage = new Map();
  const localStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
  const context = vm.createContext({ window, document, console, URL, setTimeout, clearTimeout, navigator: {}, location: window.location, localStorage, confirm: () => true, Date });
  const modules = new Map();
  async function load(url) {
    if (modules.has(url)) return modules.get(url);
    const stub = url.endsWith('/state.js') && view !== 'state' ? { store } : url.endsWith('/supabaseClient.js') ? { supabase } : url.endsWith('/aiService.js') ? { aiService: {} } : url.endsWith('/customSelect.js') ? { initCustomSelects() {} } : null;
    const module = stub ? new vm.SyntheticModule(Object.keys(stub), function () { for (const [name, value] of Object.entries(stub)) this.setExport(name, value); }, { context, identifier: url }) : new vm.SourceTextModule(await readFile(fileURLToPath(url), 'utf8'), { context, identifier: url });
    modules.set(url, module);
    return module;
  }
  const entry = await load(new URL(`../assets/js/${['platform', 'state'].includes(view) ? view : `views/${view}`}.js`, import.meta.url).href);
  await entry.link((specifier, referencing) => load(new URL(specifier, referencing.identifier).href));
  await entry.evaluate();
  const container = document.querySelector('#test');
  const cleanup = view === 'mediaKitPlatform' ? entry.namespace.renderMediaKitPlatform(container, () => {}) : () => {};
  return { window, document, container, user, store, storage, namespace: entry.namespace, cleanup, resolveRefresh,
    notify: () => onStoreChange?.(), scrolledTo: () => scrollTarget };
}

test('Instagram refresh updates audience and print sheet without losing an in-flight edit', async () => {
  const h = await mediaKitHarness();
  const q = selector => h.container.querySelector(selector);
  const pending = q('#mkRefreshInstagram').onclick();
  const bio = q('#inputProfBio');
  bio.value = 'Unsaved edit made while Instagram is refreshing.';
  bio.dispatchEvent(new h.window.Event('input', { bubbles: true }));
  const updatedAt = Date.now();
  h.resolveRefresh({ data: { connected: true, username: 'qa_creator', followers: 243, updatedAt, socialStats: { instagramFollowers: '243', updatedAt, instagramSync: { username: 'qa_creator', followers: '243', updatedAt } } }, error: null });
  await pending;
  assert.equal(q('#inputProfBio').value, 'Unsaved edit made while Instagram is refreshing.');
  assert.match(q('#mkAudience').textContent, /243/);
  assert.match(q('#mkAudience').textContent, /Instagram synced/);
  q('#btnExportMediaKit').onclick();
  const printable = q('#modalPrintableMediaKit');
  assert.match(printable.textContent, /243/);
  assert.doesNotMatch(printable.textContent, /247|5 weeks ago|Unsaved edit made/);
  assert.equal(printable.classList.contains('active'), true);
  q('#closePrintableModal').onclick();
  assert.equal(q('#modalPrintableMediaKit').classList.contains('active'), false);
  h.cleanup();
});

test('ended application is closed in the actual list and excluded from Discover waiting count', async () => {
  const apps = [
    { status: 'PENDING', creatorId: 'qa', briefId: 'expired', createdAt: Date.now(), brief: { id: 'expired', title: 'Old campaign', brandName: 'QA brand', budget: '₹0', endsOn: Date.now() - 86400000, slots: 1 } },
    { status: 'PENDING', creatorId: 'qa', briefId: 'live', createdAt: Date.now(), brief: { id: 'live', title: 'Open campaign', brandName: 'QA brand', budget: '₹0', endsOn: Date.now() + 86400000, slots: 1 } }
  ];
  const list = await mediaKitHarness('applicationsPlatform');
  list.store.getMyApplications = () => apps;
  const cleanup = list.namespace.renderApplicationsPlatform(list.container);
  assert.match(list.container.querySelector('[data-tab="waiting"]').textContent, /Waiting1/);
  assert.match(list.container.querySelector('[data-tab="closed"]').textContent, /Closed1/);
  assert.match(list.container.querySelector('.cm-row .cm-pill').textContent, /Campaign ended/);
  cleanup();
  const discover = await mediaKitHarness('opportunitiesPlatform');
  discover.store.getMyApplications = () => apps;
  const stop = discover.namespace.renderOpportunitiesPlatform(discover.container);
  assert.equal(discover.container.querySelector('[title="Applications waiting for a decision"] b').textContent, '1');
  stop();
});

test('all talent profile fields render without losing an unsaved bio', async () => {
  const h = await mediaKitHarness();
  const q = selector => h.container.querySelector(selector);
  q('#inputProfBio').value = 'Unsaved bio stays while changing talent type.';
  const cases = { COMEDIAN: 'style', DJ: 'genres', BAND: 'lineup', ARTIST: 'discipline' };
  for (const [type, field] of Object.entries(cases)) {
    const chip = q(`[data-talent-type="${type}"]`);
    q('#mkTalentChips').onclick({ target: chip });
    assert.ok(q(`#mkTalentFields [data-td="${field}"]`));
    assert.equal(q('#inputProfBio').value, 'Unsaved bio stays while changing talent type.');
  }
  h.cleanup();
});

test('Media Kit section shortcuts keep edits and scroll to their controls', async () => {
  const h = await mediaKitHarness();
  const bio = h.container.querySelector('#inputProfBio');
  bio.value = 'Unsaved Media Kit edit';
  bio.dispatchEvent(new h.window.Event('input', { bubbles: true }));
  const button = h.container.querySelector('#mkSectionNav [data-jump="mkSocial"]');
  button.dispatchEvent(new h.window.Event('click', { bubbles: true }));
  assert.equal(h.scrolledTo(), 'mkSocial');
  assert.equal(h.container.querySelector('#inputProfBio').value, 'Unsaved Media Kit edit');
  h.cleanup();
});

test('Deal Room shows campaign and proposal context and keeps a draft across updates', async () => {
  const h = await mediaKitHarness('dealRoomPlatform');
  const match = { id: 'match', users: ['qa', 'brand'], otherUser: { id: 'brand', name: 'QA Brand' },
    messages: [
      { type: 'system', text: 'Connected for "Café shoot" · ₹2,000 fixed' },
      { type: 'proposal', id: 'offer', senderId: 'brand', proposalData: { title: 'Café shoot', status: 'PENDING' } }
    ] };
  h.store.getMatchesForCurrentUser = () => [match];
  h.store.loadMessagesForMatch = () => {};
  h.store.stopMessageSubscription = () => {};
  const stop = h.namespace.renderDealRoomPlatform(h.container, match.id, () => {});
  await Promise.resolve();
  assert.match(h.container.querySelector('.deal-context').textContent, /Café shoot/);
  assert.match(h.container.querySelector('.deal-context').textContent, /Awaiting reply/);
  const input = h.container.querySelector('#dealMessageInput');
  input.value = 'Unsaved message';
  input.dispatchEvent(new h.window.Event('input', { bubbles: true }));
  match.messages[1].proposalData.status = 'ACCEPTED';
  h.notify();
  await Promise.resolve();
  assert.match(h.container.querySelector('.deal-context').textContent, /Accepted/);
  assert.equal(h.container.querySelector('#dealMessageInput').value, 'Unsaved message');
  stop();
});

test('Discover suggests a bookable brief and links pending cards to their application', async () => {
  const h = await mediaKitHarness('opportunitiesPlatform');
  const brief = { id: 'new', title: 'Café shoot', brandName: 'QA Café', brandId: 'cafe', budget: '₹2,000', slots: 2, endsOn: Date.now() + 86400000, tags: [] };
  const applied = { ...brief, id: 'pending', title: 'Already applied' };
  const unavailable = { ...brief, id: 'clash', title: 'Date clash' };
  h.store.getOpenBriefsForTalent = () => [applied, unavailable, brief];
  h.store.getMyApplications = () => [{ briefId: applied.id, brief: applied, status: 'PENDING' }];
  h.store.getApplication = id => id === applied.id ? { status: 'PENDING' } : null;
  h.store.getScheduleConflicts = (_, item) => item === unavailable ? [{}] : [];
  let navigation;
  const stop = h.namespace.renderOpportunitiesPlatform(h.container, { onNavigate: (...args) => { navigation = args; } });
  assert.equal(h.container.querySelector('.dashboard-action button').dataset.nextBrief, brief.id);
  assert.match(h.container.querySelector('[data-brief="new"] .cm-card-summary').textContent, /₹2,000/);
  h.container.querySelector('[data-brief="pending"] [data-go]').dispatchEvent(new h.window.Event('click', { bubbles: true }));
  assert.deepEqual(navigation, ['applications', applied.id]);
  stop();
});

test('clearing an authenticated cache preserves the auth token and reloads', async () => {
  const h = await mediaKitHarness('platform');
  h.storage.set('ping_platform_state_v1', 'old cached state');
  h.storage.set('sb-project-auth-token', 'QA session');
  let reloaded = false;
  h.window.location.reload = () => { reloaded = true; };
  h.namespace.platform.renderModals();
  h.document.querySelector('#btnPurgePlatformCache').onclick();
  assert.equal(h.storage.has('ping_platform_state_v1'), false);
  assert.equal(h.storage.get('sb-project-auth-token'), 'QA session');
  assert.equal(reloaded, true);
});

test('state prevents applying on a manually blocked date before making a request', async () => {
  const h = await mediaKitHarness('state');
  const store = h.namespace.store;
  const date = new Date(); date.setDate(date.getDate() + 12);
  const day = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  const brief = { id: 'qa-brief', startsOn: date.getTime(), endsOn: date.getTime(), brandId: 'brand' };
  store.currentUser = { ...h.user, blockedDates: [{ from: day, to: day }] };
  store.applications = []; store.briefs = [brief];
  assert.equal(store.getScheduleConflicts('qa', brief)[0].title, 'Unavailable dates');
  const result = await store.applyToBrief(brief.id, 'QA');
  assert.equal(result.clash.title, 'Unavailable dates');
  assert.equal(store.applications.length, 0);
});
