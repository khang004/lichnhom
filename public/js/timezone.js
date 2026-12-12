export const TIMEZONE = 'Asia/Ho_Chi_Minh';

/**
 * Lấy ngày hiện tại theo múi giờ Asia/Ho_Chi_Minh dưới dạng YYYY-MM-DD.
 */
export function getTodayVN() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

/**
 * Trả về { year, month } (month từ 1..12) của ngày hiện tại theo Asia/Ho_Chi_Minh.
 */
export function getCurrentYearMonthVN() {
  const [y, m] = getTodayVN().split('-').map(Number);
  return { year: y, month: m };
}

/**
 * Định dạng tiêu đề tháng tiếng Việt: "Tháng 12, 2026".
 */
export function formatMonthTitleVN(year, month) {
  return `Tháng ${month}, ${year}`;
}

/**
 * Định dạng ngày đầy đủ tiếng Việt: "Chủ nhật, 13/12/2026".
 */
export function formatFullDateVN(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  // Tạo mốc UTC 12:00 trưa để tránh lệch ngày khi chuyển múi giờ
  const dt = new Date(Date.UTC(y, m - 1, d, 5, 0, 0));
  const weekday = new Intl.DateTimeFormat('vi-VN', {
    timeZone: TIMEZONE,
    weekday: 'long'
  }).format(dt);
  const dd = String(d).padStart(2, '0');
  const mm = String(m).padStart(2, '0');
  return `${weekday}, ${dd}/${mm}/${y}`;
}

/**
 * Tạo mảng 42 ô (6 tuần, bắt đầu từ Thứ 2) cho lưới lịch tháng.
 */
export function buildMonthGrid(year, month) {
  const firstDay = new Date(Date.UTC(year, month - 1, 1, 5, 0, 0));
  // getUTCDay(): 0 = CN, 1 = T2 ... 6 = T7 -> chuyển sang 0 = T2 ... 6 = CN
  const startOffset = (firstDay.getUTCDay() + 6) % 7;
  const cells = [];

  for (let i = 0; i < 42; i++) {
    const dt = new Date(Date.UTC(year, month - 1, 1 - startOffset + i, 5, 0, 0));
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth() + 1;
    const d = dt.getUTCDate();
    const dateStr = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    cells.push({
      dateStr,
      day: d,
      inCurrentMonth: y === year && m === month
    });
  }
  return cells;
}

/**
 * Lấy khoảng YYYY-MM-DD đầu và cuối của lưới lịch (để query Firestore theo tháng hiển thị).
 */
export function getGridDateRange(year, month) {
  const cells = buildMonthGrid(year, month);
  return {
    startDate: cells[0].dateStr,
    endDate: cells[cells.length - 1].dateStr
  };
}

/**
 * Chuyển "HH:mm" thành số phút từ 00:00. Trả về null nếu không hợp lệ.
 */
export function timeToMinutes(timeStr) {
  if (!timeStr || !/^\d{2}:\d{2}$/.test(timeStr)) return null;
  const [h, m] = timeStr.split(':').map(Number);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

/**
 * Lấy danh sách 7 ngày (Thứ 2 -> Chủ nhật) của tuần chứa dateStr (YYYY-MM-DD).
 */
export function getWeekDays(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 5, 0, 0));
  // getUTCDay(): 0 = CN, 1 = T2 ... 6 = T7 -> offset về Thứ 2
  const mondayOffset = (dt.getUTCDay() + 6) % 7;
  const weekdayNames = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
  const today = getTodayVN();
  const days = [];

  for (let i = 0; i < 7; i++) {
    const cur = new Date(Date.UTC(y, m - 1, d - mondayOffset + i, 5, 0, 0));
    const cy = cur.getUTCFullYear();
    const cm = cur.getUTCMonth() + 1;
    const cd = cur.getUTCDate();
    const curStr = `${cy}-${String(cm).padStart(2, '0')}-${String(cd).padStart(2, '0')}`;
    days.push({
      dateStr: curStr,
      weekdayShort: weekdayNames[i],
      dayLabel: `${String(cd).padStart(2, '0')}/${String(cm).padStart(2, '0')}/${cy}`,
      isToday: curStr === today
    });
  }
  return days;
}

/**
 * Cộng/trừ số ngày cho chuỗi YYYY-MM-DD.
 */
export function addDays(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta, 5, 0, 0));
  const cy = dt.getUTCFullYear();
  const cm = dt.getUTCMonth() + 1;
  const cd = dt.getUTCDate();
  return `${cy}-${String(cm).padStart(2, '0')}-${String(cd).padStart(2, '0')}`;
}

/**
 * Định dạng tiêu đề tuần: "07/12 – 13/12/2026".
 */
export function formatWeekRangeVN(weekDays) {
  const first = weekDays[0].dateStr.split('-');
  const last = weekDays[6].dateStr.split('-');
  return `${first[2]}/${first[1]} – ${last[2]}/${last[1]}/${last[0]}`;
}

/**
 * Lấy số phút hiện tại trong ngày (0..1439) và chuỗi HH:mm theo múi giờ Asia/Ho_Chi_Minh.
 */
export function getCurrentTimeVN() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(new Date());

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = Number(map.hour) % 24;
  const minute = Number(map.minute);
  return {
    minutes: hour * 60 + minute,
    label: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  };
}

/**
 * Trả về buổi trong ngày: Sáng (< 12:00), Chiều (12:00 - < 18:00), Tối (>= 18:00).
 */
export function getSessionLabel(minutes) {
  if (minutes < 12 * 60) return 'Sáng';
  if (minutes < 18 * 60) return 'Chiều';
  return 'Tối';
}

/**
 * Kiểm tra hai khoảng [startA, endA) và [startB, endB) có trùng nhau không.
 * Cho phép nối tiếp nhau (VD: 08:00-10:00 và 10:00-12:00 không bị coi là trùng).
 */
export function isTimeOverlap(startA, endA, startB, endB) {
  return startA < endB && endA > startB;
}
