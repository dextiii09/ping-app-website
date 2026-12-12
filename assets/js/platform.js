// Ping Platform — Master Application Controller
import { store } from './state.js';
import { renderCampaignsPlatform } from './views/campaignsPlatform.js';
import { renderOpportunitiesPlatform } from './views/opportunitiesPlatform.js';
import { renderApplicationsPlatform } from './views/applicationsPlatform.js';
import { renderDealRoomPlatform } from './views/dealRoomPlatform.js';
import { renderMediaKitPlatform } from './views/mediaKitPlatform.js';
import { renderOpsPlatform } from './views/opsPlatform.js';
import { escapeHtml } from './domUtils.js';
import { initCustomSelects } from './customSelect.js';

class PingPlatform {
  constructor() {
    // Brands: 'campaigns' | 'dealroom' | 'mediakit'
    // Talent: 'discover' | 'applications' | 'dealroom' | 'mediakit'
    // Admin:  'ops'
    this.currentView = null;
    this.activeDealId = null;
    this.activeBriefId = null;
    this.viewportEl = document.getElementById('platformViewport');
    this.headerEl = document.getElementById('platformHeader');
    this.toastEl = document.getElementById('platformToast');
    this.toastTimeout = null;
    this.isNotifsOpen = false;
    this.isSettingsOpen = false;
    // A render*Platform function may return a cleanup callback (e.g. to
    // unsubscribe a live Supabase listener); switchView calls it before
    // mounting the next view so listeners don't pile up across navigation.
    this.currentViewCleanup = null;
  }

  // Where each role lands: brands on their campaigns, talent on open briefs,
  // the admin on Operations (oversight, not dealmaking).
  homeView(role = store.currentUser.role) {
    if (role === 'ADMIN') return 'ops';
    return role === 'BUSINESS' ? 'campaigns' : 'discover';
  }

  // After an update refresh (updater.js), reopen the screen the member was
  // on. switchView's role guard still decides what they may see.
  resumeView() {
    try {
      const view = sessionStorage.getItem('ping_resume_view');
      sessionStorage.removeItem('ping_resume_view');
      return view || null;
    } catch (err) {
      return null;
    }
  }

  init() {
    this.currentView = this.resumeView() || this.homeView();

    this.renderHeader();
    this.renderModals();
    this.switchView(this.currentView);

    // Reactive store updates
    store.subscribe(() => {
      this.renderHeader();
    });

    // A click anywhere outside the notifications panel closes it. Added once
    // here, since the header is redrawn on every store update.
    document.addEventListener('click', (e) => {
      const flyout = this.headerEl && this.headerEl.querySelector('#platformNotifsFlyout');
      if (!flyout || flyout.contains(e.target) || e.target.closest('#btnOpenNotifsDrawer')) return;
      this.isNotifsOpen = false;
      flyout.classList.remove('active');
    });

    this.checkBroadcasts();
  }

  showToast(message) {
    if (!this.toastEl) return;
    this.toastEl.querySelector('.toast-content').textContent = message;
    this.toastEl.classList.add('visible');

    if (this.toastTimeout) clearTimeout(this.toastTimeout);
    this.toastTimeout = setTimeout(() => {
      this.toastEl.classList.remove('visible');
    }, 3200);
  }

  // Maps a real notification's `type` to a bell icon.
  notificationIcon(type) {
    if (type === 'match') return 'ph-lightning';
    if (type === 'message') return 'ph-chat-circle-text';
    if (type === 'tip') return 'ph-sparkle';
    if (type === 'announcement') return 'ph-megaphone';
    if (type === 'system') return 'ph-briefcase'; // campaign updates
    return 'ph-bell';
  }

  formatRelativeTime(timestamp) {
    if (!timestamp) return '';
    const diffMs = Date.now() - timestamp;
    const mins = Math.floor(diffMs / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  }

  renderHeader() {
    if (!this.headerEl) return;
    const user = store.currentUser;
    const matches = store.getMatchesForCurrentUser();
    const pendingVerifications = store.users.filter(u => !u.isDemo && u.verificationStatus === 'PENDING').length;
    const toReview = user.role === 'BUSINESS' ? store.pendingApplicantsCount() : 0;
    const notifications = store.notifications || [];
    const unreadCount = notifications.filter(n => !n.read).length;
    const blockedUsers = store.getBlockedUsers ? store.getBlockedUsers() : [];

    this.headerEl.innerHTML = `
      <div class="platform-brand" id="btnBrandLogoHome">
        <svg class="platform-brand-mark" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="18" fill="#E6FF1A"/><path d="M37 7 15 36h15l-4 21 23-31H34l3-19Z" fill="#0A0A0A"/></svg>
        <span class="platform-brand-text">Ping</span>
        <span class="platform-brand-badge">${user.role === 'INFLUENCER' ? 'Creator' : user.role === 'BUSINESS' ? 'Brand' : 'Operations'}</span>
      </div>

      <!-- Segmented Navigation Pills - deliberately different per role:
           Admin only gets Operations (oversight, not dealmaking); Business
           and Creator get the marketplace tabs, never Operations. -->
      <nav class="platform-nav" aria-label="Ping workspace">
        ${user.role === 'ADMIN' ? `
          <button class="nav-pill-btn ${this.currentView === 'ops' ? 'active' : ''}" data-view="ops" title="Operations">
            <i class="ph-fill ph-shield-star"></i>
            <span>Operations</span>
            ${pendingVerifications > 0 ? `<span class="nav-badge">${pendingVerifications}</span>` : ''}
          </button>
        ` : user.role === 'BUSINESS' ? `
          <button class="nav-pill-btn ${this.currentView === 'campaigns' ? 'active' : ''}" data-view="campaigns" title="Campaigns">
            <i class="ph-fill ph-megaphone-simple"></i>
            <span>Campaigns</span>
            ${toReview > 0 ? `<span class="nav-badge">${toReview}</span>` : ''}
          </button>

          <button class="nav-pill-btn ${this.currentView === 'dealroom' ? 'active' : ''}" data-view="dealroom" title="Deal Room">
            <i class="ph-fill ph-handshake"></i>
            <span>Deal Room</span>
            ${matches.length > 0 ? `<span class="nav-badge">${matches.length}</span>` : ''}
          </button>

          <button class="nav-pill-btn ${this.currentView === 'mediakit' ? 'active' : ''}" data-view="mediakit" title="Profile">
            <i class="ph-fill ph-storefront"></i>
            <span>Profile</span>
          </button>
        ` : `
          <button class="nav-pill-btn ${this.currentView === 'discover' ? 'active' : ''}" data-view="discover" title="Discover briefs">
            <i class="ph-fill ph-compass"></i>
            <span>Discover</span>
          </button>

          <button class="nav-pill-btn ${this.currentView === 'applications' ? 'active' : ''}" data-view="applications" title="My applications">
            <i class="ph-fill ph-paper-plane-tilt"></i>
            <span>Applications</span>
          </button>

          <button class="nav-pill-btn ${this.currentView === 'dealroom' ? 'active' : ''}" data-view="dealroom" title="Deal Room">
            <i class="ph-fill ph-handshake"></i>
            <span>Deal Room</span>
            ${matches.length > 0 ? `<span class="nav-badge">${matches.length}</span>` : ''}
          </button>

          <button class="nav-pill-btn ${this.currentView === 'mediakit' ? 'active' : ''}" data-view="mediakit" title="Media Kit">
            <i class="ph-fill ph-user-circle"></i>
            <span>Media Kit</span>
          </button>
        `}
      </nav>

      <!-- Right Controls: Notifications & Settings -->
      <div class="platform-header-right">
        <!-- Activity Bell -->
        <button class="header-icon-btn" id="btnOpenNotifsDrawer" title="Notifications">
          <i class="ph-fill ph-bell"></i>
          ${unreadCount > 0 ? `<span class="nav-badge" style="position:absolute; top:-4px; right:-4px;">${unreadCount}</span>` : ''}
        </button>

        <!-- Settings Gear -->
        <button class="header-icon-btn" id="btnOpenPlatformSettings" title="Platform & AI Settings">
          <i class="ph-fill ph-gear"></i>
        </button>

        <!-- Avatar -->
        <div class="header-avatar-btn" id="btnHeaderAvatarClick" title="View Media Kit">
          <img src="${escapeHtml(user.avatar)}" alt="${escapeHtml(user.name)}">
        </div>

        ${store.isRealAccount ? `
          <button class="header-icon-btn" id="btnLogoutAccount" title="Log Out">
            <i class="ph-fill ph-sign-out"></i>
          </button>
        ` : ''}

        <!-- Notifications Flyout -->
        <div class="notifications-dropdown ${this.isNotifsOpen ? 'active' : ''}" id="platformNotifsFlyout">
          <div class="notif-header">
            <span>Notifications</span>
            <span style="font-size:11px; color:var(--text-dim);">${notifications.length ? `${notifications.length} recent` : ''}</span>
          </div>
          <div class="notif-list">
            ${notifications.length === 0 ? `
              <p class="notif-empty">You’re all caught up.</p>
            ` : notifications.map(n => `
              <${n.type === 'announcement' ? 'div' : 'button type="button"'} class="notif-item ${n.read ? '' : 'notif-unread'}"${n.type === 'announcement' ? '' : ` data-notif-type="${escapeHtml(n.type)}"`}>
                <span class="notif-icon notif-icon-match"><i class="ph-fill ${this.notificationIcon(n.type)}" aria-hidden="true"></i></span>
                <span class="notif-body">
                  <strong class="notif-title">
                    ${!n.read ? '<span class="notif-unread-dot"></span>' : ''}${escapeHtml(n.title)}
                  </strong>
                  <span>${escapeHtml(n.text)}</span>
                  <time>${this.formatRelativeTime(n.timestamp)}</time>
                </span>
              </${n.type === 'announcement' ? 'div' : 'button'}>
            `).join('')}
          </div>
        </div>
      </div>
    `;

    initCustomSelects(this.headerEl);
    this.bindHeaderEvents();
  }

  bindHeaderEvents() {
    // Nav pill clicks
    this.headerEl.querySelectorAll('.nav-pill-btn').forEach(btn => {
      if (btn.classList.contains('active')) btn.setAttribute('aria-current', 'page');
      btn.onclick = () => {
        const view = btn.getAttribute('data-view');
        this.switchView(view);
      };
    });

    // Logo click -> explore
    const logo = this.headerEl.querySelector('#btnBrandLogoHome');
    if (logo) logo.onclick = () => this.switchView(this.homeView());

    // Notifications flyout
    const btnNotifs = this.headerEl.querySelector('#btnOpenNotifsDrawer');
    const flyout = this.headerEl.querySelector('#platformNotifsFlyout');
    if (btnNotifs && flyout) {
      btnNotifs.setAttribute('aria-controls', flyout.id);
      btnNotifs.setAttribute('aria-expanded', String(this.isNotifsOpen));
      btnNotifs.onclick = (e) => {
        e.stopPropagation();
        this.isNotifsOpen = !this.isNotifsOpen;
        flyout.classList.toggle('active', this.isNotifsOpen);
        btnNotifs.setAttribute('aria-expanded', String(this.isNotifsOpen));
        // Clears the unread badge the moment the panel is opened, same as
        // most real notification centers - it's a real database write for
        // real accounts (see notificationService.js), not just a local reset.
        if (this.isNotifsOpen) store.markNotificationsRead();
      };
    }

    this.headerEl.querySelectorAll('[data-notif-type]').forEach(item => {
      item.onclick = () => {
        this.isNotifsOpen = false;
        flyout.classList.remove('active');
        btnNotifs.setAttribute('aria-expanded', 'false');
        // Notifications don't carry an id to deep-link to. Matches and
        // messages are Deal Room activity; campaign updates (new applicant,
        // not selected, campaign filled) belong to the campaign screens.
        const type = item.getAttribute('data-notif-type');
        const role = store.currentUser.role;
        const campaignHome = role === 'BUSINESS' ? 'campaigns' : 'applications';
        this.switchView(type === 'system' ? campaignHome : 'dealroom');
      };
    });

    // Settings Modal
    const btnSettings = this.headerEl.querySelector('#btnOpenPlatformSettings');
    const modalSettings = document.getElementById('modalPlatformSettings');
    if (btnSettings && modalSettings) {
      btnSettings.onclick = () => {
        this.isSettingsOpen = true;
        modalSettings.classList.add('active');
      };
    }

    // Avatar -> Media Kit
    const avatar = this.headerEl.querySelector('#btnHeaderAvatarClick');
    if (avatar) {
      // Admin has no Media Kit tab (see renderHeader) - keep them on Operations.
      avatar.onclick = () => this.switchView(store.currentUser.role === 'ADMIN' ? 'ops' : 'mediakit');
    }

    // Log Out (real accounts only)
    const btnLogout = this.headerEl.querySelector('#btnLogoutAccount');
    if (btnLogout) {
      btnLogout.onclick = async () => {
        // Unsaved media kit changes: ask first, then let the page go quietly.
        const canLeave = this.currentViewCleanup && this.currentViewCleanup.canLeave;
        if (canLeave && !canLeave()) return;
        if (this.currentViewCleanup) { this.currentViewCleanup(); this.currentViewCleanup = null; }
        const { logOut } = await import('./authService.js');
        await logOut();
        localStorage.removeItem('ping_platform_state_v1');
        window.location.reload();
      };
    }
  }

  renderModals() {
    let container = document.getElementById('platformGlobalModals');
    if (!container) {
      container = document.createElement('div');
      container.id = 'platformGlobalModals';
      document.body.appendChild(container);
    }

    const user = store.currentUser;
    const blockedUsers = store.getBlockedUsers ? store.getBlockedUsers() : [];

    container.innerHTML = `
      <!-- Platform Settings Modal -->
      <div class="platform-modal-backdrop ${this.isSettingsOpen ? 'active' : ''}" id="modalPlatformSettings">
        <div class="platform-modal-window settings-window" role="dialog" aria-modal="true" aria-labelledby="settingsTitle">
          <button class="platform-modal-close" id="closeSettingsModal" aria-label="Close settings">&times;</button>

          <div style="display:flex; align-items:center; gap:12px; margin-bottom:24px;">
            <div class="platform-brand-icon"><i class="ph-fill ph-gear"></i></div>
            <h2 class="app-modal-title" id="settingsTitle">Settings</h2>
          </div>

          <!-- Account -->
          <section class="settings-group" aria-label="Account">
            <h3>Account</h3>
            <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:${store.isRealAccount ? '14px' : '0'};">
              <div>
                <div style="font-size:13.5px; color:#fff; font-weight:600;">${escapeHtml(user.email || 'Demo Account')}</div>
                <div style="font-size:11.5px; color:var(--text-dim); margin-top:2px;">Signed in as ${escapeHtml(user.role === 'INFLUENCER' ? 'Creator' : user.role === 'BUSINESS' ? 'Brand' : 'Admin')}</div>
              </div>
            </div>
            ${store.isRealAccount ? `
              <button class="btn-glass" id="btnSendPasswordReset">
                <i class="ph-fill ph-lock-key"></i> Email a password reset link
              </button>
              <div class="auth-captcha" id="settingsCaptcha" aria-live="polite"></div>
            ` : ''}
          </section>

          ${store.isRealAccount ? `
            <section class="settings-group" aria-label="Notifications">
              <h3>Notifications</h3>
              <label class="settings-toggle">
                <span>Email me about new connections, messages and applications</span>
                <input type="checkbox" id="toggleEmailNotifs" ${user.settings?.emailNotifications === false ? '' : 'checked'}>
              </label>
            </section>
          ` : ''}

          <!-- Privacy & Safety -->
          <section class="settings-group" aria-label="Privacy and safety">
            <h3>Blocked accounts</h3>
            ${blockedUsers.length === 0 ? `
              <p>You haven’t blocked anyone. You can block an account from its Deal Room conversation.</p>
            ` : `
              <div style="display:flex; flex-direction:column; gap:10px;">
                ${blockedUsers.map(u => `
                  <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; background:rgba(255,255,255,0.03); border:1px solid var(--border-subtle); border-radius:var(--radius-sm); padding:8px 12px;">
                    <div style="display:flex; align-items:center; gap:10px; min-width:0;">
                      <img src="${escapeHtml(u.avatar)}" alt="${escapeHtml(u.name)}" style="width:32px; height:32px; border-radius:999px; object-fit:cover; flex-shrink:0;">
                      <div style="font-size:13px; color:#fff; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(u.name)}</div>
                    </div>
                    <button class="btn-glass btn-unblock-user" data-id="${escapeHtml(u.id)}" style="padding:5px 12px; font-size:11.5px; flex-shrink:0;">Unblock</button>
                  </div>
                `).join('')}
              </div>
            `}
          </section>

          <!-- AI Features -->
          ${user.role !== 'ADMIN' ? `
            <section class="settings-group" aria-label="Ping AI">
              <h3>Ping AI</h3>
              <p>Draft a bio in ${user.role === 'BUSINESS' ? 'Profile' : 'Media Kit'} or use suggested replies in Deal Room.</p>
            </section>
          ` : ''}

          <!-- Advanced -->
          <section class="settings-group" aria-label="Troubleshooting">
            <h3>Troubleshooting</h3>
            <button class="btn-glass" id="btnPurgePlatformCache">
              Clear local cache
            </button>
          </section>
        </div>
      </div>
    `;

    initCustomSelects(container);
    this.bindModalEvents();
  }

  bindModalEvents() {
    // Settings
    const modalSet = document.getElementById('modalPlatformSettings');
    const closeSet = document.getElementById('closeSettingsModal');
    const btnPurge = document.getElementById('btnPurgePlatformCache');

    if (closeSet && modalSet) {
      closeSet.onclick = () => {
        this.isSettingsOpen = false;
        modalSet.classList.remove('active');
      };
    }
    if (btnPurge) {
      btnPurge.onclick = () => {
        if (store.isRealAccount) {
          // Signed in: store.resetAll() would swap this account for the demo
          // seed user. Drop the cached data and reload instead - the session
          // survives and everything real is fetched fresh.
          if (confirm("Clear Ping's cached data in this browser? You'll stay signed in.")) {
            localStorage.removeItem('ping_platform_state_v1');
            window.location.reload();
          }
          return;
        }
        if (confirm('Clear local cache and restore pristine seed data?')) {
          store.resetAll();
          this.isSettingsOpen = false;
          modalSet.classList.remove('active');
          this.showToast('Cache cleared! ⚡');
          this.switchView(this.homeView());
        }
      };
    }

    const toggleEmailNotifs = document.getElementById('toggleEmailNotifs');
    if (toggleEmailNotifs) {
      toggleEmailNotifs.onchange = async () => {
        const on = toggleEmailNotifs.checked;
        toggleEmailNotifs.disabled = true;
        try {
          await store.updateCurrentUserProfile({
            settings: { ...(store.currentUser.settings || {}), emailNotifications: on }
          });
          this.showToast(on ? 'Email notifications on' : 'Email notifications off');
        } catch (err) {
          console.error('Email notification setting failed:', err);
          toggleEmailNotifs.checked = !on;
          this.showToast("Couldn't update that setting. Please try again.");
        } finally {
          toggleEmailNotifs.disabled = false;
        }
      };
    }

    const btnPasswordReset = document.getElementById('btnSendPasswordReset');
    if (btnPasswordReset) {
      btnPasswordReset.onclick = async () => {
        if (!store.currentUser.email) return;
        btnPasswordReset.disabled = true;
        try {
          const { resetPassword } = await import('./authService.js');
          const { getCaptchaToken } = await import('./captcha.js');
          const token = await getCaptchaToken(document.getElementById('settingsCaptcha'));
          await resetPassword(store.currentUser.email, token);
          this.showToast(`Password reset email sent to ${store.currentUser.email}`);
        } catch (err) {
          console.error('Password reset failed:', err);
          this.showToast('Could not send reset email — please try again.');
        } finally {
          btnPasswordReset.disabled = false;
        }
      };
    }

    document.querySelectorAll('.btn-unblock-user').forEach(btn => {
      btn.onclick = async () => {
        const id = btn.getAttribute('data-id');
        try {
          await store.unblockUser(id);
          this.showToast('Member unblocked.');
          this.renderModals();
        } catch (err) {
          console.error('Unblock failed:', err);
          this.showToast('Could not unblock — please try again.');
        }
      };
    });
  }

  switchView(view, payload = null) {
    // A screen with unsaved changes (the media kit) may ask to stay.
    const canLeave = this.currentViewCleanup && this.currentViewCleanup.canLeave;
    if (canLeave && !canLeave()) return;
    if (this.currentViewCleanup) {
      this.currentViewCleanup();
      this.currentViewCleanup = null;
    }

    // Hard guard, not just hidden nav buttons: Admin only ever sees
    // Operations; Business/Creator never see it, regardless of how
    // switchView was reached (stale state, direct call, etc.).
    const role = store.currentUser.role;
    // Old names from before the campaign flow replaced Explore & Match.
    if (view === 'explore' || view === 'briefs') view = this.homeView(role);
    const allowed = role === 'ADMIN' ? ['ops']
      : role === 'BUSINESS' ? ['campaigns', 'dealroom', 'mediakit']
        : ['discover', 'applications', 'dealroom', 'mediakit'];
    if (!allowed.includes(view)) view = this.homeView(role);

    this.currentView = view;
    if (view === 'dealroom' && payload) {
      this.activeDealId = payload;
    }
    if ((view === 'campaigns' || view === 'discover') && payload) {
      this.activeBriefId = payload;
    }

    this.renderHeader();

    if (!this.viewportEl) return;
    this.viewportEl.innerHTML = '';
    // A new id for every screen shown. A view whose background work (an
    // upload, a save) finishes after the member has moved on checks this
    // before redrawing, so it never paints over the screen they're on now.
    this.mountSeq = (this.mountSeq || 0) + 1;
    this.viewportEl.dataset.mount = String(this.mountSeq);
    window.scrollTo({ top: 0, behavior: 'smooth' });

    switch (view) {
      case 'campaigns':
        this.currentViewCleanup = renderCampaignsPlatform(this.viewportEl, {
          onShowToast: (msg) => this.showToast(msg),
          onOpenChat: (id) => this.switchView('dealroom', id),
          focusBriefId: this.activeBriefId
        });
        this.activeBriefId = null;
        break;

      case 'discover':
        this.currentViewCleanup = renderOpportunitiesPlatform(this.viewportEl, {
          onShowToast: (msg) => this.showToast(msg),
          onOpenChat: (id) => this.switchView('dealroom', id),
          onNavigate: (v, target) => this.switchView(v, target),
          focusBriefId: this.activeBriefId
        });
        this.activeBriefId = null;
        break;

      case 'applications':
        this.currentViewCleanup = renderApplicationsPlatform(this.viewportEl, {
          focusBriefId: payload,
          onOpenChat: (id) => this.switchView('dealroom', id),
          onNavigate: (v, payload) => this.switchView(v, payload)
        });
        break;

      case 'dealroom':
        this.currentViewCleanup = renderDealRoomPlatform(this.viewportEl, this.activeDealId, (msg) => this.showToast(msg));
        this.activeDealId = null;
        break;

      case 'mediakit':
        this.currentViewCleanup = renderMediaKitPlatform(this.viewportEl, (msg) => this.showToast(msg), payload);
        break;

      case 'ops':
        this.currentViewCleanup = renderOpsPlatform(this.viewportEl, (msg) => this.showToast(msg));
        break;

      default:
        this.switchView(this.homeView(role));
        break;
    }
  }

  // Demo sessions only: real announcements arrive in the notifications bell.
  checkBroadcasts() {
    if (store.isRealAccount) return;
    const bcasts = store.broadcasts || [];
    if (bcasts.length > 0) {
      const top = bcasts[0];
      const key = `seen_platform_bcast_${top.id}`;
      if (!sessionStorage.getItem(key)) {
        setTimeout(() => {
          this.showToast(`📢 ${top.title}`);
          sessionStorage.setItem(key, 'true');
        }, 1200);
      }
    }
  }
}

export const platform = new PingPlatform();
