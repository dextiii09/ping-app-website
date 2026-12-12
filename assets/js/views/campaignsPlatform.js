// Ping Platform - Campaigns (brands). Post a campaign brief with a fixed fee,
// a number of slots, the talent type and the date; then look through the
// people who applied as a list of profiles. Connect fills a slot and opens a
// chat straight away; Pass tells them they weren't picked. Once every slot
// is filled, everyone still waiting is told the campaign is filled (see
// decide_application() in supabase/campaign_matching.sql).
import { store } from '../state.js';
import { applicantCardHtml } from './profileCards.js';
import { bindEmbeds } from '../embeds.js';
import { clashWith } from '../availability.js';
import { escapeHtml } from '../domUtils.js';
import { NICHE_TAGS } from '../mockData.js';
import { detectLocation } from '../geoService.js';
import { TALENT_TYPES, talentMeta, talentTypeOf, talentBadge } from '../talentTypes.js';
import { dashboardAction } from './dashboardAction.js';
import {
  campaignStatus, STATUS_LABEL, formatWindow, feeAmount, formatINR, slotsLeft,
  toDateInput, dateOnlyMs, greeting, greetName
} from '../campaignUtils.js';

export function renderCampaignsPlatform(container, { onShowToast, onOpenChat, focusBriefId = null } = {}) {
  let mode = focusBriefId ? 'review' : 'list';
  let reviewId = focusBriefId;
  let busy = false;      // a decision is being saved / animated
  let passArmed = null;  // creator id whose Pass is waiting for its second tap
  let passTimer = null;
  let conflictFor = null; // creator id shown in the scheduling-clash dialog
  let busyMap = {};       // creator id -> busy windows (booked / unavailable days)
  let busyKey = null;     // which campaign + applicants busyMap was loaded for
  let createDraft = null;
  let publishing = false;

  container.innerHTML = '<div class="cm-main"></div><div class="cm-layer"></div>';
  const main = container.querySelector('.cm-main');
  const layer = container.querySelector('.cm-layer');
  bindEmbeds(main);

  // ─── Helpers ─────────────────────────────────────────────────────────────

  const toast = (msg) => onShowToast && onShowToast(msg);

  function counts(briefId) {
    const apps = store.applications.filter(a => a.briefId === briefId);
    return {
      total: apps.length,
      pending: apps.filter(a => a.status === 'PENDING').length,
      selected: apps.filter(a => a.status === 'SELECTED').length,
      autoRejected: apps.filter(a => a.status === 'AUTO_REJECTED').length
    };
  }

  function slotDots(b, big = false) {
    const slots = b.slots || 1;
    const filled = Math.min(b.slotsFilled || 0, slots);
    if (slots > 12) {
      return `<div class="cm-slot-bar${big ? ' is-big' : ''}"><span style="width:${Math.round((filled / slots) * 100)}%"></span></div>`;
    }
    return `<div class="cm-slot-dots${big ? ' is-big' : ''}">${Array.from({ length: slots }, (_, i) => `<i class="${i < filled ? 'is-on' : ''}"></i>`).join('')}</div>`;
  }

  const statusPill = (b) => {
    const st = campaignStatus(b);
    return `<span class="cm-status is-${st.toLowerCase()}">${STATUS_LABEL[st]}</span>`;
  };

  const pendingApplicants = () => store.getApplicantsForBrief(reviewId).filter(a => a.status === 'PENDING');

  // ─── List of campaigns ───────────────────────────────────────────────────

  function renderList() {
    const me = store.currentUser;
    const campaigns = store.getMyCampaigns();
    const live = campaigns.filter(b => campaignStatus(b) === 'OPEN');
    const totalSlots = campaigns.reduce((n, b) => n + (b.slots || 1), 0);
    const filledSlots = campaigns.reduce((n, b) => n + Math.min(b.slotsFilled || 0, b.slots || 1), 0);
    const toReview = store.pendingApplicantsCount();
    const review = live.find(b => counts(b.id).pending > 0);
    const pending = review ? counts(review.id).pending : 0;
    const needsReview = new Set(live.filter(b => counts(b.id).pending > 0).map(b => b.id));
    const ordered = [...campaigns].sort((a, b) => Number(needsReview.has(b.id)) - Number(needsReview.has(a.id)));
    const next = review ? {
      icon: 'ph-users-three', title: pending === 1 ? 'One applicant to review' : `${pending} applicants to review`,
      detail: review.title, label: 'Review applicants', attributes: `data-cm="review" data-id="${escapeHtml(review.id)}"`
    } : {
      icon: 'ph-megaphone-simple', title: campaigns.length ? 'Have another collaboration in mind?' : 'Post your first campaign',
      detail: 'Set a fixed fee, dates and what you need from talent.', label: 'New campaign', attributes: 'data-cm="new"'
    };

    main.innerHTML = `
      <div class="app-greet">
        <div class="app-greet-left">
          <img src="${escapeHtml(me.avatar)}" alt="" class="app-greet-av">
          <div>
            <p class="app-greet-hi">${greeting()}, ${escapeHtml(greetName(me))}</p>
            <h1 class="section-title">Your <em>campaigns</em></h1>
          </div>
        </div>
        <div class="app-stats">
          <div class="app-stat" title="Campaigns taking applications"><b>${live.length}</b><span>Live</span></div>
          <div class="app-stat" title="Applicants waiting for your decision"><b class="is-lime">${toReview}</b><span>To review</span></div>
          <div class="app-stat" title="Slots filled across all campaigns"><b>${filledSlots}/${totalSlots}</b><span>Slots filled</span></div>
          <div class="app-stat" title="Chats with talent you've connected with"><b>${store.getMatchesForCurrentUser().length}</b><span>Chats</span></div>
        </div>
      </div>

      ${dashboardAction(next)}

      ${campaigns.length === 0 ? `
        <div class="app-empty cm-empty">
          <h2>How campaigns <em>work</em></h2>
          <p>Local talent applies. Connect with the people you want to work with to open a chat.</p>
          ${flowSteps()}
        </div>
      ` : `
        ${review ? '<div class="cm-bar cm-bar-actions"><button class="btn-glass" data-cm="new"><i class="ph-bold ph-plus"></i> New campaign</button></div>' : ''}
        <div class="cm-grid">
          ${ordered.map(campaignCard).join('')}
        </div>
      `}
    `;
  }

  function flowSteps() {
    const steps = [['ph-megaphone-simple', 'Post a campaign'], ['ph-hand-waving', 'Talent applies'], ['ph-user-plus', 'Connect'], ['ph-chats-circle', 'Chat & deliver']];
    return `<ol class="cm-flow">${steps.map(([icon, label], i) => `<li><span>${i + 1}</span><i class="ph-bold ${icon}"></i>${label}</li>`).join('')}</ol>`;
  }

  function campaignCard(b) {
    const st = campaignStatus(b);
    const c = counts(b.id);
    const fee = feeAmount(b);
    const who = talentMeta(b.talentType);
    let primary;
    if (st === 'OPEN' && c.pending > 0) {
      primary = `<button class="btn-gold" data-cm="review" data-id="${escapeHtml(b.id)}"><i class="ph-bold ph-users-three"></i> Review ${c.pending} applicant${c.pending === 1 ? '' : 's'}</button>`;
    } else {
      primary = `<button class="btn-glass" data-cm="review" data-id="${escapeHtml(b.id)}">View campaign</button>`;
    }
    return `
      <article class="cm-card is-${st.toLowerCase()}">
        <div class="cm-card-top">
          ${statusPill(b)}
          ${talentBadge(b.talentType)}
        </div>
        <h3 class="cm-card-title">${escapeHtml(b.title)}</h3>
        <dl class="cm-card-summary">
          <div><dt>Per ${escapeHtml(who.id === 'ANY' ? 'person' : who.label.toLowerCase())}</dt><dd class="cm-summary-fee">${escapeHtml(b.budget)}</dd></div>
          <div><dt>Dates</dt><dd>${escapeHtml(formatWindow(b))}</dd></div>
          <div><dt>Slots</dt><dd>${Math.min(b.slotsFilled || 0, b.slots || 1)} of ${b.slots || 1} filled</dd></div>
        </dl>
        ${b.deliverables ? `<p class="cm-card-deliv"><i class="ph-bold ph-list-checks"></i>${escapeHtml(b.deliverables)}</p>` : ''}
        <div class="cm-card-slots">
          <span>${c.total} applied</span>
          ${(b.slots || 1) > 1 && fee ? `<span>${formatINR(fee * b.slots)} total</span>` : ''}
        </div>
        <div class="cm-card-foot">
          ${primary}
          ${c.selected ? `<button class="btn-glass" data-cm="picked" data-id="${escapeHtml(b.id)}"><i class="ph-bold ph-user-check"></i> Connected (${c.selected})</button>` : ''}
        </div>
      </article>`;
  }

  // ─── Reviewing one campaign's applicants ────────────────────────────────

  function renderReview() {
    const b = store.getBrief(reviewId);
    if (!b) { mode = 'list'; renderList(); return; }
    const st = campaignStatus(b);
    const pending = pendingApplicants();
    const selected = store.getApplicantsForBrief(reviewId).filter(a => a.status === 'SELECTED');
    const c = counts(b.id);

    main.innerHTML = `
      <div class="cm-review">
        <div class="cm-review-head">
          <button class="cm-back" data-cm="back"><i class="ph-bold ph-arrow-left"></i> Campaigns</button>
          <div class="cm-review-meta">
            <div class="cm-review-tags">${statusPill(b)}${talentBadge(b.talentType)}</div>
            <h1 class="cm-review-title" tabindex="-1">${escapeHtml(b.title)}</h1>
            <p class="cm-review-sub">${escapeHtml(b.budget)} fixed · ${escapeHtml(formatWindow(b))} · ${escapeHtml(b.location || '')}</p>
            ${b.description || b.deliverables ? `
              <details class="cm-review-brief"${!pending.length ? ' open' : ''}>
                <summary>Posted brief</summary>
                ${b.description ? `<p>${escapeHtml(b.description)}</p>` : ''}
                ${b.deliverables ? `<p><strong>Deliverables</strong><br>${escapeHtml(b.deliverables)}</p>` : ''}
              </details>
            ` : ''}
          </div>
          <div class="cm-slotmeter">
            <span>Slots</span>
            ${slotDots(b, true)}
            <b>${Math.min(b.slotsFilled || 0, b.slots || 1)}/${b.slots || 1}</b>
          </div>
        </div>

        <div class="cm-review-body">
          <div class="cm-apps-col">
            ${pending.length && st === 'OPEN' ? `
              <div class="cm-apps-head">
                <h2><b>${pending.length}</b> waiting for you</h2>
                <p>Connect fills one slot and opens a chat. Applicants are shown in the order they applied.</p>
              </div>
              <ul class="cm-apps">${pending.map(applicantRow).join('')}</ul>
            ` : deckDone(b, st, c)}
          </div>

          <aside class="cm-side">
            <div class="cm-side-box">
              <h4>Connected <span>${selected.length}/${b.slots || 1}</span></h4>
              ${selected.length ? `<ul class="cm-picked">${selected.map(pickedRow).join('')}</ul>`
                : '<p class="cm-side-empty">No one yet. Tap Connect on someone to fill a slot.</p>'}
            </div>
            <div class="cm-side-box is-muted">
              <h4>How it works</h4>
              <ul class="cm-rules">
                <li><i class="ph-bold ph-user-plus"></i>Connect fills a slot and opens a chat with that person straight away.</li>
                <li><i class="ph-bold ph-x-circle"></i>Pass tells them they weren't picked this time.</li>
                <li><i class="ph-bold ph-users"></i>When all ${b.slots || 1} slot${(b.slots || 1) === 1 ? ' is' : 's are'} filled, everyone still waiting is told the campaign is filled.</li>
                <li><i class="ph-bold ph-calendar-x"></i>Ping doesn't double-book: someone already booked on these dates can't be connected.</li>
              </ul>
            </div>
          </aside>
        </div>
      </div>
    `;
    loadBusy();
  }

  function deckDone(b, st, c) {
    if (st === 'FILLED') {
      return `
        <div class="cm-deck-done">
          <div class="app-empty-icon"><i class="ph-fill ph-confetti"></i></div>
          <h2>All slots <em>filled</em></h2>
          <p>${c.autoRejected ? `The ${c.autoRejected} other applicant${c.autoRejected === 1 ? ' was' : 's were'} told the campaign is filled.` : 'Everyone you connected with is in the Deal Room.'}</p>
          <div class="app-empty-actions">
            <button class="btn-gold" data-cm="chats"><i class="ph-bold ph-chats-circle"></i> Open chats</button>
            <button class="btn-glass" data-cm="back">All campaigns</button>
          </div>
        </div>`;
    }
    if (st !== 'OPEN') {
      return `
        <div class="cm-deck-done">
          <div class="app-empty-icon"><i class="ph-fill ph-flag-checkered"></i></div>
          <h2>Campaign <em>${st === 'ENDED' ? 'ended' : 'closed'}</em></h2>
          <p>It's no longer taking applications.</p>
          <div class="app-empty-actions"><button class="btn-glass" data-cm="back">All campaigns</button></div>
        </div>`;
    }
    const left = slotsLeft(b);
    return `
      <div class="cm-deck-done">
        <div class="app-empty-icon"><i class="ph-fill ph-check-circle"></i></div>
        <h2>You're all <em>caught up</em></h2>
        <p>${c.total ? `${left} slot${left === 1 ? ' is' : 's are'} still open. New applicants will show up here.` : 'No one has applied yet. Talent sees your campaign in their feed, so check back soon.'}</p>
        <div class="app-empty-actions"><button class="btn-glass" data-cm="back">All campaigns</button></div>
      </div>`;
  }

  // One applicant in the review list (the same card creators preview in their
  // media kit), with a warning when they're busy on this campaign's dates.
  function applicantRow(a) {
    const brief = store.getBrief(reviewId);
    const busy = brief ? clashWith(busyMap[a.creatorId], brief) : null;
    return applicantCardHtml(a.profile, { pitch: a.pitch, createdAt: a.createdAt, armed: passArmed === a.profile.id, busy });
  }

  // Loads free/busy once per campaign + applicant list, then redraws.
  function loadBusy() {
    const ids = pendingApplicants().map(a => a.creatorId);
    const key = `${reviewId}:${ids.join(',')}`;
    if (!ids.length || key === busyKey) return;
    busyKey = key;
    store.getBusyWindows(ids).then((map) => {
      if (busyKey !== key) return;
      busyMap = map || {};
      if (mode === 'review' && !busy) render();
    });
  }

  function pickedRow(a) {
    const p = a.profile;
    return `
      <li>
        <img src="${escapeHtml(p.avatar)}" alt="">
        <div><b>${escapeHtml(p.name)}</b><span>${escapeHtml(talentMeta(talentTypeOf(p)).label)}</span></div>
        <button class="btn-glass" data-cm="chat" data-id="${escapeHtml(p.id)}" title="Open chat"><i class="ph-bold ph-chat-circle-text"></i></button>
      </li>`;
  }

  // ─── Connect / Pass ──────────────────────────────────────────────────────

  function rowFor(creatorId) {
    return [...main.querySelectorAll('.cm-applicant')].find(r => r.getAttribute('data-creator') === creatorId) || null;
  }

  function setActionsDisabled(disabled) {
    main.querySelectorAll('[data-cm="connect"], [data-cm="pass"]').forEach((b) => { b.disabled = disabled; });
  }

  // Folds a decided applicant out of the list before the redraw.
  function collapse(row) {
    return new Promise((resolve) => {
      if (!row) { resolve(); return; }
      row.style.overflow = 'hidden';
      row.style.height = `${row.offsetHeight}px`;
      void row.offsetHeight; // start the transition from the measured height
      row.style.transition = 'height 0.35s ease, opacity 0.25s ease, padding 0.35s ease';
      Object.assign(row.style, { height: '0px', opacity: '0', paddingTop: '0px', paddingBottom: '0px', borderWidth: '0px' });
      setTimeout(resolve, 360);
    });
  }

  function disarmPass() {
    clearTimeout(passTimer);
    passTimer = null;
    passArmed = null;
  }

  // Pass needs a second tap within a few seconds: it tells the applicant they
  // weren't picked, and can't be undone.
  function armPass(btn, creatorId) {
    disarmPass();
    passArmed = creatorId;
    const name = rowFor(creatorId)?.querySelector('h3')?.textContent.trim() || '';
    btn.classList.add('is-armed');
    btn.textContent = 'Tap again to pass';
    btn.setAttribute('aria-label', `Tap again to pass on ${name}`);
    passTimer = setTimeout(() => {
      passArmed = null;
      const current = rowFor(creatorId)?.querySelector('[data-cm="pass"]');
      if (current) {
        current.classList.remove('is-armed');
        current.textContent = 'Pass';
        current.setAttribute('aria-label', `Pass on ${name}`);
      }
    }, 3500);
  }

  async function decide(decision, creatorId) {
    if (busy || !creatorId) return;
    const app = pendingApplicants().find(a => a.creatorId === creatorId);
    if (!app) return;
    disarmPass();
    busy = true;
    setActionsDisabled(true);
    let res;
    try {
      res = await store.decideApplicant(reviewId, creatorId, decision);
    } catch (err) {
      console.error('Applicant decision failed:', err);
      busy = false;
      setActionsDisabled(false);
      toast("That didn't save. Check your connection and try again.");
      return;
    }

    if (res.status === 'CONFLICT') {
      busy = false;
      setActionsDisabled(false);
      openConflict(app, res.conflicts || []);
      return;
    }
    if (res.status !== 'SELECTED' && res.status !== 'REJECTED') {
      busy = false;
      toast(res.status === 'FULL' ? 'Every slot on this campaign is already filled.' : 'This applicant has already been decided.');
      render();
      return;
    }

    await collapse(rowFor(creatorId));
    busy = false;
    render();
    if (res.status === 'SELECTED') openMatch(app, res);
    else toast(`Passed on ${app.profile.name}.`);
  }

  // ─── Overlays ────────────────────────────────────────────────────────────

  function closeLayer() {
    if (publishing) return;
    const closingCreate = createDraft && layer.firstElementChild === createDraft;
    layer.innerHTML = '';
    main.inert = false;
    if (closingCreate) main.querySelector('[data-cm="new"]')?.focus({ preventScroll: true });
  }

  function openConflict(app, conflicts) {
    const p = app.profile;
    conflictFor = app.creatorId;
    layer.innerHTML = `
      <div class="platform-modal-backdrop active cm-overlay">
        <div class="platform-modal-window cm-dialog">
          <div class="cm-dialog-icon is-warn"><i class="ph-fill ph-calendar-x"></i></div>
          <h2 class="app-modal-title">Scheduling <em>clash</em></h2>
          <p class="cm-dialog-text">${escapeHtml(p.name)} is already booked for:</p>
          <ul class="cm-clash-list">${conflicts.map(cf => `<li><b>${escapeHtml(cf.title)}</b><span>${escapeHtml(cf.window || '')}</span></li>`).join('')}</ul>
          <p class="cm-dialog-note">Ping doesn't double-book talent, so you can't connect with them for these dates. Pass on them to keep reviewing.</p>
          <div class="cm-dialog-actions">
            <button class="btn-gold" data-cm="clash-pass">Pass on them</button>
            <button class="btn-glass" data-cm="close-layer">Go back</button>
          </div>
        </div>
      </div>`;
  }

  function openMatch(app, res) {
    const p = app.profile;
    const me = store.currentUser;
    const b = store.getBrief(reviewId);
    const filledNow = campaignStatus(b) === 'FILLED';
    if (window.confetti) window.confetti({ particleCount: 90, spread: 75, origin: { y: 0.6 }, colors: ['#E6FF1A', '#FFFFFF', '#0A0A0A'] });
    layer.innerHTML = `
      <div class="platform-modal-backdrop active cm-overlay">
        <div class="platform-modal-window cm-dialog cm-match">
          <div class="cm-match-avs">
            <img src="${escapeHtml(me.avatar)}" alt="">
            <span><i class="ph-fill ph-lightning"></i></span>
            <img src="${escapeHtml(p.avatar)}" alt="">
          </div>
          <h2 class="app-modal-title">You're <em>connected</em></h2>
          <p class="cm-dialog-text">${escapeHtml(p.name)} is in for “${escapeHtml(b.title)}”. Your chat is open, so sort out the details there.</p>
          <div class="cm-match-slots">${slotDots(b, true)}<span>${Math.min(b.slotsFilled || 0, b.slots || 1)} of ${b.slots || 1} slots filled</span></div>
          ${filledNow ? `<p class="cm-dialog-note">That was the last slot${res.auto_rejected ? `: ${res.auto_rejected} other applicant${res.auto_rejected === 1 ? ' was' : 's were'} told the campaign is filled` : ''}.</p>` : ''}
          <div class="cm-dialog-actions">
            <button class="btn-gold" data-cm="chat" data-id="${escapeHtml(p.id)}"><i class="ph-bold ph-chat-circle-text"></i> Open chat</button>
            <button class="btn-glass" data-cm="close-layer">${filledNow ? 'Done' : 'Keep reviewing'}</button>
          </div>
        </div>
      </div>`;
  }

  function openPicked(briefId) {
    const b = store.getBrief(briefId);
    const picked = store.getApplicantsForBrief(briefId).filter(a => a.status === 'SELECTED');
    layer.innerHTML = `
      <div class="platform-modal-backdrop active cm-overlay">
        <div class="platform-modal-window cm-dialog">
          <button class="platform-modal-close" data-cm="close-layer">&times;</button>
          <h2 class="app-modal-title">Connected for <em>this campaign</em></h2>
          <p class="cm-dialog-text">${escapeHtml(b.title)}</p>
          <ul class="cm-picked is-wide">${picked.map(pickedRow).join('')}</ul>
        </div>
      </div>`;
  }

  // ─── New campaign ────────────────────────────────────────────────────────

  function openCreate() {
    main.inert = true;
    if (createDraft) {
      layer.replaceChildren(createDraft);
      showCreateDetails();
      return;
    }
    const me = store.currentUser;
    const today = toDateInput(Date.now());
    const types = [...TALENT_TYPES, talentMeta('ANY')];
    layer.innerHTML = `
      <div class="platform-modal-backdrop active cm-overlay cm-create-overlay">
        <div class="platform-modal-window cm-create" role="dialog" aria-modal="true" aria-labelledby="cmCreateTitle" aria-describedby="cmCreateStep">
          <button class="platform-modal-close" data-cm="close-layer" aria-label="Close">&times;</button>
          <div class="cm-create-head">
            <div class="app-modal-icon"><i class="ph-fill ph-megaphone-simple"></i></div>
            <div>
              <h2 class="app-modal-title" id="cmCreateTitle" tabindex="-1">New <em>campaign</em></h2>
              <div class="app-modal-sub" id="cmCreateStep">1 of 2 · Campaign details</div>
            </div>
          </div>

          <form id="cmCreateForm" novalidate>
            <div class="cm-field">
              <label for="cmTitle">Campaign title</label>
              <input id="cmTitle" maxlength="140" placeholder="e.g. Monsoon menu launch reels" autocomplete="off">
              <div class="cm-err" data-err="title"></div>
            </div>

            <div class="cm-field">
              <label for="cmDesc">What it's about</label>
              <textarea id="cmDesc" rows="3" maxlength="1000" placeholder="The product or event, the vibe you want, anything talent should know…"></textarea>
              <div class="cm-err" data-err="description"></div>
            </div>

            <div class="cm-field">
              <label>Who you're looking for</label>
              <div class="cm-choice-row" role="radiogroup" aria-label="Talent type">
                ${types.map(t => `<button type="button" class="cm-choice${t.id === 'INFLUENCER' ? ' is-on' : ''}" role="radio" aria-checked="${t.id === 'INFLUENCER'}" data-talent="${t.id}"><i class="ph-fill ${t.icon}"></i>${escapeHtml(t.label)}</button>`).join('')}
              </div>
            </div>

            <div class="cm-field">
              <label for="cmDeliv">Deliverables</label>
              <input id="cmDeliv" maxlength="300" placeholder="e.g. 1 Reel + 2 Stories" autocomplete="off">
              <div class="cm-err" data-err="deliverables"></div>
            </div>

            <div class="cm-grid-2">
              <div class="cm-field">
                <label for="cmFee">Fixed fee per person</label>
                <div class="cm-inline"><span class="cm-affix">₹</span><input id="cmFee" type="number" min="1" step="1" inputmode="numeric" placeholder="5000"></div>
                <div class="cm-help">Shown upfront. Talent can't negotiate it.</div>
                <div class="cm-err" data-err="fee"></div>
              </div>
              <div class="cm-field">
                <label for="cmSlots">Slots</label>
                <div class="cm-stepper">
                  <button type="button" data-step="-1" aria-label="Fewer slots"><i class="ph-bold ph-minus"></i></button>
                  <input id="cmSlots" type="number" min="1" max="50" value="1" inputmode="numeric">
                  <button type="button" data-step="1" aria-label="More slots"><i class="ph-bold ph-plus"></i></button>
                </div>
                <div class="cm-help">How many people you'll hire.</div>
              </div>
            </div>
            <div class="cm-total" id="cmTotal"></div>

            <div class="cm-grid-2">
              <div class="cm-field">
                <label for="cmEnd">Deadline / event date</label>
                <input id="cmEnd" type="date" min="${today}">
                <div class="cm-err" data-err="endsOn"></div>
              </div>
              <div class="cm-field">
                <label for="cmStart">Starts <span class="cm-opt">(optional)</span></label>
                <input id="cmStart" type="date" min="${today}">
                <div class="cm-help">Only for multi-day campaigns.</div>
                <div class="cm-err" data-err="startsOn"></div>
              </div>
            </div>

            <div class="cm-field">
              <label for="cmLoc">Location</label>
              <div class="cm-inline">
                <input id="cmLoc" value="${escapeHtml(me.location || '')}" placeholder="City or neighbourhood" autocomplete="off">
                <button type="button" class="btn-glass cm-detect" data-cm="detect" title="Use my current location"><i class="ph-bold ph-crosshair"></i></button>
              </div>
              <div class="cm-err" data-err="location"></div>
            </div>

            <div class="cm-field">
              <label>Category <span class="cm-opt">(up to 3)</span></label>
              <div class="cm-choice-row is-small">
                ${NICHE_TAGS.map(t => `<button type="button" class="cm-choice" data-niche="${escapeHtml(t)}" aria-pressed="false">${escapeHtml(t)}</button>`).join('')}
              </div>
            </div>

            <button type="submit" class="btn-gold cm-submit">Review campaign <i class="ph-bold ph-arrow-right" aria-hidden="true"></i></button>
          </form>
          <div id="cmCreateReview" hidden></div>
        </div>
      </div>`;
    createDraft = layer.firstElementChild;
    showCreateDetails();
  }

  function showCreateStep(reviewing) {
    layer.querySelector('#cmCreateForm').hidden = reviewing;
    layer.querySelector('#cmCreateReview').hidden = !reviewing;
    layer.querySelector('#cmCreateStep').textContent = reviewing ? '2 of 2 · Review & publish' : '1 of 2 · Campaign details';
    const dialog = layer.querySelector('.cm-create');
    dialog.scrollTop = 0;
    layer.querySelector('#cmCreateTitle').focus({ preventScroll: true });
  }

  function showCreateDetails() {
    showCreateStep(false);
    updateTotal();
  }

  function updateTotal() {
    const fee = Number(layer.querySelector('#cmFee')?.value) || 0;
    const slots = Math.max(1, Number(layer.querySelector('#cmSlots')?.value) || 1);
    const total = layer.querySelector('#cmTotal');
    if (!total) return;
    total.innerHTML = fee > 0
      ? `<i class="ph-bold ph-wallet"></i> ${formatINR(fee)} × ${slots} = <b>${formatINR(fee * slots)}</b> if every slot is filled`
      : '<i class="ph-bold ph-wallet"></i> Set a fee to see the total.';
  }

  function setErr(key, text) {
    const el = layer.querySelector(`[data-err="${key}"]`);
    if (el) el.textContent = text || '';
  }

  function readCreateData() {
    const v = (id) => (layer.querySelector(`#${id}`)?.value || '').trim();
    const data = {
      title: v('cmTitle'),
      description: v('cmDesc'),
      deliverables: v('cmDeliv'),
      fee: Number(v('cmFee')),
      slots: Math.max(1, Math.min(50, parseInt(v('cmSlots'), 10) || 1)),
      endsOn: v('cmEnd'),
      startsOn: v('cmStart'),
      location: v('cmLoc'),
      talentType: layer.querySelector('[data-talent].is-on')?.getAttribute('data-talent') || 'ANY',
      tags: [...layer.querySelectorAll('[data-niche].is-on')].map(el => el.getAttribute('data-niche'))
    };
    const today = toDateInput(Date.now());
    const errors = {
      title: data.title ? '' : 'Give the campaign a title.',
      description: data.description ? '' : 'Tell talent what it\'s about.',
      deliverables: data.deliverables ? '' : 'What should they deliver? e.g. 1 Reel + 2 Stories',
      fee: Number.isSafeInteger(data.fee) && data.fee >= 1 ? '' : 'Set a whole-rupee fee of at least ₹1 per person.',
      endsOn: !data.endsOn ? 'Pick the deadline or event date.' : data.endsOn < today ? 'That date has passed.' : '',
      startsOn: data.startsOn && data.endsOn && data.startsOn > data.endsOn ? 'The start must be on or before the deadline.' : '',
      location: data.location ? '' : 'Where is it? This decides who sees it first.'
    };
    Object.entries(errors).forEach(([k, t]) => setErr(k, t));
    const firstBad = Object.keys(errors).find(k => errors[k]);
    if (firstBad) {
      showCreateDetails();
      const field = layer.querySelector(`[data-err="${firstBad}"]`)?.closest('.cm-field');
      field?.querySelector('input, textarea')?.focus();
      return null;
    }
    return data;
  }

  function openCreateReview() {
    const data = readCreateData();
    if (!data) return;
    const dates = formatWindow({ startsOn: dateOnlyMs(data.startsOn), endsOn: dateOnlyMs(data.endsOn) });
    layer.querySelector('#cmCreateReview').innerHTML = `
      <form id="cmPublishForm">
        <div class="cm-create-review-summary">
          <h3>${escapeHtml(data.title)}</h3>
          <p class="cm-create-review-description">${escapeHtml(data.description)}</p>
          <dl class="cm-create-review-facts">
            <div><dt>Deliverables</dt><dd>${escapeHtml(data.deliverables)}</dd></div>
            <div><dt>Who can apply</dt><dd>${escapeHtml(talentMeta(data.talentType).label)}</dd></div>
            <div><dt>Dates</dt><dd>${escapeHtml(dates)}</dd></div>
            <div><dt>Location</dt><dd>${escapeHtml(data.location)}</dd></div>
            ${data.tags.length ? `<div><dt>Categories</dt><dd>${escapeHtml(data.tags.join(', '))}</dd></div>` : ''}
          </dl>
        </div>
        <div class="cm-total"><span>${formatINR(data.fee)} per person × ${data.slots} ${data.slots === 1 ? 'slot' : 'slots'}</span><b>${formatINR(data.fee * data.slots)} total</b></div>
        <p class="cm-create-publish-note">Once published, eligible talent can see the brief and apply.</p>
        <p id="cmPublishError" class="cm-err" role="alert"></p>
        <div class="cm-create-review-actions">
          <button type="button" class="btn-glass" data-cm="edit-draft">Edit details</button>
          <button type="submit" class="btn-gold cm-submit">Publish campaign</button>
        </div>
      </form>`;
    showCreateStep(true);
  }

  async function publishCreate(form) {
    if (publishing || form.closest('[hidden]')) return;
    const data = readCreateData();
    if (!data) return;
    const btn = form.querySelector('.cm-submit');
    const error = form.querySelector('#cmPublishError');
    publishing = true;
    error.textContent = '';
    btn.disabled = true;
    form.querySelector('[data-cm="edit-draft"]').disabled = true;
    btn.textContent = 'Publishing…';
    let campaign;
    try {
      campaign = await store.createBrief(data);
    } catch (err) {
      console.error('createBrief failed:', err);
      if (form.isConnected) {
        btn.disabled = false;
        form.querySelector('[data-cm="edit-draft"]').disabled = false;
        btn.textContent = 'Publish campaign';
        error.textContent = "Couldn't publish the campaign. Your draft is still here. Try again.";
      }
      return;
    } finally {
      publishing = false;
    }
    createDraft = null;
    if (!layer.isConnected) return;
    closeLayer();
    reviewId = campaign.id;
    mode = 'review';
    render();
    main.querySelector('.cm-review-title')?.focus();
    toast('Campaign published. Talent can apply now.');
  }

  async function detect(btn) {
    const input = layer.querySelector('#cmLoc');
    const initialLocation = input.value;
    const canUpdate = () => input.isConnected && !input.closest('[hidden]') && input.value === initialLocation;
    btn.disabled = true;
    try {
      const { label } = await detectLocation();
      if (!canUpdate()) return;
      input.value = label;
      setErr('location', '');
    } catch (err) {
      if (canUpdate()) setErr('location', err.message);
    } finally {
      btn.disabled = false;
    }
  }

  // ─── Events ──────────────────────────────────────────────────────────────

  function onClick(e) {
    if (publishing) return;
    const el = e.target.closest('[data-cm], [data-talent], [data-niche], [data-step]');
    if (!el) return;
    if (el.hasAttribute('data-talent')) {
      layer.querySelectorAll('[data-talent]').forEach(b => { b.classList.toggle('is-on', b === el); b.setAttribute('aria-checked', String(b === el)); });
      return;
    }
    if (el.hasAttribute('data-niche')) {
      const on = !el.classList.contains('is-on');
      if (on && layer.querySelectorAll('[data-niche].is-on').length >= 3) { toast('Pick up to 3 categories.'); return; }
      el.classList.toggle('is-on', on);
      el.setAttribute('aria-pressed', String(on));
      return;
    }
    if (el.hasAttribute('data-step')) {
      const input = layer.querySelector('#cmSlots');
      input.value = Math.max(1, Math.min(50, (parseInt(input.value, 10) || 1) + Number(el.getAttribute('data-step'))));
      updateTotal();
      return;
    }
    const action = el.getAttribute('data-cm');
    const id = el.getAttribute('data-id');
    if (action === 'new') openCreate();
    else if (action === 'edit-draft') showCreateDetails();
    else if (action === 'review') { mode = 'review'; reviewId = id; closeLayer(); render(); window.scrollTo({ top: 0 }); }
    else if (action === 'back') { mode = 'list'; reviewId = null; closeLayer(); render(); }
    else if (action === 'picked') openPicked(id);
    else if (action === 'connect') decide('SELECT', id);
    else if (action === 'pass') { if (passArmed === id) decide('REJECT', id); else armPass(el, id); }
    else if (action === 'clash-pass') { const who = conflictFor; closeLayer(); decide('REJECT', who); }
    else if (action === 'close-layer') closeLayer();
    else if (action === 'chat') { closeLayer(); onOpenChat && onOpenChat(id); }
    else if (action === 'chats') onOpenChat && onOpenChat(null);
    else if (action === 'detect') detect(el);
  }

  function onInput(e) {
    if (e.target.id === 'cmFee' || e.target.id === 'cmSlots') updateTotal();
    if (e.target.closest('.cm-field')) {
      const err = e.target.closest('.cm-field').querySelector('.cm-err');
      if (err) err.textContent = '';
    }
  }

  function onSubmit(e) {
    if (e.target.id === 'cmCreateForm') {
      e.preventDefault();
      if (publishing || e.target.hidden) return;
      openCreateReview();
    } else if (e.target.id === 'cmPublishForm') {
      e.preventDefault();
      publishCreate(e.target);
    }
  }

  function onKeydown(e) {
    if (e.key === 'Escape' && layer.querySelector('.cm-create-overlay') && !publishing) closeLayer();
  }

  container.addEventListener('click', onClick);
  container.addEventListener('input', onInput);
  container.addEventListener('submit', onSubmit);
  container.addEventListener('keydown', onKeydown);

  function render() {
    if (mode === 'review') renderReview();
    else renderList();
  }

  render();

  // New applicants and decisions arrive live. Don't redraw while a decision
  // is being saved; the decision flow redraws itself when it's done.
  const unsubscribe = store.subscribe(() => {
    if (!busy && !publishing) render();
  });

  return () => {
    unsubscribe();
    container.removeEventListener('click', onClick);
    container.removeEventListener('input', onInput);
    container.removeEventListener('submit', onSubmit);
    container.removeEventListener('keydown', onKeydown);
    disarmPass();
  };
}
