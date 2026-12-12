import { getTodayVN } from './timezone.js';

const SNOWFLAKE_COUNT = 35;

/**
 * Chỉ bật trang trí Noel từ 13/12 đến hết 26/12 (qua ngày Noel) theo múi giờ Asia/Ho_Chi_Minh.
 */
export function isNoelSeasonVN() {
  const [, monthStr, dayStr] = getTodayVN().split('-');
  const month = Number(monthStr);
  const day = Number(dayStr);
  return month === 12 && day >= 13 && day <= 26;
}

export function createCardSnowflakeSvg() {
  const wrap = document.createElement('span');
  wrap.className = 'noel-card-snowflake';
  wrap.setAttribute('aria-hidden', 'true');
  wrap.innerHTML = `
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
      <path d="M12 2v20M2 12h20M4.9 4.9l14.2 14.2M19.1 4.9L4.9 19.1" />
      <path d="M10 4l2 2 2-2M10 20l2-2 2 2M4 10l2 2-2 2M20 10l-2 2 2 2" />
    </svg>
  `;
  return wrap;
}

export function createCardHollySvg() {
  const wrap = document.createElement('span');
  wrap.className = 'noel-card-holly';
  wrap.setAttribute('aria-hidden', 'true');
  wrap.innerHTML = `
    <svg viewBox="0 0 28 20" width="20" height="14" fill="none">
      <path d="M14 11C10 6 4 6 2 10c2 2 4 4 7 4 2 0 4-1 5-3z" fill="#15803d" />
      <path d="M14 11c4-5 10-5 12-1-2 2-4 4-7 4-2 0-4-1-5-3z" fill="#16a34a" />
      <circle cx="14" cy="11" r="2.3" fill="#dc2626" />
      <circle cx="11.6" cy="13.2" r="2.1" fill="#ef4444" />
      <circle cx="16.4" cy="13.2" r="2.1" fill="#b91c1c" />
    </svg>
  `;
  return wrap;
}

function buildHeaderGarland() {
  const header = document.querySelector('.app-header');
  if (!header || document.getElementById('noel-garland')) return;

  const garland = document.createElement('div');
  garland.id = 'noel-garland';
  garland.className = 'noel-garland';
  garland.setAttribute('aria-hidden', 'true');

  garland.innerHTML = `
    <svg viewBox="0 0 1200 44" preserveAspectRatio="none" class="noel-garland-svg">
      <path d="M0,4 Q150,22 300,6 T600,8 T900,6 T1200,4" fill="none" stroke="#166534" stroke-width="5" stroke-linecap="round" />
      <path d="M0,7 Q150,25 300,9 T600,11 T900,9 T1200,7" fill="none" stroke="#15803d" stroke-width="3" stroke-dasharray="6 5" />
      <g class="noel-bauble noel-bauble-1" style="transform-origin: 95px 10px">
        <line x1="95" y1="10" x2="95" y2="21" stroke="#ca8a04" stroke-width="1.4" />
        <circle cx="95" cy="27" r="6.5" fill="#dc2626" />
        <circle cx="93" cy="25" r="1.8" fill="#fca5a5" opacity="0.7" />
      </g>
      <g class="noel-bauble noel-bauble-2" style="transform-origin: 235px 11px">
        <line x1="235" y1="11" x2="235" y2="22" stroke="#ca8a04" stroke-width="1.4" />
        <circle cx="235" cy="28" r="6" fill="#f59e0b" />
        <circle cx="233" cy="26" r="1.6" fill="#fef3c7" opacity="0.8" />
      </g>
      <g class="noel-bauble noel-bauble-3" style="transform-origin: 385px 11px">
        <line x1="385" y1="11" x2="385" y2="22" stroke="#ca8a04" stroke-width="1.4" />
        <circle cx="385" cy="28" r="6.5" fill="#2563eb" />
        <circle cx="383" cy="26" r="1.8" fill="#bfdbfe" opacity="0.75" />
      </g>
      <g class="noel-bauble noel-bauble-1" style="transform-origin: 545px 10px">
        <line x1="545" y1="10" x2="545" y2="21" stroke="#ca8a04" stroke-width="1.4" />
        <circle cx="545" cy="27" r="6.5" fill="#dc2626" />
        <circle cx="543" cy="25" r="1.8" fill="#fca5a5" opacity="0.7" />
      </g>
      <g class="noel-bauble noel-bauble-2" style="transform-origin: 705px 12px">
        <line x1="705" y1="12" x2="705" y2="23" stroke="#ca8a04" stroke-width="1.4" />
        <circle cx="705" cy="29" r="6" fill="#f59e0b" />
        <circle cx="703" cy="27" r="1.6" fill="#fef3c7" opacity="0.8" />
      </g>
      <g class="noel-bauble noel-bauble-3" style="transform-origin: 865px 9px">
        <line x1="865" y1="9" x2="865" y2="20" stroke="#ca8a04" stroke-width="1.4" />
        <circle cx="865" cy="26" r="6.5" fill="#2563eb" />
        <circle cx="863" cy="24" r="1.8" fill="#bfdbfe" opacity="0.75" />
      </g>
      <g class="noel-bauble noel-bauble-1" style="transform-origin: 1025px 11px">
        <line x1="1025" y1="11" x2="1025" y2="22" stroke="#ca8a04" stroke-width="1.4" />
        <circle cx="1025" cy="28" r="6.5" fill="#dc2626" />
        <circle cx="1023" cy="26" r="1.8" fill="#fca5a5" opacity="0.7" />
      </g>
      <g class="noel-bauble noel-bauble-2" style="transform-origin: 1145px 7px">
        <line x1="1145" y1="7" x2="1145" y2="18" stroke="#ca8a04" stroke-width="1.4" />
        <circle cx="1145" cy="24" r="6" fill="#f59e0b" />
        <circle cx="1143" cy="22" r="1.6" fill="#fef3c7" opacity="0.8" />
      </g>
    </svg>
  `;

  header.appendChild(garland);
}

function buildSnowLayer() {
  if (document.getElementById('noel-snow-layer')) return;
  const layer = document.createElement('div');
  layer.id = 'noel-snow-layer';
  layer.className = 'noel-snow-layer';
  layer.setAttribute('aria-hidden', 'true');

  for (let i = 0; i < SNOWFLAKE_COUNT; i++) {
    const flake = document.createElement('span');
    flake.className = 'noel-flake';
    const size = 9 + Math.random() * 10;
    const left = Math.random() * 100;
    const duration = 7 + Math.random() * 9;
    const delay = -Math.random() * duration;
    const opacity = 0.45 + Math.random() * 0.45;
    const drift = (Math.random() - 0.5) * 60;

    flake.style.left = `${left.toFixed(2)}%`;
    flake.style.width = `${size.toFixed(1)}px`;
    flake.style.height = `${size.toFixed(1)}px`;
    flake.style.opacity = opacity.toFixed(2);
    flake.style.animationDuration = `${duration.toFixed(2)}s`;
    flake.style.animationDelay = `${delay.toFixed(2)}s`;
    flake.style.setProperty('--drift', `${drift.toFixed(1)}px`);

    flake.innerHTML = `
      <svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
        <path d="M12 2v20M2 12h20M4.9 4.9l14.2 14.2M19.1 4.9L4.9 19.1" />
      </svg>
    `;
    layer.appendChild(flake);
  }

  document.body.appendChild(layer);
}

export function initNoelDecorations() {
  if (!isNoelSeasonVN()) return;

  buildHeaderGarland();
  buildSnowLayer();
}
