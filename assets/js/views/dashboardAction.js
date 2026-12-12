import { escapeHtml } from '../domUtils.js';

export function dashboardAction({ icon, title, detail, label, attributes }) {
  return `
    <section class="dashboard-action" aria-label="Suggested next step">
      <i class="ph-fill ${icon} dashboard-action-icon" aria-hidden="true"></i>
      <div class="dashboard-action-copy">
        <h2>${escapeHtml(title)}</h2>
        <p>${escapeHtml(detail)}</p>
      </div>
      <button type="button" class="btn-gold" ${attributes}>
        ${escapeHtml(label)} <i class="ph-bold ph-arrow-right" aria-hidden="true"></i>
      </button>
    </section>`;
}
