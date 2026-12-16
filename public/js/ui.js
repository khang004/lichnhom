import { getExactHolidayLabel } from './holidays.js';
import {
  buildMonthGrid,
  formatFullDateVN,
  formatMonthTitleVN,
  formatWeekRangeVN,
  getCurrentTimeVN,
  getSessionLabel,
  getTodayVN,
  getWeekDays
} from './timezone.js';

const PX_PER_HOUR = 60;
let timelineStartHour = 4;
let timelineEndHour = 23;
const clusterIndexMap = new Map();
let lastScrolledWeekKey = null;
let pendingWeekScrollDate = null;
let weekScrollFrame = null;
let awaitingBookedWeek = null;

export function resetWeekScroll() {
  lastScrolledWeekKey = null;
  pendingWeekScrollDate = null;
  awaitingBookedWeek = null;
  if (weekScrollFrame !== null) cancelAnimationFrame(weekScrollFrame);
  weekScrollFrame = null;
}

let toastTimer = null;

export function showToast(message, type = 'default') {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.className = 'toast';
  if (type === 'error') el.classList.add('error');
  if (type === 'success') el.classList.add('success');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.add('hidden');
  }, 3200);
}

let modalScrollLockBound = false;
let lockedScrollY = 0;
let isBodyLocked = false;
let lastModalTouchY = 0;

function findModalScrollable(target, rootSheet) {
  let el = target instanceof Element ? target : target?.parentElement;
  while (el && rootSheet) {
    if (el.scrollHeight > el.clientHeight + 1) {
      const style = window.getComputedStyle?.(el);
      const oy = style?.overflowY || '';
      if (oy === 'auto' || oy === 'scroll' || el === rootSheet) {
        return el;
      }
    }
    if (el === rootSheet) break;
    el = el.parentElement;
  }
  return null;
}

function ensureModalScrollLockListeners() {
  if (modalScrollLockBound || typeof document.addEventListener !== 'function') return;
  modalScrollLockBound = true;

  document.addEventListener(
    'touchstart',
    (e) => {
      if (!document.body.classList?.contains('modal-open')) return;
      if (e.touches.length === 1) lastModalTouchY = e.touches[0].clientY;
    },
    { passive: true, capture: true }
  );

  document.addEventListener(
    'touchmove',
    (e) => {
      if (!document.body.classList?.contains('modal-open')) return;
      if (e.touches.length !== 1) return;
      const curY = e.touches[0].clientY;
      const deltaY = curY - lastModalTouchY;
      lastModalTouchY = curY;

      const sheet = e.target instanceof Element ? e.target.closest('.modal-sheet, dialog[open]') : null;
      const scrollable = findModalScrollable(e.target, sheet);
      if (!scrollable) {
        if (e.cancelable) e.preventDefault();
        return;
      }
      const atTop = scrollable.scrollTop <= 0;
      const atBottom = scrollable.scrollTop + scrollable.clientHeight >= scrollable.scrollHeight - 1;
      if ((deltaY > 0 && atTop) || (deltaY < 0 && atBottom)) {
        if (e.cancelable) e.preventDefault();
      }
    },
    { passive: false, capture: true }
  );

  document.addEventListener(
    'wheel',
    (e) => {
      if (!document.body.classList?.contains('modal-open')) return;
      const sheet = e.target instanceof Element ? e.target.closest('.modal-sheet, dialog[open]') : null;
      const scrollable = findModalScrollable(e.target, sheet);
      if (!scrollable) {
        if (e.cancelable) e.preventDefault();
        return;
      }
      const atTop = scrollable.scrollTop <= 0;
      const atBottom = scrollable.scrollTop + scrollable.clientHeight >= scrollable.scrollHeight - 1;
      if ((e.deltaY < 0 && atTop) || (e.deltaY > 0 && atBottom)) {
        if (e.cancelable) e.preventDefault();
      }
    },
    { passive: false, capture: true }
  );
}

function syncBodyScrollLock() {
  ensureModalScrollLockListeners();
  const anyModal = [...document.querySelectorAll('.modal-backdrop')].some(
    (m) => !m.classList.contains('hidden')
  );
  const anyDialog = Boolean(document.querySelector('dialog[open]'));
  const anyOpen = anyModal || anyDialog;

  document.documentElement?.classList?.toggle('modal-open', anyOpen);
  document.body?.classList?.toggle('modal-open', anyOpen);

  if (!document.body?.style) return;
  if (anyOpen && !isBodyLocked) {
    lockedScrollY = typeof window !== 'undefined' ? (window.scrollY || window.pageYOffset || 0) : 0;
    const sbw = typeof window !== 'undefined' && document.documentElement
      ? Math.max(0, window.innerWidth - document.documentElement.clientWidth)
      : 0;
    document.body.style.paddingRight = sbw > 0 ? `${sbw}px` : '';
    document.body.style.position = 'fixed';
    document.body.style.top = `-${lockedScrollY}px`;
    document.body.style.left = '0';
    document.body.style.right = '0';
    document.body.style.width = '100%';
    isBodyLocked = true;
  } else if (!anyOpen && isBodyLocked) {
    const restoreY = lockedScrollY;
    document.body.style.paddingRight = '';
    document.body.style.position = '';
    document.body.style.top = '';
    document.body.style.left = '';
    document.body.style.right = '';
    document.body.style.width = '';
    isBodyLocked = false;
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo(0, restoreY);
    }
  }
}

export function openModal(modalId) {
  const el = document.getElementById(modalId);
  if (el) el.classList.remove('hidden');
  syncBodyScrollLock();
}

export function closeModal(modalId) {
  const el = document.getElementById(modalId);
  if (el?.contains(document.activeElement)) document.activeElement.blur();
  if (el) el.classList.add('hidden');
  syncBodyScrollLock();
}

export function createIcon(name, extraClass = '') {
  const span = document.createElement('span');
  span.className = `material-symbols-outlined ${extraClass}`.trim();
  span.setAttribute('aria-hidden', 'true');
  span.textContent = name;
  return span;
}

export function createAvatar(user, sizeClass = 'avatar-xs') {
  const wrap = document.createElement('span');
  wrap.className = `avatar-circle ${sizeClass}`;
  const color = user?.color || '#db2777';
  wrap.style.backgroundColor = color;

  if (user?.avatarUrl) {
    const img = document.createElement('img');
    img.src = user.avatarUrl;
    img.alt = user.name || 'Avatar';
    wrap.appendChild(img);
  } else {
    const letter = (user?.name || user?.email || '?').trim().charAt(0).toUpperCase();
    wrap.textContent = letter || '?';
  }
  return wrap;
}

export function createGroupAvatar(groupMeta, sizeClass = 'avatar-sm', fallbackName = '') {
  const wrap = document.createElement('span');
  wrap.className = `avatar-circle ${sizeClass}`.trim();
  const color = groupMeta?.color || '#db2777';
  wrap.style.backgroundColor = color;
  const labelName = (fallbackName || groupMeta?.name || groupMeta?.groupId || 'N').trim();

  if (groupMeta?.avatarUrl) {
    const img = document.createElement('img');
    img.src = groupMeta.avatarUrl;
    img.alt = labelName || 'Avatar nhóm';
    wrap.appendChild(img);
  } else if (groupMeta?.icon) {
    wrap.classList.add('is-emoji');
    wrap.textContent = groupMeta.icon;
  } else {
    wrap.textContent = labelName.charAt(0).toUpperCase() || 'N';
  }
  return wrap;
}

export function formatRoleLabel(role) {
  if (role === 'leader') return 'Trưởng nhóm';
  if (role === 'deputy') return 'Phó nhóm';
  return 'Thành viên';
}

export function renderHeaderUser(user, viewScopeId = '', groupMetaMap = null) {
  const infoEl = document.getElementById('current-user-info');
  const teamBtn = document.getElementById('btn-team-manage');
  const switcherBtn = document.getElementById('btn-group-switcher');
  const switcherLabel = document.getElementById('header-group-label');
  const switcherAvatarHost = document.getElementById('header-group-avatar');
  if (!infoEl) return;

  infoEl.innerHTML = '';
  const avatar = createAvatar(user, 'avatar-xs');

  const isAllMode = viewScopeId === 'ALL_MY_GROUPS' && (user.groups?.length || 0) > 1;
  const activeGroupId = isAllMode ? '' : (viewScopeId || user.groupId || '');
  const activeGroup = user.groups?.find((g) => g.groupId === activeGroupId);
  const activeMeta = activeGroupId && groupMetaMap ? groupMetaMap.get(activeGroupId) : null;
  const roleLabel = isAllMode
    ? `${user.groups.length} nhóm`
    : formatRoleLabel(activeGroup?.role || user.role);

  const text = document.createElement('span');
  text.textContent = `${user.name} · ${roleLabel}`;
  infoEl.append(avatar, text);

  if (switcherBtn && switcherLabel) {
    const hasGroups = (user.groups?.length || 0) > 0 || Boolean(user.groupId);
    switcherBtn.classList.toggle('hidden', !hasGroups);
    const displayGroupName = activeMeta?.name || activeGroup?.groupName || user.groupName || user.groupId || 'Chọn nhóm';
    switcherLabel.textContent = isAllMode
      ? `Tất cả nhóm (${user.groups.length})`
      : displayGroupName;
    if (switcherAvatarHost) {
      switcherAvatarHost.innerHTML = '';
      if (!hasGroups) {
        switcherAvatarHost.classList.add('hidden');
      } else if (isAllMode) {
        switcherAvatarHost.classList.remove('hidden');
        switcherAvatarHost.appendChild(createIcon('apps', 'ms-xs'));
      } else {
        switcherAvatarHost.classList.remove('hidden');
        switcherAvatarHost.appendChild(createGroupAvatar(activeMeta, 'avatar-2xs', displayGroupName));
      }
    }
  }

  if (teamBtn) {
    teamBtn.classList.remove('hidden');
  }
}

export function renderGroupSwitcherModal(user, selectedScopeId, onSelect, groupMetaMap = null) {
  const listEl = document.getElementById('group-switcher-list');
  if (!listEl) return;
  listEl.innerHTML = '';

  const rawGroups = Array.isArray(user?.groups) ? user.groups : [];
  const groups = [...new Map(rawGroups.filter((g) => g?.groupId).map((g) => [g.groupId, g])).values()];
  if (groups.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'Bạn chưa tham gia nhóm nào. Bấm "Thêm nhóm" để tạo hoặc nhập mã mời.';
    listEl.appendChild(empty);
    return;
  }

  const makeRow = ({ id, name, meta, groupMeta = null, isAll = false }) => {
    const active = selectedScopeId === id;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `group-switch-item ${active ? 'active' : ''} ${isAll ? 'is-all' : ''}`.trim();

    const main = document.createElement('div');
    main.className = 'group-switch-main';

    const badge = isAll
      ? (() => {
          const b = document.createElement('span');
          b.className = 'group-switch-badge';
          b.appendChild(createIcon('apps', 'ms-sm'));
          return b;
        })()
      : createGroupAvatar(groupMeta, 'group-switch-badge', name);

    const text = document.createElement('div');
    text.className = 'group-switch-text';
    const nameEl = document.createElement('div');
    nameEl.className = 'group-switch-name';
    nameEl.textContent = name;
    const metaEl = document.createElement('div');
    metaEl.className = 'group-switch-meta';
    metaEl.textContent = meta;
    text.append(nameEl, metaEl);

    main.append(badge, text);
    btn.appendChild(main);

    if (active) {
      const check = createIcon('check_circle', 'group-switch-check');
      btn.appendChild(check);
    }

    btn.addEventListener('click', () => onSelect(id));
    return btn;
  };

  if (groups.length >= 2) {
    listEl.appendChild(
      makeRow({
        id: 'ALL_MY_GROUPS',
        name: 'Tất cả nhóm của tôi',
        meta: `Xem lịch của bạn gộp từ cả ${groups.length} nhóm`,
        isAll: true
      })
    );
  }

  const appendGroupList = (items, heading = '') => {
    if (!items.length) return;
    if (heading) {
      const lbl = document.createElement('div');
      lbl.className = 'group-switcher-section-label';
      lbl.textContent = heading;
      listEl.appendChild(lbl);
    }
    for (const g of items) {
      const roleLabel = formatRoleLabel(g.role);
      const metaObj = groupMetaMap?.get(g.groupId) || null;
      const gName = metaObj?.name || g.groupName || g.groupId;
      listEl.appendChild(
        makeRow({
          id: g.groupId,
          name: gName,
          meta: `${roleLabel} · Mã ${g.groupId}`,
          groupMeta: metaObj
        })
      );
    }
  };

  const leaderGroups = groups.filter((g) => g.role === 'leader');
  const memberGroups = groups.filter((g) => g.role !== 'leader');
  if (leaderGroups.length > 0 && memberGroups.length > 0) {
    appendGroupList(leaderGroups, 'Nhóm bạn quản lý');
    appendGroupList(memberGroups, 'Nhóm tham gia');
  } else {
    appendGroupList(groups);
  }
}

export function renderMemberFilterBar(users, selectedFilterUid, onSelect) {
  const bar = document.getElementById('member-filter-bar');
  if (!bar) return;
  bar.innerHTML = '';

  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = `filter-chip ${selectedFilterUid === 'ALL' ? 'active' : ''}`;
  allBtn.textContent = 'Tất cả nhóm';
  allBtn.addEventListener('click', () => onSelect('ALL'));
  bar.appendChild(allBtn);

  for (const u of users) {
    if (u.active === false) continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `filter-chip ${selectedFilterUid === u.uid ? 'active' : ''}`;

    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.backgroundColor = u.color || '#db2777';

    const label = document.createElement('span');
    label.textContent = u.name || u.email;

    btn.append(dot, label);
    btn.addEventListener('click', () => onSelect(u.uid));
    bar.appendChild(btn);
  }
}

export function renderCalendar({
  year,
  month,
  selectedDate,
  appointments,
  usersMap,
  filterUid,
  onlyBookedDays = false,
  onSelectDate
}) {
  const monthLabel = document.getElementById('period-label');
  const grid = document.getElementById('calendar-grid');
  if (!grid || !monthLabel) return;

  monthLabel.textContent = formatMonthTitleVN(year, month);
  grid.innerHTML = '';

  const todayStr = getTodayVN();
  const cells = buildMonthGrid(year, month);

  const activeByDate = new Map();
  for (const appt of appointments) {
    if (appt.status !== 'active') continue;
    if (filterUid !== 'ALL' && appt.assigneeId !== filterUid) continue;
    if (!activeByDate.has(appt.date)) {
      activeByDate.set(appt.date, []);
    }
    activeByDate.get(appt.date).push(appt);
  }

  for (const cell of cells) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'day-cell';
    if (!cell.inCurrentMonth) btn.classList.add('other-month');
    if (cell.dateStr === todayStr) btn.classList.add('today');
    if (cell.dateStr === selectedDate) btn.classList.add('selected');
    btn.setAttribute('aria-label', cell.dateStr);

    const num = document.createElement('span');
    num.className = 'day-number';
    num.textContent = String(cell.day);
    btn.appendChild(num);

    const holidayName = getExactHolidayLabel(cell.dateStr);
    if (holidayName) {
      btn.classList.add('holiday');
      const hTag = document.createElement('span');
      hTag.className = 'month-holiday-tag';
      hTag.textContent = holidayName;
      btn.appendChild(hTag);
    }

    const dayAppts = activeByDate.get(cell.dateStr) || [];
    if (onlyBookedDays && dayAppts.length === 0) {
      btn.classList.add('is-dimmed');
    }
    if (dayAppts.length > 0) {
      const dots = document.createElement('div');
      dots.className = 'day-dots';
      const maxDots = 4;
      dayAppts.slice(0, maxDots).forEach((appt) => {
        const dot = document.createElement('span');
        dot.className = 'day-dot';
        const owner = usersMap.get(appt.assigneeId);
        dot.style.backgroundColor = owner?.color || '#db2777';
        dots.appendChild(dot);
      });
      if (dayAppts.length > maxDots) {
        const more = document.createElement('span');
        more.className = 'day-more';
        more.textContent = `+${dayAppts.length - maxDots}`;
        dots.appendChild(more);
      }
      btn.appendChild(dots);
    }

    btn.addEventListener('click', () => onSelectDate(cell.dateStr));
    grid.appendChild(btn);
  }
}

export function renderDayDetail({
  selectedDate,
  appointments,
  usersMap,
  currentUser,
  filterUid,
  showCancelled,
  onlyBookedDays = false,
  onJumpToDate = null,
  onEdit,
  onCancel,
  onSlotClick
}) {
  const titleEl = document.getElementById('selected-date-title');
  const countEl = document.getElementById('selected-date-count');
  const container = document.getElementById('day-appointments-list');
  if (!titleEl || !countEl || !container) return;

  titleEl.textContent = formatFullDateVN(selectedDate);

  const dayList = appointments
    .filter((a) => a.date === selectedDate)
    .filter((a) => filterUid === 'ALL' || a.assigneeId === filterUid)
    .filter((a) => showCancelled || a.status === 'active')
    .sort((a, b) => (a.startMin || 0) - (b.startMin || 0));

  const activeList = dayList.filter((a) => a.status === 'active');
  countEl.textContent = `${activeList.length} lịch đang hoạt động`;

  let sang = 0;
  let chieu = 0;
  let toi = 0;
  for (const a of activeList) {
    const label = getSessionLabel(a.startMin || 0);
    if (label === 'Sáng') sang++;
    else if (label === 'Chiều') chieu++;
    else toi++;
  }
  const sangEl = document.getElementById('count-sang');
  const chieuEl = document.getElementById('count-chieu');
  const toiEl = document.getElementById('count-toi');
  if (sangEl) sangEl.textContent = String(sang);
  if (chieuEl) chieuEl.textContent = String(chieu);
  if (toiEl) toiEl.textContent = String(toi);

  let minHour = 4;
  let maxHour = 23;
  for (const a of dayList) {
    if (typeof a.startMin === 'number') {
      minHour = Math.min(minHour, Math.floor(a.startMin / 60));
    }
    if (typeof a.endMin === 'number') {
      maxHour = Math.max(maxHour, Math.ceil(a.endMin / 60));
    }
  }
  timelineStartHour = minHour;
  timelineEndHour = Math.min(24, Math.max(23, maxHour));

  const totalHours = timelineEndHour - timelineStartHour;
  const totalHeight = totalHours * PX_PER_HOUR;
  const startOffsetMin = timelineStartHour * 60;

  container.innerHTML = '';

  const board = document.createElement('div');
  board.className = 'timeline-board';
  board.style.height = `${totalHeight}px`;

  const hoursCol = document.createElement('div');
  hoursCol.className = 'timeline-hours';
  hoursCol.style.height = `${totalHeight}px`;

  const canvas = document.createElement('div');
  canvas.className = 'timeline-canvas';
  canvas.style.height = `${totalHeight}px`;

  const bands = [
    { cls: 'morning', label: 'Buổi sáng', from: Math.max(timelineStartHour, 4), to: Math.min(timelineEndHour, 12) },
    { cls: 'afternoon', label: 'Buổi chiều', from: Math.max(timelineStartHour, 12), to: Math.min(timelineEndHour, 18) },
    { cls: 'evening', label: 'Buổi tối', from: Math.max(timelineStartHour, 18), to: timelineEndHour }
  ];
  for (const b of bands) {
    if (b.to <= b.from) continue;
    const band = document.createElement('div');
    band.className = `period-band ${b.cls}`;
    band.style.top = `${(b.from - timelineStartHour) * PX_PER_HOUR}px`;
    band.style.height = `${(b.to - b.from) * PX_PER_HOUR}px`;
    const tag = document.createElement('span');
    tag.className = 'period-tag';
    tag.textContent = b.label;
    band.appendChild(tag);
    canvas.appendChild(band);
  }

  for (let h = timelineStartHour; h <= timelineEndHour; h++) {
    const topPx = (h - timelineStartHour) * PX_PER_HOUR;
    if (h < timelineEndHour) {
      const lbl = document.createElement('div');
      lbl.className = `timeline-hour-label ${h === timelineStartHour ? 'first' : ''}`;
      lbl.style.top = `${topPx}px`;
      lbl.textContent = `${String(h).padStart(2, '0')}:00`;
      hoursCol.appendChild(lbl);

      const halfLine = document.createElement('div');
      halfLine.className = 'timeline-half-line';
      halfLine.style.top = `${topPx + PX_PER_HOUR / 2}px`;
      canvas.appendChild(halfLine);
    }

    const line = document.createElement('div');
    line.className = 'timeline-hour-line';
    line.style.top = `${topPx}px`;
    canvas.appendChild(line);
  }

  canvas.addEventListener('click', (e) => {
    if (e.target.closest('.timeline-event')) return;
    if (!onSlotClick) return;
    const rect = canvas.getBoundingClientRect();
    const clickY = Math.max(0, e.clientY - rect.top);
    const clickedHour = Math.min(22, Math.max(0, timelineStartHour + Math.floor(clickY / PX_PER_HOUR)));
    onSlotClick(clickedHour);
  });

  const layoutItems = layoutTimelineEvents(dayList);
  for (const item of layoutItems) {
    const { appt, col, totalCols } = item;
    const owner = usersMap.get(appt.assigneeId);
    const ownerColor = owner?.color || '#db2777';
    const ownerName = owner?.name || 'Thành viên';
    const isCancelled = appt.status === 'cancelled';

    const startMin = typeof appt.startMin === 'number' ? appt.startMin : 480;
    const endMin = typeof appt.endMin === 'number' ? appt.endMin : startMin + 60;
    const topPx = Math.max(0, startMin - startOffsetMin);
    const heightPx = Math.max(30, endMin - startMin);

    const card = document.createElement('button');
    card.type = 'button';
    card.className = `timeline-event ${isCancelled ? 'cancelled' : ''}`;
    card.style.top = `${topPx}px`;
    card.style.height = `${heightPx}px`;
    card.style.left = `calc(${(col / totalCols) * 100}% + 3px)`;
    card.style.width = `calc(${(1 / totalCols) * 100}% - 6px)`;
    card.style.borderLeftColor = ownerColor;
    card.style.backgroundColor = hexToRgba(ownerColor, isCancelled ? 0.08 : 0.14);

    const timeEl = document.createElement('div');
    timeEl.className = 'timeline-event-time';
    timeEl.textContent = `${appt.startTime}–${appt.endTime}${isCancelled ? ' (Đã huỷ)' : ''}`;

    const title = document.createElement('div');
    title.className = 'timeline-event-title';
    title.textContent = `${appt.customerName} · ${ownerName}`;

    card.append(timeEl, title);

    if (heightPx >= 52) {
      const sub = document.createElement('div');
      sub.className = 'timeline-event-sub';
      sub.textContent = `${appt.service} · ${appt.location}`;
      card.appendChild(sub);
    }

    card.addEventListener('click', (e) => {
      e.stopPropagation();
      openDetailModal(appt, usersMap, currentUser, onEdit, onCancel);
    });

    canvas.appendChild(card);
  }

  board.append(hoursCol, canvas);
  container.appendChild(board);

  updateCurrentTimeLine(selectedDate);
}

function groupOverlappingClusters(events) {
  const sorted = [...events].sort((a, b) => (a.startMin || 0) - (b.startMin || 0));
  const clusters = [];
  let current = [];
  let clusterEnd = -1;

  for (const appt of sorted) {
    const start = typeof appt.startMin === 'number' ? appt.startMin : 480;
    const end = typeof appt.endMin === 'number' ? appt.endMin : start + 60;
    if (current.length > 0 && start >= clusterEnd) {
      clusters.push(current);
      current = [];
      clusterEnd = -1;
    }
    current.push(appt);
    clusterEnd = Math.max(clusterEnd, end);
  }
  if (current.length > 0) clusters.push(current);
  return clusters;
}

function hexToRgba(hex, alpha) {
  const clean = (hex || '#db2777').replace('#', '');
  if (clean.length !== 6) return `rgba(219, 39, 119, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function scrollWeekToDate(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) return;
  pendingWeekScrollDate = dateStr;
  awaitingBookedWeek = null;
  if (weekScrollFrame !== null) cancelAnimationFrame(weekScrollFrame);
  weekScrollFrame = requestAnimationFrame(() => {
    weekScrollFrame = requestAnimationFrame(() => {
      weekScrollFrame = null;
      if (pendingWeekScrollDate !== dateStr) return;
      const wrapper = document.getElementById('week-timetable-view');
      const container = document.getElementById('week-timetable');
      if (!wrapper || !container || wrapper.clientWidth === 0) return;
      const targetHead = container.querySelector(`.wt-day-head[data-date="${dateStr}"]`);
      const corner = container.querySelector('.wt-corner');
      if (!targetHead) return;
      const timeColWidth = corner?.offsetWidth || 44;
      const position = wrapper.scrollLeft + targetHead.getBoundingClientRect().left
        - wrapper.getBoundingClientRect().left - wrapper.clientLeft - timeColWidth;
      const left = Math.min(Math.max(0, position), Math.max(0, wrapper.scrollWidth - wrapper.clientWidth));
      const appointmentTop = Number(targetHead.dataset.scrollTop);
      const top = targetHead.dataset.scrollTop !== undefined && Number.isFinite(appointmentTop) ? appointmentTop : wrapper.scrollTop;
      wrapper.scrollTo({ left, top, behavior: 'instant' });
      lastScrolledWeekKey = getWeekDays(dateStr)[0]?.dateStr || '';
      pendingWeekScrollDate = null;
    });
  });
}

export function renderWeekTimetable({
  anchorDate,
  appointments,
  usersMap,
  currentUser,
  filterUid,
  showCancelled,
  onlyBookedDays = false,
  groupNamesMap = null,
  onJumpToDate = null,
  onEdit,
  onCancel,
  onSlotClick
}) {
  const container = document.getElementById('week-timetable');
  const wrapper = document.getElementById('week-timetable-view');
  const previousScrollLeft = wrapper?.scrollLeft || 0;
  const periodLabel = document.getElementById('period-label');
  if (!container || !periodLabel) return;
  container.dataset.layout = onlyBookedDays ? 'booked' : 'grid';
  if (wrapper) wrapper.dataset.layout = container.dataset.layout;

  if (onlyBookedDays) {
    if (wrapper) wrapper.scrollLeft = 0;
    periodLabel.textContent = 'Tổng hợp các tuần có lịch';
    container.innerHTML = '';
    const filteredAll = appointments
      .filter((a) => filterUid === 'ALL' || a.assigneeId === filterUid)
      .filter((a) => showCancelled || a.status === 'active')
      .slice()
      .sort((a, b) => (a.date !== b.date ? a.date.localeCompare(b.date) : (a.startMin || 0) - (b.startMin || 0)));

    if (filteredAll.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.style.padding = '36px 16px';
      empty.textContent = 'Chưa có tuần nào có lịch.';
      container.appendChild(empty);
      return;
    }

    const weeksMap = new Map();
    for (const appt of filteredAll) {
      const wDays = getWeekDays(appt.date);
      const wKey = wDays[0].dateStr;
      if (!weeksMap.has(wKey)) {
        weeksMap.set(wKey, { label: formatWeekRangeVN(wDays), days: new Map(), count: 0 });
      }
      const wObj = weeksMap.get(wKey);
      wObj.count += 1;
      if (!wObj.days.has(appt.date)) wObj.days.set(appt.date, []);
      wObj.days.get(appt.date).push(appt);
    }

    const wrap = document.createElement('div');
    wrap.className = 'booked-weeks-wrap';

    for (const [wKey, week] of weeksMap) {
      const weekCard = document.createElement('section');
      weekCard.className = 'booked-week-group';

      const wHead = document.createElement('div');
      wHead.className = 'booked-week-head';
      wHead.title = 'Bấm để chuyển tới tuần này';
      wHead.addEventListener('click', () => {
        const firstDate = week.days.keys().next().value || wKey;
        if (onJumpToDate) onJumpToDate(firstDate);
      });
      const wTitle = document.createElement('span');
      wTitle.textContent = `Tuần ${week.label}`;
      const wBadge = document.createElement('span');
      wBadge.className = 'booked-week-count';
      wBadge.textContent = `${week.count} lịch`;
      wHead.append(wTitle, wBadge);
      weekCard.appendChild(wHead);

      for (const [dateStr, dayAppts] of week.days) {
        const dayBlock = document.createElement('div');
        dayBlock.className = 'booked-day-block';

        const dTitle = document.createElement('div');
        dTitle.className = 'booked-day-title';
        dTitle.title = 'Bấm để mở đúng ngày này trên lịch';
        dTitle.addEventListener('click', () => {
          if (onJumpToDate) onJumpToDate(dateStr);
        });
        dTitle.textContent = formatFullDateVN(dateStr);
        const holidayName = getExactHolidayLabel(dateStr);
        if (holidayName) {
          const hSpan = document.createElement('span');
          hSpan.className = 'wt-holiday-pill';
          hSpan.textContent = holidayName;
          dTitle.appendChild(hSpan);
        }
        dayBlock.appendChild(dTitle);

        const list = document.createElement('div');
        list.className = 'booked-day-list';
        for (const appt of dayAppts) {
          const assignee = usersMap.get(appt.assigneeId);
          const color = assignee?.color || '#be185d';
          const item = document.createElement('button');
          item.type = 'button';
          item.className = `booked-appt-item ${appt.status === 'cancelled' ? 'cancelled' : ''}`;
          item.style.borderLeftColor = color;
          item.title = 'Xem chi tiết lịch hẹn';
          item.addEventListener('click', () => {
            openDetailModal(appt, usersMap, currentUser, onEdit, onCancel);
          });

          const timeEl = document.createElement('div');
          timeEl.className = 'booked-appt-time';
          timeEl.textContent = `${appt.startTime} – ${appt.endTime}`;

          const mainEl = document.createElement('div');
          mainEl.className = 'booked-appt-main';
          const titleEl = document.createElement('div');
          titleEl.className = 'booked-appt-title';
          titleEl.textContent = appt.customerName || 'Khách';
          const serviceEl = document.createElement('div');
          serviceEl.className = 'booked-appt-service';
          serviceEl.textContent = appt.service || '';
          const metaEl = document.createElement('div');
          metaEl.className = 'booked-appt-meta';
          const groupTag = groupNamesMap && appt.groupId ? `[${groupNamesMap.get(appt.groupId) || appt.groupId}]` : '';
          metaEl.textContent = [groupTag, appt.location, assignee?.name, appt.price ? formatVND(appt.price) : '']
            .filter(Boolean)
            .join(' · ');
          mainEl.append(titleEl, serviceEl, metaEl);

          item.append(timeEl, mainEl, createIcon('chevron_right', 'booked-appt-arrow'));
          list.appendChild(item);
        }
        dayBlock.appendChild(list);
        weekCard.appendChild(dayBlock);
      }

      wrap.appendChild(weekCard);
    }

    container.appendChild(wrap);
    return;
  }

  const weekDays = getWeekDays(anchorDate);
  periodLabel.textContent = formatWeekRangeVN(weekDays);

  const weekDateSet = new Set(weekDays.map((d) => d.dateStr));
  const weekAppts = appointments
    .filter((a) => weekDateSet.has(a.date))
    .filter((a) => filterUid === 'ALL' || a.assigneeId === filterUid)
    .filter((a) => showCancelled || a.status === 'active');

  let minHour = 6;
  let maxHour = 21;
  for (const a of weekAppts) {
    if (typeof a.startMin === 'number') {
      minHour = Math.min(minHour, Math.floor(a.startMin / 60));
    }
    if (typeof a.endMin === 'number') {
      maxHour = Math.max(maxHour, Math.ceil(a.endMin / 60));
    }
  }
  timelineStartHour = minHour;
  timelineEndHour = Math.min(24, Math.max(21, maxHour));

  const totalHours = timelineEndHour - timelineStartHour;
  const totalHeight = totalHours * PX_PER_HOUR;
  const startOffsetMin = timelineStartHour * 60;

  container.innerHTML = '';

  const header = document.createElement('div');
  header.className = 'wt-header';

  const corner = document.createElement('div');
  corner.className = 'wt-corner';
  corner.setAttribute('aria-hidden', 'true');
  header.appendChild(corner);

  const byDate = new Map();
  for (const a of weekAppts) {
    if (!byDate.has(a.date)) byDate.set(a.date, []);
    byDate.get(a.date).push(a);
  }

  const visibleDays = onlyBookedDays
    ? weekDays.filter((d) => (byDate.get(d.dateStr) || []).length > 0)
    : weekDays;

  if (onlyBookedDays && visibleDays.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.style.padding = '36px 16px';
    empty.textContent = 'Tuần này chưa có ngày nào có lịch.';
    container.appendChild(empty);
    return;
  }

  const timeColWidth = typeof window !== 'undefined' && window.innerWidth <= 767 ? '44px' : '52px';
  const customColsCss = onlyBookedDays ? `${timeColWidth} repeat(${visibleDays.length}, minmax(130px, 1fr))` : '';
  if (customColsCss) {
    header.style.gridTemplateColumns = customColsCss;
  }

  for (const day of visibleDays) {
    const holidayName = getExactHolidayLabel(day.dateStr);
    const dayActiveCount = (byDate.get(day.dateStr) || []).filter((a) => a.status === 'active').length;

    const head = document.createElement('div');
    head.className = `wt-day-head ${day.isToday ? 'today' : ''} ${holidayName ? 'holiday' : ''}`.trim();
    head.dataset.date = day.dateStr;
    const firstAppointment = (byDate.get(day.dateStr) || []).filter(a => a.status === 'active').sort((a, b) => a.startMin - b.startMin)[0];
    if (firstAppointment) head.dataset.scrollTop = String(Math.max(0, firstAppointment.startMin - startOffsetMin - 20));
    head.title = `Bấm để đặt lịch ngày ${day.dayLabel}`;
    head.addEventListener('click', () => onSlotClick && onSlotClick(day.dateStr, 8));

    const topMeta = document.createElement('div');
    topMeta.className = 'wt-day-top-meta';

    const nameEl = document.createElement('span');
    nameEl.className = 'wt-day-name';
    nameEl.textContent = day.weekdayShort;
    topMeta.appendChild(nameEl);

    if (day.isToday) {
      const todayBadge = document.createElement('span');
      todayBadge.className = 'wt-today-pill';
      todayBadge.textContent = 'Hôm nay';
      topMeta.appendChild(todayBadge);
    }

    const dateEl = document.createElement('div');
    dateEl.className = 'wt-day-date';
    dateEl.textContent = day.dayLabel;

    head.append(topMeta, dateEl);

    if (holidayName) {
      const hPill = document.createElement('div');
      hPill.className = 'wt-holiday-pill';
      hPill.textContent = holidayName;
      head.appendChild(hPill);
    } else if (dayActiveCount > 0) {
      const cntEl = document.createElement('div');
      cntEl.className = 'wt-day-count';
      cntEl.textContent = `${dayActiveCount} lịch`;
      head.appendChild(cntEl);
    }

    header.appendChild(head);
  }

  const body = document.createElement('div');
  body.className = 'wt-body';
  body.style.height = `${totalHeight}px`;
  if (customColsCss) {
    body.style.gridTemplateColumns = customColsCss;
  }

  const timeCol = document.createElement('div');
  timeCol.className = 'wt-time-col';
  timeCol.style.height = `${totalHeight}px`;

  for (let h = timelineStartHour; h < timelineEndHour; h++) {
    const tick = document.createElement('div');
    tick.className = `wt-hour-tick ${h === timelineStartHour ? 'first' : ''}`;
    tick.style.top = `${(h - timelineStartHour) * PX_PER_HOUR}px`;
    tick.textContent = `${String(h).padStart(2, '0')}:00`;
    timeCol.appendChild(tick);
  }
  body.appendChild(timeCol);

  for (const day of visibleDays) {
    const holidayName = getExactHolidayLabel(day.dateStr);
    const col = document.createElement('div');
    col.className = `wt-day-col ${day.isToday ? 'today' : ''} ${holidayName ? 'holiday' : ''}`.trim();
    col.style.height = `${totalHeight}px`;
    if (day.isToday) col.dataset.todayCol = '1';

    for (let h = timelineStartHour; h < timelineEndHour; h++) {
      const topPx = (h - timelineStartHour) * PX_PER_HOUR;
      const line = document.createElement('div');
      line.className = 'wt-grid-line';
      line.style.top = `${topPx}px`;
      col.appendChild(line);

      const half = document.createElement('div');
      half.className = 'wt-grid-half-line';
      half.style.top = `${topPx + PX_PER_HOUR / 2}px`;
      col.appendChild(half);
    }

    col.addEventListener('click', (e) => {
      if (e.target.closest('.wt-event')) return;
      if (!onSlotClick) return;
      const rect = col.getBoundingClientRect();
      const y = Math.max(0, e.clientY - rect.top);
      const clickedHour = Math.min(22, Math.max(0, timelineStartHour + Math.floor(y / PX_PER_HOUR)));
      onSlotClick(day.dateStr, clickedHour);
    });

    const clusters = groupOverlappingClusters(byDate.get(day.dateStr) || []);
    if (clusters.length === 0) {
      const emptyLabel = document.createElement('div');
      emptyLabel.className = 'wt-empty-day';
      emptyLabel.textContent = 'Lịch trống';
      col.appendChild(emptyLabel);
    }

    for (const cluster of clusters) {
      const firstStart = typeof cluster[0].startMin === 'number' ? cluster[0].startMin : 480;
      const clusterKey = `${day.dateStr}_${firstStart}`;
      let activeIdx = clusterIndexMap.get(clusterKey) || 0;
      if (activeIdx >= cluster.length) activeIdx = 0;

      const ev = document.createElement('div');
      ev.setAttribute('role', 'button');
      ev.tabIndex = 0;

      const activeRanges = cluster
        .filter((a) => a.status !== 'cancelled')
        .map((a) => [typeof a.startMin === 'number' ? a.startMin : 480, typeof a.endMin === 'number' ? a.endMin : 540]);
      ev.dataset.activeRanges = JSON.stringify(activeRanges);

      const renderActiveCard = () => {
        const appt = cluster[activeIdx];
        const owner = usersMap.get(appt.assigneeId);
        const ownerColor = owner?.color || '#db2777';
        const ownerName = owner?.name || 'Thành viên';
        const isCancelled = appt.status === 'cancelled';

        const startMin = typeof appt.startMin === 'number' ? appt.startMin : 480;
        const endMin = typeof appt.endMin === 'number' ? appt.endMin : startMin + 60;
        const topPx = Math.max(0, startMin - startOffsetMin);
        const heightPx = Math.max(44, endMin - startMin);
        const isCompact = heightPx <= 72 || (cluster.length > 1 && heightPx <= 90);

        ev.className = `wt-event ${isCancelled ? 'cancelled' : ''} ${cluster.length > 1 ? 'wt-event-stacked' : ''} ${isCompact ? 'wt-event-compact' : ''}`.trim();
        ev.style.top = `${topPx}px`;
        ev.style.height = `${heightPx}px`;
        ev.style.left = '4px';
        ev.style.width = 'calc(100% - 8px)';
        ev.style.borderLeftColor = ownerColor;
        ev.style.backgroundColor = hexToRgba(ownerColor, isCancelled ? 0.08 : 0.16);
        ev.innerHTML = '';

        if (cluster.length > 1) {
          const overlapBar = document.createElement('div');
          overlapBar.className = 'wt-overlap-bar';

          const warnBadge = document.createElement('span');
          warnBadge.className = 'wt-overlap-badge';
          warnBadge.append(createIcon('warning', 'ms-xs'), ` Trùng (${cluster.length})`);

          const swapBtn = document.createElement('button');
          swapBtn.type = 'button';
          swapBtn.className = 'wt-swap-btn';
          swapBtn.title = 'Chuyển đổi qua lại giữa các lịch trùng giờ';
          swapBtn.append(createIcon('swap_horiz', 'ms-sm'), ` ${activeIdx + 1}/${cluster.length}`);
          swapBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            activeIdx = (activeIdx + 1) % cluster.length;
            clusterIndexMap.set(clusterKey, activeIdx);
            renderActiveCard();
          });

          overlapBar.append(warnBadge, swapBtn);
          ev.appendChild(overlapBar);
        }

        const titleWrap = document.createElement('div');
        titleWrap.className = 'wt-event-title-wrap';
        titleWrap.appendChild(createAvatar(owner || { name: ownerName, color: ownerColor }, 'avatar-xs'));

        const title = document.createElement('div');
        title.className = 'wt-event-title';
        title.textContent = `${appt.customerName}${isCancelled ? ' (Huỷ)' : ''}`;
        titleWrap.appendChild(title);

        if (groupNamesMap && appt.groupId) {
          const gBadge = document.createElement('span');
          gBadge.className = 'wt-group-tag';
          gBadge.textContent = groupNamesMap.get(appt.groupId) || appt.groupId;
          titleWrap.appendChild(gBadge);
        }

        const timeRow = document.createElement('div');
        timeRow.className = 'wt-event-row wt-event-row-icon';
        timeRow.append(createIcon('schedule', 'ms-xs'), `${appt.startTime} - ${appt.endTime}`);

        ev.append(titleWrap, timeRow);

        const overlapOverhead = cluster.length > 1 ? 26 : 0;
        const effectiveHeightPx = heightPx - overlapOverhead;

        if (effectiveHeightPx >= 62) {
          const serviceRow = document.createElement('div');
          serviceRow.className = 'wt-event-row wt-event-row-icon';
          serviceRow.append(createIcon('brush', 'ms-xs'), appt.service);
          ev.appendChild(serviceRow);
        }
        if (effectiveHeightPx >= 82) {
          const locRow = document.createElement('div');
          locRow.className = 'wt-event-row wt-event-row-icon';
          locRow.append(createIcon('location_on', 'ms-xs'), appt.location);
          ev.appendChild(locRow);
        }
        if (effectiveHeightPx >= 104) {
          const ownerRow = document.createElement('div');
          ownerRow.className = 'wt-event-row wt-event-row-icon';
          const priceText = appt.price ? ` · ${formatVND(appt.price)}` : '';
          ownerRow.append(createIcon('person', 'ms-xs'), `${ownerName}${priceText}`);
          ev.appendChild(ownerRow);
        }
      };

      ev.addEventListener('click', (e) => {
        e.stopPropagation();
        const currentAppt = cluster[activeIdx];
        const peers = cluster.filter((a) => a.id !== currentAppt.id);
        openDetailModal(currentAppt, usersMap, currentUser, onEdit, onCancel, peers);
      });

      renderActiveCard();
      col.appendChild(ev);
    }

    body.appendChild(col);
  }

  container.append(header, body);
  updateCurrentTimeLine();

  const weekKey = weekDays[0]?.dateStr || '';
  if (wrapper) wrapper.scrollLeft = previousScrollLeft;
  const firstBooked = weekAppts.filter(a => a.status === 'active').sort((a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin)[0];
  if (awaitingBookedWeek === weekKey && firstBooked) {
    scrollWeekToDate(firstBooked.date);
    return;
  }
  if (pendingWeekScrollDate && weekDateSet.has(pendingWeekScrollDate)) {
    scrollWeekToDate(pendingWeekScrollDate);
  } else if (lastScrolledWeekKey !== weekKey || awaitingBookedWeek === weekKey) {
    if (lastScrolledWeekKey !== weekKey || firstBooked) scrollWeekToDate(firstBooked?.date || anchorDate);
    if (!firstBooked) awaitingBookedWeek = weekKey;
  }
}

export function updateCurrentTimeLine() {
  const existingLine = document.getElementById('current-time-line');
  if (existingLine) existingLine.remove();
  const existingBadge = document.getElementById('current-time-badge');
  if (existingBadge) existingBadge.remove();

  const body = document.querySelector('#week-timetable .wt-body');
  const timeCol = document.querySelector('#week-timetable .wt-time-col');
  if (!body || !timeCol) return;

  const { minutes, label } = getCurrentTimeVN();
  const events = [...document.querySelectorAll('#week-timetable .wt-event')];
  const hasActiveNow = events.some((ev) => {
    try {
      const ranges = JSON.parse(ev.dataset.activeRanges || '[]');
      return ranges.some(([s, e]) => minutes >= s && minutes <= e);
    } catch (_) {
      return false;
    }
  });

  if (!hasActiveNow) return;

  const startMin = timelineStartHour * 60;
  const endMin = timelineEndHour * 60;
  if (minutes < startMin || minutes > endMin) return;

  const topPx = minutes - startMin;

  const line = document.createElement('div');
  line.id = 'current-time-line';
  line.className = 'current-time-line';
  line.style.top = `${topPx}px`;

  const dot = document.createElement('span');
  dot.className = 'current-time-dot';
  line.appendChild(dot);
  body.appendChild(line);

  const badge = document.createElement('span');
  badge.id = 'current-time-badge';
  badge.className = 'current-time-badge';
  badge.style.top = `${topPx}px`;
  badge.textContent = label;
  timeCol.appendChild(badge);
}

export function scrollToTimelineHour(hour) {
  const scroller = document.getElementById('day-appointments-list');
  if (!scroller) return;
  const targetTop = Math.max(0, (hour - timelineStartHour) * PX_PER_HOUR - 12);
  scroller.scrollTo({ top: targetTop, behavior: 'smooth' });
}

export function scrollToCurrentTime() {
  const { minutes } = getCurrentTimeVN();
  const scroller = document.getElementById('day-appointments-list');
  if (!scroller) return;
  const targetTop = Math.max(0, minutes - timelineStartHour * 60 - 120);
  scroller.scrollTo({ top: targetTop, behavior: 'smooth' });
}

export function openDetailModal(appt, usersMap, currentUser, onEdit, onCancel, overlappingPeers = []) {
  const body = document.getElementById('detail-modal-body');
  const actions = document.getElementById('detail-modal-actions');
  if (!body || !actions) return;

  const owner = usersMap.get(appt.assigneeId);
  const ownerColor = owner?.color || '#db2777';
  const ownerName = owner?.name || 'Thành viên';
  const isCancelled = appt.status === 'cancelled';
  const groupEntry = currentUser?.groups?.find((g) => g.groupId === appt.groupId) ||
    (currentUser?.groupId === appt.groupId ? { groupId: currentUser.groupId, groupName: currentUser.groupName, role: currentUser.role } : null);
  const canManage = groupEntry?.role === 'leader';
  const canModify = !isCancelled && Boolean(groupEntry)
    && (canManage || appt.assigneeId === currentUser.uid);

  const session = getSessionLabel(appt.startMin || 0);

  body.innerHTML = '';

  if (overlappingPeers.length > 0) {
    const warnBox = document.createElement('div');
    warnBox.className = 'detail-overlap-warn';
    const names = overlappingPeers
      .map((p) => {
        const pOwner = usersMap.get(p.assigneeId)?.name || 'Thành viên';
        return `${pOwner} (${p.customerName}, ${p.startTime}–${p.endTime})`;
      })
      .join('; ');
    warnBox.textContent = `⚠️ Đang trùng khung giờ với: ${names}`;
    body.appendChild(warnBox);
  }

  const rows = [
    ...(groupEntry && (currentUser?.groups?.length || 0) > 1
      ? [{ label: 'Nhóm', icon: 'group', value: groupEntry.groupName || appt.groupId }]
      : []),
    { label: 'Người phụ trách', value: ownerName, icon: 'account_circle', ownerObj: owner || { name: ownerName, color: ownerColor } },
    {
      label: 'Thời gian',
      icon: 'schedule',
      value: `${formatFullDateVN(appt.date)} · ${appt.startTime} – ${appt.endTime} (Buổi ${session})`
    },
    { label: 'Trạng thái', icon: isCancelled ? 'cancel' : 'check_circle', value: isCancelled ? 'Đã huỷ' : 'Đang hoạt động' },
    { label: 'Tên khách', icon: 'person', value: appt.customerName },
    { label: 'Số điện thoại', icon: 'call', value: appt.customerPhone, tel: appt.customerPhone },
    { label: 'Dịch vụ', icon: 'brush', value: appt.service },
    { label: 'Giá tiền', icon: 'payments', value: formatVND(appt.price) },
    { label: 'Địa điểm', icon: 'location_on', value: appt.location }
  ];

  if (isCancelled && appt.cancelReason) {
    rows.push({ label: 'Lý do huỷ', icon: 'info', value: appt.cancelReason });
  }

  for (const r of rows) {
    const rowEl = document.createElement('div');
    rowEl.className = 'detail-row';

    const lbl = document.createElement('span');
    lbl.className = 'detail-label';
    lbl.append(createIcon(r.icon, 'ms-xs'), ` ${r.label}`);

    const val = document.createElement('span');
    val.className = 'detail-value';

    if (r.ownerObj) {
      const badge = document.createElement('span');
      badge.className = 'badge badge-assignee';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = r.value;
      badge.append(createAvatar(r.ownerObj, 'avatar-xs'), nameSpan);
      val.appendChild(badge);
    } else if (r.tel) {
      const link = document.createElement('a');
      link.href = `tel:${r.tel}`;
      link.textContent = r.value;
      val.appendChild(link);
    } else {
      val.textContent = r.value;
    }

    rowEl.append(lbl, val);
    body.appendChild(rowEl);
  }

  actions.innerHTML = '';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'btn btn-outline';
  closeBtn.textContent = 'Đóng';
  closeBtn.addEventListener('click', () => closeModal('detail-modal'));
  actions.appendChild(closeBtn);

  if (canModify) {
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-primary';
    editBtn.textContent = 'Sửa';
    editBtn.addEventListener('click', () => {
      closeModal('detail-modal');
      onEdit(appt);
    });

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-danger-outline';
    cancelBtn.textContent = 'Huỷ lịch';
    cancelBtn.addEventListener('click', () => {
      closeModal('detail-modal');
      onCancel(appt);
    });

    actions.append(editBtn, cancelBtn);
  }

  if (canManage) {
    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'btn btn-danger';
    deleteBtn.textContent = 'Xóa lịch';
    deleteBtn.addEventListener('click', () => {
      document.dispatchEvent(new CustomEvent('delete-appointment', { detail: appt }));
    });
    actions.appendChild(deleteBtn);
  }

  openModal('detail-modal');
}

export function populateAssigneeSelect(users, currentUser, selectedUid) {
  const select = document.getElementById('appt-assignee');
  if (!select) return;
  select.innerHTML = '';

  const activeUsers = users.filter((u) => u.active !== false);

  if (currentUser.role !== 'leader') {
    const opt = document.createElement('option');
    opt.value = currentUser.uid;
    opt.textContent = `${currentUser.name} (Bạn)`;
    select.appendChild(opt);
    select.value = currentUser.uid;
    select.disabled = true;
    return;
  }

  select.disabled = false;
  for (const u of activeUsers) {
    const opt = document.createElement('option');
    opt.value = u.uid;
    opt.textContent = u.uid === currentUser.uid ? `${u.name} (Bạn)` : u.name;
    select.appendChild(opt);
  }
  if (selectedUid) {
    select.value = selectedUid;
  }
}

export function renderTeamMembersList(users, currentUser, onUpdateMember, searchQuery = '', onRemoveMember = null) {
  const container = document.getElementById('team-members-list');
  const countBadge = document.getElementById('team-count-badge');
  if (countBadge) countBadge.textContent = String(users.length);
  if (!container) return;
  container.innerHTML = '';

  const q = (searchQuery || '').trim().toLowerCase();
  const filtered = q
    ? users.filter(
        (u) =>
          (u.name || '').toLowerCase().includes(q) ||
          (u.email || '').toLowerCase().includes(q)
      )
    : users;

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'Không tìm thấy thành viên phù hợp.';
    container.appendChild(empty);
    return;
  }

  const isLeader = currentUser.role === 'leader';
  const isDeputy = currentUser.role === 'deputy';
  const createTabBtn = document.getElementById('btn-team-tab-create');
  if (createTabBtn) createTabBtn.classList.toggle('hidden', !isLeader);

  for (const u of filtered) {
    const item = document.createElement('div');
    item.className = `team-member-item ${u.active === false ? 'locked' : ''}`;

    const info = document.createElement('div');
    info.className = 'team-member-info';

    const avatar = createAvatar(u, 'avatar-sm');

    const colorInput = document.createElement('input');
    colorInput.type = 'color';
    colorInput.className = 'team-color-input';
    colorInput.value = u.color || '#db2777';
    colorInput.title = isLeader ? 'Đổi màu hiển thị' : 'Màu hiển thị';
    colorInput.disabled = !isLeader;
    if (isLeader) {
      colorInput.addEventListener('change', () => {
        onUpdateMember(u.uid, { color: colorInput.value });
      });
    }

    const text = document.createElement('div');
    text.className = 'team-member-text';
    const nameEl = document.createElement('div');
    nameEl.className = 'team-member-name';
    nameEl.textContent = `${u.name}${u.active === false ? ' (Đã khoá xem lịch)' : ''}`;
    const emailEl = document.createElement('div');
    emailEl.className = 'team-member-email';
    const emailPart = u.email ? `${u.email} · ` : '';
    emailEl.textContent = `${emailPart}${formatRoleLabel(u.role)}`;
    text.append(nameEl, emailEl);

    info.append(avatar, colorInput, text);

    const controls = document.createElement('div');
    controls.className = 'team-member-controls';

    const canDeputyActOnTarget = isDeputy && u.role !== 'leader' && u.role !== 'deputy';
    if (u.uid !== currentUser.uid && (isLeader || canDeputyActOnTarget)) {
      const toggleActiveBtn = document.createElement('button');
      toggleActiveBtn.type = 'button';
      toggleActiveBtn.className = 'btn btn-outline btn-sm';
      toggleActiveBtn.textContent = u.active === false ? 'Mở khoá' : 'Khoá';
      toggleActiveBtn.title = 'Khóa hoặc mở khóa quyền xem lịch trong nhóm này (không khóa tài khoản)';
      toggleActiveBtn.addEventListener('click', () => {
        onUpdateMember(u.uid, { active: u.active === false });
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn btn-danger btn-sm';
      removeBtn.textContent = 'Xóa';
      removeBtn.addEventListener('click', () => {
        if (typeof onRemoveMember === 'function') {
          onRemoveMember(u);
        }
      });

      if (isLeader) {
        const isElevated = u.role === 'deputy' || u.role === 'leader';
        const roleBtn = document.createElement('button');
        roleBtn.type = 'button';
        roleBtn.className = 'btn btn-outline btn-sm';
        roleBtn.textContent = isElevated ? 'Hạ thành viên' : 'Lên phó nhóm';
        roleBtn.addEventListener('click', () => {
          onUpdateMember(u.uid, { role: isElevated ? 'member' : 'deputy' });
        });
        controls.append(roleBtn, toggleActiveBtn, removeBtn);
      } else {
        controls.append(toggleActiveBtn, removeBtn);
      }
    }

    item.append(info, controls);
    container.appendChild(item);
  }
}

export function formatVND(amount) {
  const num = Number(amount) || 0;
  return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(num)} đ`;
}

function parseTimeMinutes(timeStr) {
  if (typeof timeStr !== 'string' || !timeStr.includes(':')) return 0;
  const [h, m] = timeStr.split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

function isAppointmentFinished(appt, todayStr, nowMin) {
  if (appt.status === 'cancelled') return false;
  if (appt.date < todayStr) return true;
  if (appt.date > todayStr) return false;
  const endMin = typeof appt.endMin === 'number' ? appt.endMin : parseTimeMinutes(appt.endTime);
  return endMin <= nowMin;
}

export function renderStatsView({
  statsLabel,
  appointments,
  users,
  usersMap,
  currentUser,
  groupNamesMap = null,
  leaderGroupIds = null,
  groupMetaMap = null
}) {
  const periodLabel = document.getElementById('period-label');
  const summaryEl = document.getElementById('stats-summary');
  const breakdownEl = document.getElementById('stats-breakdown');
  if (!summaryEl || !breakdownEl) return;

  if (periodLabel && statsLabel) {
    periodLabel.textContent = statsLabel;
  }

  const todayStr = getTodayVN();
  const nowMin = getCurrentTimeVN().minutes;

  const hasAllGroups = Boolean(groupNamesMap && groupNamesMap.size > 0);
  const isLeader = hasAllGroups
    ? Boolean(leaderGroupIds && leaderGroupIds.size > 0)
    : currentUser.role === 'leader';
  const visibleAppts = hasAllGroups
    ? appointments
    : (isLeader ? appointments : appointments.filter((a) => a.assigneeId === currentUser.uid));

  const activeAppts = visibleAppts.filter((a) => a.status === 'active');
  const finishedAppts = activeAppts.filter((a) => isAppointmentFinished(a, todayStr, nowMin));
  const pendingAppts = activeAppts.filter((a) => !isAppointmentFinished(a, todayStr, nowMin));
  const cancelledAppts = visibleAppts.filter((a) => a.status === 'cancelled');
  const totalRevenue = finishedAppts.reduce((sum, a) => sum + (Number(a.price) || 0), 0);

  summaryEl.innerHTML = '';
  const summaryCards = [
    {
      label: isLeader ? 'Tổng tiền đã hoàn thành' : 'Tổng tiền đã hoàn thành',
      value: formatVND(totalRevenue)
    },
    {
      label: 'Lịch đã kết thúc',
      value: `${finishedAppts.length} lịch`
    },
    {
      label: 'Lịch chưa kết thúc',
      value: `${pendingAppts.length} lịch`
    },
    {
      label: 'Số lịch đã huỷ',
      value: `${cancelledAppts.length} lịch`
    }
  ];

  for (const c of summaryCards) {
    const card = document.createElement('div');
    card.className = 'stats-card';
    const lbl = document.createElement('span');
    lbl.className = 'stats-card-label';
    lbl.textContent = c.label;
    const val = document.createElement('span');
    val.className = 'stats-card-value';
    val.textContent = c.value;
    card.append(lbl, val);
    summaryEl.appendChild(card);
  }

  breakdownEl.innerHTML = '';

  if (hasAllGroups) {
    const groupTitle = document.createElement('h3');
    groupTitle.className = 'stats-section-title';
    groupTitle.textContent = 'Tổng hợp theo từng nhóm (chỉ tính lịch đã kết thúc)';
    breakdownEl.appendChild(groupTitle);

    const byGroup = new Map();
    for (const [gid, gName] of groupNamesMap.entries()) {
      byGroup.set(gid, {
        gid,
        name: gName || gid,
        isLeaderGroup: Boolean(leaderGroupIds?.has(gid)),
        finishedCount: 0,
        pendingCount: 0,
        cancelledCount: 0,
        total: 0
      });
    }
    for (const a of visibleAppts) {
      const gid = a.groupId || '';
      if (!gid) continue;
      if (!byGroup.has(gid)) {
        byGroup.set(gid, {
          gid,
          name: groupNamesMap.get(gid) || gid,
          isLeaderGroup: Boolean(leaderGroupIds?.has(gid)),
          finishedCount: 0,
          pendingCount: 0,
          cancelledCount: 0,
          total: 0
        });
      }
      const g = byGroup.get(gid);
      if (a.status === 'cancelled') {
        g.cancelledCount += 1;
      } else if (isAppointmentFinished(a, todayStr, nowMin)) {
        g.finishedCount += 1;
        g.total += Number(a.price) || 0;
      } else {
        g.pendingCount += 1;
      }
    }

    const groupRows = [...byGroup.values()].sort((a, b) => b.total - a.total);
    for (const g of groupRows) {
      const metaObj = groupMetaMap?.get(g.gid) || null;
      const row = document.createElement('div');
      row.className = 'stats-member-row';
      row.style.borderLeftColor = metaObj?.color || 'var(--primary)';

      const leftWrap = document.createElement('div');
      leftWrap.style.display = 'flex';
      leftWrap.style.alignItems = 'center';
      leftWrap.style.gap = '10px';
      leftWrap.appendChild(createGroupAvatar(metaObj, 'avatar-md', g.name));

      const left = document.createElement('div');
      left.className = 'stats-member-left';
      const nameEl = document.createElement('div');
      nameEl.className = 'stats-member-name';
      nameEl.textContent = metaObj?.name || g.name;
      const metaEl = document.createElement('div');
      metaEl.className = 'stats-member-meta';
      const roleInGrp = currentUser?.groups?.find((x) => x.groupId === g.gid)?.role;
      const scopeTag = g.isLeaderGroup ? 'Trưởng nhóm · Tất cả thành viên' : `${formatRoleLabel(roleInGrp)} · Cá nhân`;
      metaEl.textContent = `${scopeTag} · ${g.finishedCount} đã xong · ${g.pendingCount} chưa xong · ${g.cancelledCount} đã huỷ`;
      left.append(nameEl, metaEl);
      leftWrap.appendChild(left);

      const amt = document.createElement('div');
      amt.className = 'stats-member-amount';
      amt.textContent = formatVND(g.total);

      row.append(leftWrap, amt);
      breakdownEl.appendChild(row);
    }
  }

  const title = document.createElement('h3');
  title.className = 'stats-section-title';
  if (hasAllGroups) title.style.marginTop = '8px';
  title.textContent = isLeader
    ? 'Doanh thu theo từng thành viên & cá nhân (chỉ tính lịch đã kết thúc)'
    : 'Chi tiết lịch cá nhân của bạn';
  breakdownEl.appendChild(title);

  if (isLeader) {
    const statsByUid = new Map();
    for (const u of users) {
      statsByUid.set(u.uid, {
        uid: u.uid,
        name: u.name || u.email || 'Thành viên',
        color: u.color || '#db2777',
        avatarUrl: u.avatarUrl || '',
        finishedCount: 0,
        pendingCount: 0,
        cancelledCount: 0,
        total: 0
      });
    }

    for (const a of visibleAppts) {
      if (!statsByUid.has(a.assigneeId)) {
        const owner = usersMap.get(a.assigneeId);
        statsByUid.set(a.assigneeId, {
          uid: a.assigneeId,
          name: owner?.name || 'Thành viên',
          color: owner?.color || '#db2777',
          avatarUrl: owner?.avatarUrl || '',
          finishedCount: 0,
          pendingCount: 0,
          cancelledCount: 0,
          total: 0
        });
      }
      const entry = statsByUid.get(a.assigneeId);
      if (a.status === 'cancelled') {
        entry.cancelledCount += 1;
      } else if (isAppointmentFinished(a, todayStr, nowMin)) {
        entry.finishedCount += 1;
        entry.total += Number(a.price) || 0;
      } else {
        entry.pendingCount += 1;
      }
    }

    const rows = [...statsByUid.values()].sort((a, b) => b.total - a.total);
    if (rows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'Chưa có dữ liệu thành viên.';
      breakdownEl.appendChild(empty);
      return;
    }

    for (const r of rows) {
      const row = document.createElement('div');
      row.className = 'stats-member-row';
      row.style.borderLeftColor = r.color;

      const leftWrap = document.createElement('div');
      leftWrap.style.display = 'flex';
      leftWrap.style.alignItems = 'center';
      leftWrap.style.gap = '10px';
      leftWrap.appendChild(createAvatar(r, 'avatar-md'));

      const left = document.createElement('div');
      left.className = 'stats-member-left';
      const nameEl = document.createElement('div');
      nameEl.className = 'stats-member-name';
      nameEl.textContent = r.name;
      const metaEl = document.createElement('div');
      metaEl.className = 'stats-member-meta';
      metaEl.textContent = `${r.finishedCount} đã xong · ${r.pendingCount} chưa xong · ${r.cancelledCount} đã huỷ`;
      left.append(nameEl, metaEl);
      leftWrap.appendChild(left);

      const amt = document.createElement('div');
      amt.className = 'stats-member-amount';
      amt.textContent = formatVND(r.total);

      row.append(leftWrap, amt);
      breakdownEl.appendChild(row);
    }
  } else {
    if (activeAppts.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'Không có lịch hoạt động trong khoảng thời gian này.';
      breakdownEl.appendChild(empty);
      return;
    }

    for (const a of activeAppts) {
      const done = isAppointmentFinished(a, todayStr, nowMin);
      const row = document.createElement('div');
      row.className = 'stats-member-row';
      row.style.borderLeftColor = currentUser.color || '#db2777';

      const left = document.createElement('div');
      left.className = 'stats-member-left';
      const nameEl = document.createElement('div');
      nameEl.className = 'stats-member-name';
      nameEl.textContent = `${a.date} (${a.startTime}–${a.endTime}) · ${a.customerName}`;
      const metaEl = document.createElement('div');
      metaEl.className = 'stats-member-meta';
      metaEl.textContent = `${a.service} · ${a.location} · ${done ? 'Đã hoàn thành' : 'Chưa kết thúc (chưa cộng tiền)'}`;
      left.append(nameEl, metaEl);

      const amt = document.createElement('div');
      amt.className = 'stats-member-amount';
      amt.textContent = done ? formatVND(a.price) : `(${formatVND(a.price)})`;

      row.append(left, amt);
      breakdownEl.appendChild(row);
    }
  }
}

export function getCustomerTier(count) {
  if (count >= 10) return { key: 'vip', label: 'VIP' };
  if (count >= 5) return { key: 'loyal', label: 'Khách thân thiết' };
  if (count >= 2) return { key: 'regular', label: 'Khách quen' };
  return { key: 'new', label: 'Khách mới' };
}

export function aggregateFinishedCustomers(appointments = []) {
  const todayStr = getTodayVN();
  const nowMin = getCurrentTimeVN().minutes;
  const map = new Map();

  const sorted = appointments
    .filter((a) => isAppointmentFinished(a, todayStr, nowMin))
    .slice()
    .sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      const startDiff = (b.startMin || 0) - (a.startMin || 0);
      if (startDiff !== 0) return startDiff;
      return (b.endMin || 0) - (a.endMin || 0);
    });

  for (const a of sorted) {
    const rawPhone = (a.customerPhone || '').trim();
    const digits = rawPhone.replace(/\D/g, '');
    const cleanName = (a.customerName || 'Khách').trim();
    const key = digits.length >= 6 ? `tel:${digits}` : `name:${cleanName.toLowerCase()}`;

    if (!map.has(key)) {
      map.set(key, {
        key,
        name: cleanName,
        phone: rawPhone,
        location: a.location || '',
        lastDate: a.date,
        lastService: a.service || '',
        visitCount: 0,
        totalSpent: 0,
        appointments: []
      });
    }
    const cust = map.get(key);
    cust.visitCount += 1;
    cust.totalSpent += Number(a.price) || 0;
    if (!cust.name && cleanName) cust.name = cleanName;
    if (!cust.phone && rawPhone) cust.phone = rawPhone;
    if (!cust.location && a.location) cust.location = a.location;
    if (!cust.lastService && a.service) cust.lastService = a.service;
    cust.appointments.push(a);
  }

  return Array.from(map.values())
    .map((c) => ({ ...c, tier: getCustomerTier(c.visitCount) }))
    .sort((a, b) => {
      if (b.visitCount !== a.visitCount) return b.visitCount - a.visitCount;
      return b.totalSpent - a.totalSpent;
    });
}

export function renderCustomersView({
  appointments = [],
  searchQuery = '',
  tierFilter = 'ALL',
  groupNamesMap = null,
  onSelectCustomer = null
}) {
  const summaryEl = document.getElementById('customers-summary');
  const listEl = document.getElementById('customers-list');
  if (!summaryEl || !listEl) return;

  const allCustomers = aggregateFinishedCustomers(appointments);
  const totalRevenue = allCustomers.reduce((s, c) => s + c.totalSpent, 0);
  const loyalOrVip = allCustomers.filter((c) => c.tier.key === 'loyal' || c.tier.key === 'vip').length;

  summaryEl.innerHTML = '';
  const summaryCards = [
    { label: 'Tổng khách', value: String(allCustomers.length), cls: '' },
    { label: 'Thân thiết & VIP', value: String(loyalOrVip), cls: '' },
    { label: 'Doanh thu từ khách', value: formatVND(totalRevenue), cls: 'customers-summary-revenue' }
  ];
  for (const card of summaryCards) {
    const el = document.createElement('div');
    el.className = `customers-summary-card ${card.cls}`.trim();
    el.innerHTML = `<div class="customers-summary-label">${card.label}</div><div class="customers-summary-value">${card.value}</div>`;
    summaryEl.appendChild(el);
  }

  const q = (searchQuery || '').trim().toLowerCase();
  const filtered = allCustomers.filter((c) => {
    if (tierFilter !== 'ALL' && c.tier.key !== tierFilter) return false;
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      (c.phone || '').toLowerCase().includes(q) ||
      (c.location || '').toLowerCase().includes(q)
    );
  });

  listEl.innerHTML = '';
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.style.padding = '32px 16px';
    empty.textContent = allCustomers.length === 0
      ? 'Chưa có khách nào (khách sẽ tự động lưu sau khi lịch hẹn kết thúc).'
      : 'Không tìm thấy khách hàng phù hợp.';
    listEl.appendChild(empty);
    return;
  }

  for (const c of filtered) {
    const card = document.createElement('div');
    card.className = 'customer-card';
    card.addEventListener('click', () => {
      if (onSelectCustomer) onSelectCustomer(c);
    });

    const top = document.createElement('div');
    top.className = 'customer-card-top';

    const left = document.createElement('div');
    left.className = 'customer-card-main';
    const nameRow = document.createElement('div');
    nameRow.className = 'customer-name-row';

    const nameEl = document.createElement('span');
    nameEl.className = 'customer-name';
    nameEl.textContent = c.name;

    const badge = document.createElement('span');
    badge.className = `tier-badge tier-${c.tier.key}`;
    badge.textContent = c.tier.label;

    nameRow.append(nameEl, badge);

    const metaEl = document.createElement('div');
    metaEl.className = 'customer-meta';
    const custGroups = groupNamesMap
      ? [...new Set(c.appointments.map((a) => groupNamesMap.get(a.groupId)).filter(Boolean))]
      : [];
    const parts = [
      c.phone || 'Chưa có SĐT',
      c.lastService ? `Gần nhất: ${c.lastService}` : '',
      custGroups.length ? `Nhóm: ${custGroups.join(', ')}` : '',
      `(${formatFullDateVN(c.lastDate)})`
    ].filter(Boolean);
    metaEl.textContent = parts.join(' · ');

    left.append(nameRow, metaEl);

    const right = document.createElement('div');
    right.className = 'customer-card-stats';
    const countEl = document.createElement('div');
    countEl.className = 'customer-visits';
    countEl.textContent = `${c.visitCount} lần đặt`;
    const totalEl = document.createElement('div');
    totalEl.className = 'customer-total';
    totalEl.textContent = formatVND(c.totalSpent);
    right.append(countEl, totalEl);

    top.append(left, right);
    card.appendChild(top);

    if (c.phone) {
      const actions = document.createElement('div');
      actions.className = 'customer-card-actions';
      const callLink = document.createElement('a');
      callLink.className = 'btn btn-outline btn-sm';
      callLink.href = `tel:${c.phone.replace(/\s+/g, '')}`;
      callLink.textContent = `Gọi ${c.phone}`;
      callLink.addEventListener('click', (e) => e.stopPropagation());
      actions.appendChild(callLink);
      card.appendChild(actions);
    }

    listEl.appendChild(card);
  }
}

export function renderCustomerHistoryModal(customer, usersMap = new Map(), groupNamesMap = null) {
  const titleEl = document.getElementById('customer-history-title');
  const bodyEl = document.getElementById('customer-history-body');
  if (!bodyEl || !customer) return;

  if (titleEl) {
    titleEl.textContent = `${customer.name} · ${customer.tier.label}`;
  }
  bodyEl.innerHTML = '';

  const summary = document.createElement('div');
  summary.className = 'detail-row';
  summary.innerHTML = `
    <span class="detail-label">Tổng quan</span>
    <span class="detail-value">${customer.visitCount} lần hoàn thành · Tổng chi tiêu: <strong>${formatVND(customer.totalSpent)}</strong>${customer.phone ? ` · SĐT: ${customer.phone}` : ''}</span>
  `;
  bodyEl.appendChild(summary);

  const list = customer.appointments.slice().sort((a, b) => b.date.localeCompare(a.date));
  for (const a of list) {
    const assignee = usersMap.get(a.assigneeId);
    const row = document.createElement('div');
    row.className = 'detail-row';
    const lbl = document.createElement('span');
    lbl.className = 'detail-label';
    lbl.textContent = `${formatFullDateVN(a.date)} (${a.startTime}–${a.endTime})`;
    const val = document.createElement('span');
    val.className = 'detail-value';
    const gLabel = groupNamesMap && a.groupId ? `[${groupNamesMap.get(a.groupId) || a.groupId}] ` : '';
    val.textContent = `${gLabel}${a.service} · ${formatVND(a.price)}${assignee ? ` · Phụ trách: ${assignee.name}` : ''}${a.location ? ` · ${a.location}` : ''}`;
    row.append(lbl, val);
    bodyEl.appendChild(row);
  }
}
