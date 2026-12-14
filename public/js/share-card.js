import { getWeekDays } from './timezone.js';

const WEEKDAY_FULL = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];

const SHARE_THEMES = {
  bloc: { bg: '#fbfaf6', ink: '#1d2333', mute: '#6b7080', acc: '#c42b3a', box: '#ffffff' },
  night: { bg: '#161b3a', ink: '#f4f2ff', mute: '#a9aed0', acc: '#ffd470', box: '#232a52' },
  lotus: { bg: '#f8dbe4', ink: '#153d33', mute: '#557067', acc: '#b82e64', box: '#fff4f7' }
};

function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function truncateText(ctx, text, maxWidth) {
  if (!text) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 0 && ctx.measureText(`${out}...`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}...`;
}

/**
 * Vẽ thẻ ảnh lịch Story 1080px theo 3 chủ đề (Lịch bloc, Đêm, Sen), ẩn giá & SĐT.
 */
export function drawScheduleShareCard(canvas, {
  mode = 'week',
  selectedDate,
  theme = 'bloc',
  hideCustomerName = true,
  appointments = [],
  filterUid = 'ALL'
}) {
  if (!canvas) return;
  const W = 1080;
  const t = SHARE_THEMES[theme] || SHARE_THEMES.bloc;

  const font = (w, size) => `${w} ${size}px "Be Vietnam Pro", system-ui, -apple-system, sans-serif`;
  const txt = (str, x, y, f, col, align = 'left') => {
    ctx.font = f;
    ctx.fillStyle = col;
    ctx.textAlign = align;
    ctx.fillText(str, x, y);
  };
  const box = (x, y, w, h, col) => {
    ctx.fillStyle = col;
    roundRect(ctx, x, y, w, h, 28);
    ctx.fill();
  };

  const weekDays = getWeekDays(selectedDate);
  const targetDates = mode === 'day' ? [selectedDate] : weekDays.map((d) => d.dateStr);
  const dateSet = new Set(targetDates);

  const activeList = appointments
    .filter((a) => a.status === 'active')
    .filter((a) => dateSet.has(a.date))
    .filter((a) => filterUid === 'ALL' || a.assigneeId === filterUid)
    .slice()
    .sort((a, b) => (a.date !== b.date ? a.date.localeCompare(b.date) : (a.startMin || 0) - (b.startMin || 0)));

  const byDate = new Map();
  for (const a of activeList) {
    if (!byDate.has(a.date)) byDate.set(a.date, []);
    byDate.get(a.date).push(a);
  }

  const getServiceText = (a) => a.service || 'Lịch hẹn';
  const getCustomerText = (a) => (!hideCustomerName && a.customerName ? a.customerName : '');

  const ctx = canvas.getContext('2d');

  if (mode === 'day') {
    const H = 1920;
    canvas.width = W;
    canvas.height = H;

    ctx.fillStyle = t.bg;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = t.acc;
    ctx.fillRect(0, 0, W, 36);
    for (let x = 90; x < W; x += 180) {
      ctx.fillStyle = t.bg;
      ctx.beginPath();
      ctx.arc(x, 18, 10, 0, Math.PI * 2);
      ctx.fill();
    }

    const [yNum, mNum, dNum] = selectedDate.split('-').map(Number);
    const dt = new Date(Date.UTC(yNum, mNum - 1, dNum));
    const weekdayName = WEEKDAY_FULL[dt.getUTCDay()];
    const dayAppts = byDate.get(selectedDate) || [];

    txt(`Tháng ${mNum}, ${yNum}`, 540, 160, font(500, 46), t.mute, 'center');
    txt(String(dNum), 540, 500, font(800, 360), t.acc, 'center');
    txt(weekdayName, 540, 610, font(700, 64), t.ink, 'center');

    if (dayAppts.length === 0) {
      txt('Cả ngày còn trống', 540, 900, font(700, 56), t.ink, 'center');
      return;
    }

    dayAppts.slice(0, 5).forEach((appt, i) => {
      const y = 700 + i * 220;
      box(70, y, 940, 190, t.box);
      txt(appt.startTime || '', 120, y + 88, font(800, 60), t.acc);
      txt(`đến ${appt.endTime || ''}`, 120, y + 145, font(400, 36), t.mute);

      const cust = getCustomerText(appt);
      const svc = getServiceText(appt);
      if (cust) {
        ctx.font = font(700, 40);
        txt(truncateText(ctx, cust, 590), 370, y + 86, font(700, 40), t.ink);
        ctx.font = font(500, 36);
        txt(truncateText(ctx, svc, 590), 370, y + 140, font(500, 36), t.mute);
      } else {
        ctx.font = font(500, 40);
        txt(truncateText(ctx, svc, 590), 370, y + 112, font(500, 40), t.ink);
      }
    });
    return;
  }

  // Chế độ Lịch tuần: chiều cao vừa khít theo nội dung để chữ to, rõ trên cả mobile & desktop
  const perApptH = hideCustomerName ? 66 : 94;
  const rowHeights = weekDays.map((day) => {
    const list = byDate.get(day.dateStr) || [];
    if (list.length === 0) return 126;
    if (list.length === 1) return hideCustomerName ? 126 : 140;
    return 56 + list.length * perApptH;
  });

  const gap = 18;
  const topStart = 285;
  const totalRowsH = rowHeights.reduce((sum, h) => sum + h, 0) + gap * (weekDays.length - 1);
  const H = Math.max(1500, topStart + totalRowsH + 64);

  canvas.width = W;
  canvas.height = H;

  ctx.fillStyle = t.bg;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = t.acc;
  ctx.fillRect(0, 0, W, 36);
  for (let x = 90; x < W; x += 180) {
    ctx.fillStyle = t.bg;
    ctx.beginPath();
    ctx.arc(x, 18, 10, 0, Math.PI * 2);
    ctx.fill();
  }

  const [, fm, fd] = weekDays[0].dateStr.split('-');
  const [ly, lm, ld] = weekDays[6].dateStr.split('-');
  txt('Lịch làm việc', 64, 158, font(800, 88), t.ink);
  txt(`Tuần ${fd}/${fm} đến ${ld}/${lm}/${ly}`, 64, 224, font(500, 40), t.mute);

  let y = topStart;
  weekDays.forEach((day, idx) => {
    const h = rowHeights[idx];
    const list = byDate.get(day.dateStr) || [];
    const dayNum = String(Number(day.dateStr.split('-')[2]));

    box(64, y, 952, h, t.box);
    txt(dayNum, 146, y + (h > 130 ? 74 : 70), font(800, 62), t.acc, 'center');
    txt(day.weekdayShort, 146, y + (h > 130 ? 114 : 108), font(600, 30), t.mute, 'center');

    const contentX = 246;
    if (list.length === 0) {
      txt('Còn trống', contentX, y + h / 2 + 12, font(700, 40), t.acc);
    } else {
      let lineY = list.length === 1 ? (hideCustomerName ? y + h / 2 + 12 : y + 58) : y + 58;
      for (const appt of list) {
        const timeRange = `${appt.startTime || ''} – ${appt.endTime || ''}`;
        const cust = getCustomerText(appt);
        const svc = getServiceText(appt);

        txt(timeRange, contentX, lineY, font(700, 34), t.ink);
        if (cust) {
          ctx.font = font(700, 33);
          txt(truncateText(ctx, cust, 455), 515, lineY, font(700, 33), t.acc);
          ctx.font = font(500, 31);
          txt(truncateText(ctx, svc, 710), contentX, lineY + 40, font(500, 31), t.ink);
        } else {
          ctx.font = font(500, 34);
          txt(truncateText(ctx, svc, 455), 515, lineY, font(500, 34), t.ink);
        }
        lineY += perApptH;
      }
    }

    y += h + gap;
  });
}
