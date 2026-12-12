import { convertLunar2Solar, jdFromDate } from './lunar-vn.js';
import { getTodayVN } from './timezone.js';

let activeHolidayId = null;
let animFrameId = null;
let resizeHandler = null;
let visibilityHandler = null;
let midnightTimer = null;
let overrideDateStr = null;

function buildCandidates(yy) {
  const candidates = [];

  // 1. Tết Dương lịch: 30/12 – 02/01 (ngày chính 01/01)
  for (const baseYear of [yy - 1, yy, yy + 1]) {
    const startJd = jdFromDate(30, 12, baseYear - 1);
    const endJd = jdFromDate(2, 1, baseYear);
    const mainJd = jdFromDate(1, 1, baseYear);
    candidates.push({ id: 'new-year', name: 'Tết Dương lịch', startJd, endJd, mainJds: [mainJd] });
  }

  // 2. Tết Nguyên đán: 23 tháng Chạp đến mùng 7 (ngày chính mùng 1 Tết)
  for (const lunarYear of [yy - 1, yy, yy + 1]) {
    const [d23, m23, y23] = convertLunar2Solar(23, 12, lunarYear - 1, 0, 7);
    const [d7, m7, y7] = convertLunar2Solar(7, 1, lunarYear, 0, 7);
    const [d1, m1, y1] = convertLunar2Solar(1, 1, lunarYear, 0, 7);
    if (d23 && d7 && d1) {
      candidates.push({
        id: 'tet',
        name: 'Tết Nguyên đán',
        startJd: jdFromDate(d23, m23, y23),
        endJd: jdFromDate(d7, m7, y7),
        mainJds: [jdFromDate(d1, m1, y1)]
      });
    }
  }

  // 3. Quốc tế Phụ nữ 8/3: 06/03 – 08/03
  candidates.push({
    id: 'women-8-3',
    name: '8/3',
    startJd: jdFromDate(6, 3, yy),
    endJd: jdFromDate(8, 3, yy),
    mainJds: [jdFromDate(8, 3, yy)]
  });

  // 4. Giỗ Tổ Hùng Vương 10/3 âm lịch (trước 2 ngày: 08/03 – 10/03 AL)
  for (const lunarYear of [yy - 1, yy, yy + 1]) {
    const [d10, m10, y10] = convertLunar2Solar(10, 3, lunarYear, 0, 7);
    if (d10) {
      const mainJd = jdFromDate(d10, m10, y10);
      candidates.push({
        id: 'hung-kings',
        name: 'Giỗ Tổ Hùng Vương',
        startJd: mainJd - 2,
        endJd: mainJd,
        mainJds: [mainJd]
      });
    }
  }

  // 5. 30/4 và 1/5: 27/04 – 03/05
  candidates.push({
    id: 'liberation-30-4',
    name: '30/4 & 1/5',
    startJd: jdFromDate(27, 4, yy),
    endJd: jdFromDate(3, 5, yy),
    mainJds: [jdFromDate(30, 4, yy), jdFromDate(1, 5, yy)]
  });

  // 6. Quốc khánh: 30/08 – 03/09 (ngày chính 02/09)
  candidates.push({
    id: 'national-day-2-9',
    name: 'Quốc khánh 2/9',
    startJd: jdFromDate(30, 8, yy),
    endJd: jdFromDate(3, 9, yy),
    mainJds: [jdFromDate(2, 9, yy)]
  });

  // 7. Trung thu 15/8 âm lịch (trước 5 ngày: 10/08 – 15/08 AL)
  for (const lunarYear of [yy - 1, yy, yy + 1]) {
    const [d15, m15, y15] = convertLunar2Solar(15, 8, lunarYear, 0, 7);
    if (d15) {
      const mainJd = jdFromDate(d15, m15, y15);
      candidates.push({
        id: 'mid-autumn',
        name: 'Trung thu',
        startJd: mainJd - 5,
        endJd: mainJd,
        mainJds: [mainJd]
      });
    }
  }

  // 8. Phụ nữ Việt Nam 20/10: 18/10 – 20/10
  candidates.push({
    id: 'women-20-10',
    name: '20/10',
    startJd: jdFromDate(18, 10, yy),
    endJd: jdFromDate(20, 10, yy),
    mainJds: [jdFromDate(20, 10, yy)]
  });

  // 9. Nhà giáo Việt Nam 20/11: 15/11 – 20/11
  candidates.push({
    id: 'teachers-20-11',
    name: '20/11',
    startJd: jdFromDate(15, 11, yy),
    endJd: jdFromDate(20, 11, yy),
    mainJds: [jdFromDate(20, 11, yy)]
  });

  // 10. Noel: 10/12 – 26/12 (ngày chính 25/12)
  candidates.push({
    id: 'noel',
    name: 'Noel',
    startJd: jdFromDate(10, 12, yy),
    endJd: jdFromDate(26, 12, yy),
    mainJds: [jdFromDate(25, 12, yy)]
  });

  return candidates;
}

export function detectHolidayForDate(dateStr) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [yy, mm, dd] = dateStr.split('-').map(Number);
  const todayJd = jdFromDate(dd, mm, yy);

  const matches = buildCandidates(yy)
    .filter((c) => todayJd >= c.startJd && todayJd <= c.endJd)
    .map((c) => {
      const dist = Math.min(...c.mainJds.map((m) => Math.abs(todayJd - m)));
      return { id: c.id, name: c.name, distance: dist };
    })
    .sort((a, b) => a.distance - b.distance);

  return matches[0] || null;
}

/**
 * Trả về tên ngày lễ nếu đúng vào ngày chính (distance === 0) để gắn viền và nhãn trên thẻ lịch.
 */
export function getExactHolidayLabel(dateStr) {
  const m = detectHolidayForDate(dateStr);
  if (!m || m.distance !== 0) return null;
  return m.name;
}

const HOLIDAY_INDEX = {
  noel: 0,
  'new-year': 1,
  tet: 2,
  'women-8-3': 3,
  'hung-kings': 4,
  'liberation-30-4': 5,
  'national-day-2-9': 6,
  'mid-autumn': 7,
  'women-20-10': 8,
  'teachers-20-11': 9
};

const svgStar = (x, y, r, f) =>
  `<polygon fill="${f}" points="${Array.from({ length: 10 }, (_, i) => {
    const a = (i * Math.PI) / 5;
    const q = i % 2 ? r * 0.4 : r;
    return `${(x + Math.sin(a) * q).toFixed(1)},${(y - Math.cos(a) * q).toFixed(1)}`;
  }).join(' ')}"/>`;

const svgCirc = (x, y, r, f) =>
  `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" fill="${f}"/>`;

const svgFlower = (x, y, r, f, m = '#ffd54a') =>
  [0, 1, 2, 3, 4]
    .map((i) => svgCirc(x + Math.sin(i * 1.257) * r, y - Math.cos(i * 1.257) * r, r * 0.75, f))
    .join('') + svgCirc(x, y, r * 0.55, m);

const svgLeaf = (x, y, a, f = '#3f8f4f') =>
  `<path transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${a})" d="M0 0Q9-9 20 0Q9 9 0 0" fill="${f}"/>`;

const svgCord = (x, h = 12, f = '#d9a520') =>
  `<path d="M${x} 32v${h}" stroke="${f}" stroke-width="2"/>`;

const onCurve = (x, t) => [x + 150 * t, 10 + 90 * t * (1 - t)];

function buildCenterItem(k, x, i) {
  if (k === 0) {
    return (
      svgCord(x) +
      svgCirc(x, 55, 11, ['#d6333f', '#d9a520', '#1f6fd6'][i % 3]) +
      `<rect x="${x - 4}" y="41" width="8" height="5" fill="#d9a520"/>`
    );
  }
  if (k === 2) {
    return (
      svgCord(x, 8) +
      (i % 2
        ? `<rect x="${x - 11}" y="40" width="22" height="32" rx="3" fill="#d6333f"/><path d="M${x - 11} 43l11 9 11-9" fill="none" stroke="#ffd54a" stroke-width="2"/>` +
          svgCirc(x, 57, 5, '#ffd54a')
        : `<ellipse cx="${x}" cy="54" rx="17" ry="13" fill="#d6333f"/><ellipse cx="${x}" cy="54" rx="7" ry="13" fill="none" stroke="#ffd54a"/><path d="M${x - 8} 41h16M${x - 8} 67h16M${x - 3} 68v11M${x + 3} 68v11" stroke="#d9a520" stroke-width="2"/>`)
    );
  }
  if (k === 4) {
    return (
      svgCord(x) +
      svgCirc(x, 58, 15, '#a8741a') +
      [11, 7].map((r) => `<circle cx="${x}" cy="58" r="${r}" fill="none" stroke="#f3d58a"/>`).join('') +
      svgStar(x, 58, 6, '#f3d58a')
    );
  }
  if (k === 7) {
    return (
      svgCord(x, 8) +
      svgStar(x, 57, 19, i % 2 ? '#ffc928' : '#e5352b') +
      `<circle cx="${x}" cy="57" r="19" fill="none" stroke="#d9a520" stroke-width="2"/><path d="M${x} 76v4" stroke="#e5352b" stroke-width="5"/>`
    );
  }
  if (k === 9) {
    return (
      svgCord(x) +
      (i % 2
        ? `<path d="M${x} 46l-20 8 20 8 20-8z" fill="#24324f"/><path d="M${x - 10} 59v8q10 6 20 0v-8" fill="#24324f"/><path d="M${x + 14} 57v13" stroke="#d9a520" stroke-width="2"/>`
        : `<path d="M${x} 48q-9-6-18-2v22q9-4 18 2q9-6 18-2V46q-9-4-18 2zv22" fill="#fff" stroke="#1f6fd6" stroke-width="2"/>`)
    );
  }
  if (k === 3 || k === 8) {
    return (
      svgCord(x, 10) +
      svgLeaf(x, 58, 150) +
      svgLeaf(x, 58, 30) +
      svgFlower(x, 54, 8, k === 3 ? '#f47aa6' : '#d93654')
    );
  }
  return '';
}

function buildHeaderGarlandSvg(holidayId) {
  const k = HOLIDAY_INDEX[holidayId] ?? 0;
  const n = Math.max(1, Math.ceil((typeof window !== 'undefined' ? window.innerWidth : 1200) / 150));
  const totalW = n * 150;
  let s = '';

  for (let i = 0; i < n; i++) {
    const x = i * 150;
    const ropeColor =
      k === 2 || k === 5 || k === 6 ? '#c8202c' : k === 0 ? '#2f7d4a' : '#b08a3e';
    s += `<path d="M${x} 10Q${x + 75} 55 ${x + 150} 10" fill="none" stroke="${ropeColor}" stroke-width="${k === 0 ? 5 : 2}"/>`;

    for (let j = 0; j < 7; j++) {
      const [px, py] = onCurve(x, (j + 0.5) / 7);
      if (k === 0) {
        s += svgLeaf(px, py, 60, '#2f7d4a') + svgLeaf(px, py, 120, '#3f8f4f') + (j % 3 ? '' : svgCirc(px, py, 4, '#d6333f'));
      } else if (k === 1) {
        s += `<path d="M${(px - 9).toFixed(1)} ${py.toFixed(1)}h18l-9 20z" fill="${['#e5484d', '#f5b82e', '#2f9e6e', '#1f6fd6'][j % 4]}"/>`;
      } else if ((k === 5 || k === 6) && j % 2) {
        s += `<rect x="${(px - 13).toFixed(1)}" y="${py.toFixed(1)}" width="28" height="19" fill="#da251d"/>` + svgStar(px + 1, py + 10, 6, '#ffde00');
      } else if (k === 2 && j % 2 === 0) {
        s += svgFlower(px, py, 4, '#ffd21f', '#e8871e');
      } else if ((k === 3 || k === 8 || k === 9) && j % 2 === 0) {
        s += svgLeaf(px, py, 75) + svgFlower(px, py, 4, k === 9 ? '#f6c431' : '#ff9fbd', '#fff');
      } else if (k === 4) {
        s += svgLeaf(px, py, j % 2 ? 55 : 125, '#6fa83f');
      }
    }

    const m = buildCenterItem(k, x + 75, i);
    if (m) s += `<g class="holiday-sway" style="animation-delay:-${(i * 0.5).toFixed(1)}s">${m}</g>`;
    if (k === 5 || k === 6) {
      s += `<g class="holiday-sway" style="animation-delay:-${(i * 0.5).toFixed(1)}s">${svgCord(x + 75, 8, '#c8202c')}${svgStar(x + 75, 55, 14, '#ffc928')}</g>`;
    }
  }

  return `<svg viewBox="0 0 ${totalW} 90" preserveAspectRatio="xMinYMin slice" class="holiday-garland-svg">${s}</svg>`;
}

function drawStar(ctx, cx, cy, outerR, innerR, color) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = (Math.PI / 5) * i - Math.PI / 2;
    const x = cx + Math.cos(angle) * r;
    const y = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawSnowflake(ctx, r, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -r);
    ctx.moveTo(-r * 0.3, -r * 0.85);
    ctx.lineTo(0, -r * 0.55);
    ctx.lineTo(r * 0.3, -r * 0.85);
    ctx.rotate(Math.PI / 3);
  }
  ctx.stroke();
  ctx.restore();
}

function drawLeafOrPetal(ctx, r, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, r);
  ctx.bezierCurveTo(-r * 1.2, 0, -r * 0.6, -r * 1.1, 0, -r * 0.6);
  ctx.bezierCurveTo(r * 0.6, -r * 1.1, r * 1.2, 0, 0, r);
  ctx.fill();
}

function drawFourPointSpark(ctx, r, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.quadraticCurveTo(0, 0, r * 0.7, 0);
  ctx.quadraticCurveTo(0, 0, 0, r);
  ctx.quadraticCurveTo(0, 0, -r * 0.7, 0);
  ctx.quadraticCurveTo(0, 0, 0, -r);
  ctx.fill();
}

function startCanvasParticles(holidayId) {
  stopCanvasParticles();
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const canvas = document.createElement('canvas');
  canvas.id = 'holiday-canvas';
  canvas.className = 'holiday-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  let width = window.innerWidth;
  let height = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 3);

  const count = width < 600 ? 30 : 70;
  const palettes = {
    'new-year': ['#c8202c', '#d6333f', '#ffc928', '#1f6fd6', '#3f8f4f'],
    tet: ['#ffd21f', '#ff9fbd'],
    'women-8-3': ['#ff9fbd', '#d93654'],
    'hung-kings': ['#2f7d4a', '#3f8f4f', '#6fa83f'],
    'liberation-30-4': ['#ffde00', '#ffc928'],
    'national-day-2-9': ['#ffde00', '#ffc928'],
    'mid-autumn': ['#ffc928', '#ffd21f'],
    'women-20-10': ['#d93654', '#ff9fbd'],
    'teachers-20-11': ['#ffc928', '#ffd21f'],
    noel: ['#8fc3ee']
  };
  const colors = palettes[holidayId] || ['#ff9fbd'];

  const particles = Array.from({ length: count }, () => {
    const d = 0.35 + Math.random() * 0.65;
    return {
      d,
      xNorm: Math.random(),
      y: Math.random() * height,
      radius: 3 + d * 8,
      alpha: 0.55 + d * 0.45,
      phase: Math.random() * Math.PI * 2,
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 1.4,
      color: colors[Math.floor(Math.random() * colors.length)]
    };
  });

  const resize = () => {
    width = window.innerWidth;
    height = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const garland = document.getElementById('holiday-garland');
    if (garland && activeHolidayId) {
      garland.innerHTML = buildHeaderGarlandSvg(activeHolidayId);
    }
  };
  resize();

  let paused = document.hidden;
  let lastTs = performance.now();

  const tick = (now) => {
    if (paused) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;
    const timeSec = now / 1000;

    ctx.clearRect(0, 0, width, height);

    const themeAttr = document.documentElement.getAttribute('data-theme');
    const isDark =
      themeAttr === 'dark' ||
      (themeAttr !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    for (const p of particles) {
      // Tốc độ rơi: d × 9% chiều cao màn hình mỗi giây
      p.y += p.d * 0.09 * height * dt;
      // Đung đưa ngang tối đa 25px × d, chu kỳ 5.7s
      const swayX = Math.sin((timeSec / 5.7) * Math.PI * 2 + p.phase) * 25 * p.d;
      const drawX = p.xNorm * width + swayX;
      p.angle += p.spin * dt;

      if (p.y > height + 20) {
        p.y = -15;
        p.xNorm = Math.random();
      }

      ctx.save();
      ctx.globalAlpha = p.alpha;
      ctx.translate(drawX, p.y);
      ctx.rotate(p.angle);

      if (holidayId === 'new-year') {
        ctx.scale(0.35 + 0.65 * Math.abs(Math.cos(now / 600 + p.phase)), 1);
        drawFourPointSpark(ctx, p.radius, p.color);
      } else if (holidayId === 'liberation-30-4' || holidayId === 'national-day-2-9') {
        drawStar(ctx, 0, 0, p.radius, p.radius * 0.45, p.color);
      } else if (holidayId === 'noel') {
        drawSnowflake(ctx, p.radius, isDark ? '#dcefff' : '#8fc3ee');
      } else if (holidayId === 'mid-autumn') {
        drawFourPointSpark(ctx, p.radius, p.color);
      } else {
        ctx.scale(0.35 + 0.65 * Math.abs(Math.cos(now / 600 + p.phase)), 1);
        drawLeafOrPetal(ctx, p.radius, p.color);
      }
      ctx.restore();
    }

    animFrameId = requestAnimationFrame(tick);
  };

  visibilityHandler = () => {
    paused = document.hidden;
    if (!paused && !animFrameId) {
      lastTs = performance.now();
      animFrameId = requestAnimationFrame(tick);
    } else if (paused && animFrameId) {
      cancelAnimationFrame(animFrameId);
      animFrameId = null;
    }
  };

  resizeHandler = resize;
  window.addEventListener('resize', resizeHandler);
  document.addEventListener('visibilitychange', visibilityHandler);
  if (!paused) {
    animFrameId = requestAnimationFrame(tick);
  }
}

function stopCanvasParticles() {
  if (animFrameId) {
    cancelAnimationFrame(animFrameId);
    animFrameId = null;
  }
  if (resizeHandler) {
    window.removeEventListener('resize', resizeHandler);
    resizeHandler = null;
  }
  if (visibilityHandler) {
    document.removeEventListener('visibilitychange', visibilityHandler);
    visibilityHandler = null;
  }
  const existing = document.getElementById('holiday-canvas');
  if (existing) existing.remove();
}

export function clearHolidayDecorations() {
  activeHolidayId = null;
  if (midnightTimer) {
    clearInterval(midnightTimer);
    midnightTimer = null;
  }
  const garland = document.getElementById('holiday-garland');
  if (garland) garland.remove();
  stopCanvasParticles();
}

function applyHolidayForDate(dateStr) {
  const match = detectHolidayForDate(dateStr);
  if (!match) {
    clearHolidayDecorations();
    return null;
  }
  if (activeHolidayId === match.id) return match;

  clearHolidayDecorations();
  activeHolidayId = match.id;

  const header = document.querySelector('.app-header');
  if (header && header.parentNode) {
    const garland = document.createElement('div');
    garland.id = 'holiday-garland';
    garland.className = 'holiday-garland';
    garland.setAttribute('aria-hidden', 'true');
    garland.innerHTML = buildHeaderGarlandSvg(match.id);
    header.parentNode.insertBefore(garland, header.nextSibling);
  }

  startCanvasParticles(match.id);
  return match;
}

/**
 * Tự động đồng bộ hiệu ứng lễ theo danh sách ngày đang xem trên lịch (tuần hoặc ngày đang chọn).
 */
export function syncHolidayForDates(dateList) {
  if (overrideDateStr) {
    return applyHolidayForDate(overrideDateStr);
  }
  const dates = Array.isArray(dateList) && dateList.length > 0 ? dateList : [getTodayVN()];
  let bestMatch = null;
  let bestDate = dates[0];

  for (const d of dates) {
    const m = detectHolidayForDate(d);
    if (!m) continue;
    if (!bestMatch || m.distance < bestMatch.distance) {
      bestMatch = m;
      bestDate = d;
    }
  }

  if (!bestMatch) {
    clearHolidayDecorations();
    return null;
  }
  return applyHolidayForDate(bestDate);
}

export function initHolidayDecorations() {
  const runCheck = () => {
    const targetDate = overrideDateStr || getTodayVN();
    applyHolidayForDate(targetDate);
  };

  runCheck();
  if (!midnightTimer) {
    // Tự kiểm tra chuyển ngày mỗi 60 giây để tự cập nhật khi mở qua nửa đêm
    midnightTimer = setInterval(runCheck, 60000);
  }
}

/**
 * Hàm kiểm thử chỉ dùng khi phát triển: truyền 'YYYY-MM-DD' để xem thử dịp lễ, hoặc null để về ngày thật.
 */
export function previewHolidayForDate(dateStr) {
  overrideDateStr = dateStr || null;
  return applyHolidayForDate(overrideDateStr || getTodayVN());
}

if (typeof window !== 'undefined') {
  window.__testHoliday = previewHolidayForDate;
}
