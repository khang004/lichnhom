import { registerAppUpdates } from './app-update.js';
import {
  assignGroupToCurrentUser,
  cancelAppointment,
  createAppointment,
  createTeamMember,
  deleteAppointment,
  diagnoseAndRecoverGroupAccess,
  disbandGroup,
  findNextActiveAppointmentDate,
  getCurrentIdToken,
  getPasswordResetWaitSeconds,
  initFirebase,
  leaveGroup,
  loginWithEmail,
  logoutUser,
  registerWithEmail,
  removeMemberFromGroup,
  resetPasswordWithEmail,
  subscribeAppointmentsRange,
  subscribeAuth,
  subscribeUsers,
  updateAppointment,
  updateOwnProfile,
  updateTeamMember,
  verifyInviteCode
} from './firebase-service.js';
import { clearHolidayDecorations, initHolidayDecorations, syncHolidayForDates } from './holidays.js';
import { initMobileInputs } from './mobile-inputs.js';
import { isPushConfigured, PUSH_CONFIG } from './push-config.js';
import { drawScheduleShareCard } from './share-card.js';
import { decodeQrFromImageData, renderGroupQrCard } from './qr.js';
import { addDays, getCurrentYearMonthVN, getGridDateRange, getTodayVN, getWeekDays } from './timezone.js';

const SAVED_LOGIN_KEY = 'makeup_saved_login';
const THEME_PREF_KEY = 'makeup_theme';
const NOTIFIED_UPCOMING_KEY = 'makeup_notified_upcoming';
const PUSH_MUTED_KEY = 'makeup_push_muted';
const PENDING_INVITE_KEY = 'makeup_pending_invite';

function extractInviteFromInput(raw) {
  const str = (raw || '').trim();
  if (!str) return '';
  const urlMatch = str.match(/[?&]invite=([A-Za-z0-9_-]+)/i);
  if (urlMatch) return urlMatch[1].trim().toUpperCase();
  const codeMatch = str.match(/\bLN-[A-Z0-9]{4,16}\b/i);
  if (codeMatch) return codeMatch[0].toUpperCase();
  return str.toUpperCase();
}

function readPendingInvite() {
  try {
    return extractInviteFromInput(localStorage.getItem(PENDING_INVITE_KEY) || '');
  } catch (_) {
    return '';
  }
}

function savePendingInvite(code) {
  const clean = extractInviteFromInput(code);
  try {
    if (clean) localStorage.setItem(PENDING_INVITE_KEY, clean);
    else localStorage.removeItem(PENDING_INVITE_KEY);
  } catch (_) {}
}

function isStandalonePwa() {
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
    window.navigator?.standalone === true
  );
}

function isInAppBrowser() {
  const ua = navigator.userAgent || '';
  return /Zalo|FBAN|FBAV|Messenger|Instagram|Line|TikTok/i.test(ua);
}

function cleanInviteQueryParam() {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('invite')) return;
    url.searchParams.delete('invite');
    window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
  } catch (_) {}
}

function captureInviteFromUrl() {
  try {
    const url = new URL(window.location.href);
    const invite = extractInviteFromInput(url.searchParams.get('invite') || '');
    if (!invite) return readPendingInvite();
    savePendingInvite(invite);
    if (isStandalonePwa()) {
      cleanInviteQueryParam();
    }
    return invite;
  } catch (_) {
    return readPendingInvite();
  }
}

function syncLoginInviteBanner() {
  const banner = document.getElementById('login-invite-banner');
  const textEl = document.getElementById('login-invite-text');
  const actionsEl = document.getElementById('login-invite-actions');
  const pillEl = document.getElementById('login-invite-code-pill');
  const extBtn = document.getElementById('btn-open-external-app');
  if (!banner) return;
  const code = readPendingInvite();
  if (!code) {
    if (textEl) textEl.textContent = '';
    actionsEl?.classList.add('hidden');
    extBtn?.classList.add('hidden');
    banner.classList.add('hidden');
    return;
  }
  if (pillEl) pillEl.textContent = code;
  actionsEl?.classList.remove('hidden');
  const ua = navigator.userAgent || '';
  const isAndroid = /Android/i.test(ua);
  const inApp = isInAppBrowser();
  if (extBtn) {
    if (!isStandalonePwa() && isAndroid && inApp) {
      const inviteUrl = buildGroupInviteUrl(code);
      const u = new URL(inviteUrl);
      extBtn.href = `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=https;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;S.browser_fallback_url=${encodeURIComponent(inviteUrl)};end`;
      extBtn.classList.remove('hidden');
    } else {
      extBtn.classList.add('hidden');
    }
  }
  if (textEl) {
    if (!isStandalonePwa() && (inApp || /Android|iPhone|iPad|iPod/i.test(ua))) {
      textEl.textContent = 'Lời mời vào nhóm. Nếu đã cài app Lịch Nhóm, bấm Copy mã rồi mở app → Tham gia nhóm (hoặc đăng nhập ngay bên dưới):';
    } else {
      textEl.textContent = 'Bạn được mời vào nhóm. Đăng nhập hoặc đăng ký để tự động tham gia:';
    }
  }
  banner.classList.remove('hidden');
}

function buildGroupInviteUrl(groupId) {
  const base = new URL(window.location.pathname, window.location.origin);
  if (groupId) base.searchParams.set('invite', groupId);
  return base.href;
}

function renderTeamQrPreview() {
  const user = state.currentUser;
  const canvas = document.getElementById('team-qr-canvas');
  const linkEl = document.getElementById('team-invite-link-text');
  const shareBtn = document.getElementById('btn-share-qr');
  if (!user?.groupId || !canvas) return;
  const inviteUrl = buildGroupInviteUrl(user.groupId);
  if (linkEl) {
    linkEl.textContent = inviteUrl;
    linkEl.title = inviteUrl;
  }
  renderGroupQrCard(canvas, {
    url: inviteUrl,
    groupName: user.groupName || 'Lịch Nhóm',
    inviteCode: user.groupId
  });
  if (shareBtn) {
    shareBtn.classList.toggle('hidden', typeof navigator.share !== 'function');
  }
}

function canvasToPngBlob(canvas) {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

async function copyTextReliable(text) {
  if (!text) return false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {}
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  ta.setSelectionRange(0, ta.value.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (_) {}
  ta.remove();
  return ok;
}

function downloadQrCanvas(canvas, groupId) {
  return canvasToPngBlob(canvas).then((blob) => {
    if (!blob) return false;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `qr-nhom-${groupId}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    return true;
  });
}

let autoJoinPromise = null;
async function tryAutoJoinPendingInvite(user) {
  if (autoJoinPromise) return autoJoinPromise;
  const inviteCode = readPendingInvite();
  if (!inviteCode || !user?.uid) return false;
  if (user.groupId) {
    savePendingInvite('');
    syncLoginInviteBanner();
    if (user.groupId.toUpperCase() === inviteCode) {
      showToast(`Bạn đã ở trong nhóm ${user.groupName || inviteCode}.`, 'info');
    } else {
      showToast(`Bạn đang thuộc nhóm "${user.groupName || user.groupId}". Hãy rời nhóm hiện tại nếu muốn vào nhóm ${inviteCode}.`, 'info');
    }
    return false;
  }
  autoJoinPromise = (async () => {
    try {
      const info = await assignGroupToCurrentUser({ uid: user.uid, mode: 'join', inviteCode });
      savePendingInvite('');
      cleanInviteQueryParam();
      syncLoginInviteBanner();
      void notifyGroupViaWorker('joined', {});
      showToast(`Đã tự động tham gia nhóm ${info.groupName}!`, 'success');
      return true;
    } catch (err) {
      savePendingInvite('');
      cleanInviteQueryParam();
      syncLoginInviteBanner();
      const msg =
        err.code === 'permission-denied'
          ? 'Firebase từ chối lưu thông tin nhóm. Cần triển khai firestore.rules mới.'
          : err.message || `Không thể tham gia nhóm ${inviteCode}.`;
      showToast(msg, 'error');
      return false;
    } finally {
      autoJoinPromise = null;
    }
  })();
  return autoJoinPromise;
}

let oneSignalReady = null;
let pushQueue = Promise.resolve();
let pushIdentity = '';
let activeRangeVersion = 0;

function withOneSignal(action) {
  if (!isPushConfigured()) return Promise.resolve();
  if (!oneSignalReady) {
    oneSignalReady = new Promise((resolve, reject) => {
      window.OneSignalDeferred = window.OneSignalDeferred || [];
      window.OneSignalDeferred.push(async (OneSignal) => {
        try {
          await OneSignal.init({
            appId: PUSH_CONFIG.oneSignalAppId,
            serviceWorkerPath: new URL('push/OneSignalSDKWorker.js', document.baseURI).pathname,
            serviceWorkerParam: { scope: new URL('push/', document.baseURI).pathname }
          });
          resolve(OneSignal);
        } catch (error) {
          reject(error);
        }
      });
      const script = document.createElement('script');
      script.src = 'https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js';
      script.defer = true;
      script.onerror = () => reject(new Error('Không tải được SDK thông báo.'));
      document.head.appendChild(script);
    });
  }
  const task = pushQueue.then(() => oneSignalReady).then(action);
  pushQueue = task.catch(() => {});
  return task;
}

function initOneSignalForUser(user) {
  const identity = user?.groupId ? user.uid + ':' + user.groupId : '';
  if (identity === pushIdentity) return;
  pushIdentity = identity;
  if (!identity && !oneSignalReady) return;
  return withOneSignal(async (OneSignal) => {
    await OneSignal.User.PushSubscription.optOut();
    await OneSignal.User.removeTag('groupId');
    await OneSignal.logout();
    if (identity) {
      await OneSignal.login(user.uid);
      await OneSignal.User.addTag('groupId', user.groupId);
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && localStorage.getItem(PUSH_MUTED_KEY) !== '1') {
        await OneSignal.User.PushSubscription.optIn();
      }
    }
  }).catch((error) => {
    if (pushIdentity !== identity) return;
    pushIdentity = '';
    showToast('Chưa kết nối được thiết bị với dịch vụ thông báo. ' + (error.message || ''), 'error');
  });
}

async function notifyGroupViaWorker(event, data) {
  if (!isPushConfigured()) return;
  const savedMessage =
    event === 'joined'
      ? 'Đã vào nhóm'
      : event === 'left'
        ? 'Đã rời nhóm'
        : event === 'disbanded'
          ? 'Đã giải tán nhóm'
          : event === 'cancelled'
            ? 'Đã hủy lịch'
            : 'Lịch đã lưu';
  try {
    const token = await getCurrentIdToken();
    const response = await fetch(PUSH_CONFIG.workerUrl.replace(/\/$/, '') + '/notify-' + event, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(data)
    });
    let result;
    try {
      result = await response.json();
    } catch (_) {
      throw new Error('Dịch vụ thông báo chưa được cập nhật hoặc trả về phản hồi không hợp lệ.');
    }
    if (!response.ok || result?.ok !== true) {
      throw new Error(result?.error || 'Dịch vụ thông báo chưa xác nhận gửi thành công.');
    }
  } catch (error) {
    console.warn(error);
    showToast(savedMessage + ', nhưng chưa gửi được thông báo đẩy. ' + error.message, 'error');
  }
}

import {
  aggregateFinishedCustomers,
  closeModal,
  openModal,
  populateAssigneeSelect,
  renderCalendar,
  renderCustomerHistoryModal,
  renderCustomersView,
  renderHeaderUser,
  renderMemberFilterBar,
  renderStatsView,
  renderTeamMembersList,
  renderWeekTimetable,
  resetWeekScroll,
  scrollWeekToDate,
  showToast,
  updateCurrentTimeLine
} from './ui.js';

const initialYM = getCurrentYearMonthVN();
const initialToday = getTodayVN();

const state = {
  currentUser: null,
  users: [],
  usersMap: new Map(),
  appointments: [],
  viewYear: initialYM.year,
  viewMonth: initialYM.month,
  selectedDate: initialToday,
  viewMode: 'week',
  statsPeriod: 'day',
  statsDate: initialToday,
  statsMonth: `${initialYM.year}-${String(initialYM.month).padStart(2, '0')}`,
  statsYear: initialYM.year,
  filterUid: 'ALL',
  showCancelled: false,
  onlyBookedDays: false,
  customerSearch: '',
  customerTier: 'ALL',
  allCustomers: [],
  nextHintDate: null,
  knownApptIds: null,
  unsubUsers: null,
  unsubAppointments: null
};

function openWeekAtDate(dateStr) {
  state.onlyBookedDays = false;
  const onlyBookedInput = document.getElementById('toggle-only-booked');
  if (onlyBookedInput) onlyBookedInput.checked = false;
  state.selectedDate = dateStr;
  const [y, m] = dateStr.split('-').map(Number);
  if (y && m) {
    state.viewYear = y;
    state.viewMonth = m;
  }
  state.viewMode = 'week';
  subscribeActiveRange();
  refreshAllViews();
  scrollWeekToDate(dateStr);
}

function hideWeekHint() {
  const banner = document.getElementById('week-hint-banner');
  const nextBtn = document.getElementById('btn-next-period');
  if (banner) banner.classList.add('hidden');
  if (nextBtn) nextBtn.classList.remove('has-hint');
  state.nextHintDate = null;
}

let unsubWeekHint = null;

function stopWeekHintSubscription() {
  if (unsubWeekHint) {
    unsubWeekHint();
    unsubWeekHint = null;
  }
}

async function updateWeekEmptyHint() {
  const banner = document.getElementById('week-hint-banner');
  const nextBtn = document.getElementById('btn-next-period');
  if (!banner || !nextBtn || state.viewMode !== 'week' || state.onlyBookedDays || !state.currentUser?.groupId) {
    stopWeekHintSubscription();
    hideWeekHint();
    return;
  }

  const weekDays = getWeekDays(state.selectedDate);
  const weekStart = weekDays[0].dateStr;
  const weekEnd = weekDays[6].dateStr;
  const nextWeekStart = addDays(weekEnd, 1);
  const nextWeekEnd = addDays(nextWeekStart, 6);

  const hasCurrentWeek = state.appointments.some(
    (a) =>
      a.status === 'active' &&
      a.date >= weekStart &&
      a.date <= weekEnd &&
      (state.filterUid === 'ALL' || a.assigneeId === state.filterUid)
  );

  stopWeekHintSubscription();
  const groupId = state.currentUser.groupId;
  const filterUid = state.filterUid;

  unsubWeekHint = subscribeAppointmentsRange(
    groupId,
    nextWeekStart,
    nextWeekEnd,
    async (nextWeekList) => {
      const nextActive = nextWeekList
        .filter((a) => a.status === 'active' && (filterUid === 'ALL' || a.assigneeId === filterUid))
        .sort((a, b) => a.date.localeCompare(b.date));

      if (nextActive.length > 0) {
        const firstDate = nextActive[0].date;
        state.nextHintDate = firstDate;
        const [y, m, d] = firstDate.split('-');
        banner.textContent = hasCurrentWeek
          ? `Tuần tiếp theo có ${nextActive.length} lịch (bắt đầu ${d}/${m}/${y}) — Bấm để xem →`
          : `Tuần này đang trống · Tuần tiếp theo có ${nextActive.length} lịch (${d}/${m}/${y}) — Bấm để xem →`;
        banner.classList.remove('hidden');
        nextBtn.classList.add('has-hint');
        return;
      }

      if (hasCurrentWeek) {
        hideWeekHint();
        return;
      }

      let nextDate =
        state.appointments.find(
          (a) => a.status === 'active' && a.date > weekEnd && (filterUid === 'ALL' || a.assigneeId === filterUid)
        )?.date || null;
      if (!nextDate) {
        try {
          nextDate = await findNextActiveAppointmentDate(groupId, weekEnd, filterUid);
        } catch (_) {
          nextDate = null;
        }
      }
      if (!nextDate) {
        hideWeekHint();
        return;
      }
      state.nextHintDate = nextDate;
      const [y, m, d] = nextDate.split('-');
      banner.textContent = `Tuần này đang trống · Có lịch sắp tới vào ${d}/${m}/${y} — Bấm để xem →`;
      banner.classList.remove('hidden');
      nextBtn.classList.add('has-hint');
    },
    () => {}
  );
}

async function sendAppNotification(title, body, tag) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  if (localStorage.getItem(PUSH_MUTED_KEY) === '1') return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg && reg.showNotification) {
      await reg.showNotification(title, {
        body,
        icon: './icons/icon-192.png',
        badge: './icons/icon-192.png',
        tag
      });
      return;
    }
    new Notification(title, { body, icon: './icons/icon-192.png', tag });
  } catch (_) {}
}

function checkUpcomingNotifications(appointments) {
  if (PUSH_CONFIG.scheduledRemindersEnabled) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  if (localStorage.getItem(PUSH_MUTED_KEY) === '1') return;

  const today = getTodayVN();
  const twoDaysLater = addDays(today, 2);
  let sent = {};
  try {
    sent = JSON.parse(localStorage.getItem(NOTIFIED_UPCOMING_KEY) || '{}');
  } catch (_) {
    sent = {};
  }

  let changed = false;
  for (const a of appointments) {
    if (a.status !== 'active') continue;
    if (a.date !== twoDaysLater) continue;
    const key = `${a.id}_${a.date}`;
    if (sent[key]) continue;
    sent[key] = true;
    changed = true;
    const [y, m, d] = a.date.split('-');
    sendAppNotification(
      'Nhắc lịch sắp tới (còn 2 ngày)',
      `${a.customerName} · ${d}/${m}/${y} (${a.startTime}–${a.endTime})`,
      key
    );
  }
  if (changed) {
    try {
      localStorage.setItem(NOTIFIED_UPCOMING_KEY, JSON.stringify(sent));
    } catch (_) {}
  }
}

function getStatsRangeAndLabel() {
  if (state.statsPeriod === 'day') {
    const [y, m, d] = state.statsDate.split('-');
    return {
      startDate: state.statsDate,
      endDate: state.statsDate,
      label: `Thống kê ngày ${d}/${m}/${y}`
    };
  }
  if (state.statsPeriod === 'month') {
    const [y, m] = state.statsMonth.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return {
      startDate: `${y}-${String(m).padStart(2, '0')}-01`,
      endDate: `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
      label: `Thống kê tháng ${m}/${y}`
    };
  }
  const y = Number(state.statsYear) || initialYM.year;
  return {
    startDate: `${y}-01-01`,
    endDate: `${y}-12-31`,
    label: `Thống kê năm ${y}`
  };
}

function refreshAllViews() {
  if (!state.currentUser) return;
  renderHeaderUser(state.currentUser);

  const hasGroup = Boolean(state.currentUser.groupId);
  if (!hasGroup) {
    state.onlyBookedDays = false;
    state.showCancelled = false;
  }
  const onlyBookedEl = document.getElementById('toggle-only-booked');
  const showCancelledEl = document.getElementById('toggle-show-cancelled');
  const filterWrapEl = document.getElementById('schedule-filter-wrap');
  const filterBtnEl = document.getElementById('btn-schedule-filter');
  const filterDotEl = document.getElementById('filter-active-dot');
  if (onlyBookedEl) {
    onlyBookedEl.checked = state.onlyBookedDays;
    onlyBookedEl.disabled = !hasGroup;
  }
  if (showCancelledEl) {
    showCancelledEl.checked = state.showCancelled;
    showCancelledEl.disabled = !hasGroup;
  }
  if (filterWrapEl) {
    filterWrapEl.classList.toggle('hidden', !hasGroup);
  }
  const hasFilterActive = state.onlyBookedDays || state.showCancelled;
  filterBtnEl?.classList.toggle('has-active', hasFilterActive);
  filterDotEl?.classList.toggle('hidden', !hasFilterActive);
  document.getElementById('btn-share-schedule-img')?.classList.toggle('hidden', !hasGroup);

  const noGroupBanner = document.getElementById('no-group-banner');
  if (noGroupBanner) {
    noGroupBanner.classList.toggle('hidden', hasGroup);
  }

  const isWeek = state.viewMode === 'week';
  const isMonth = state.viewMode === 'month';
  const isStats = state.viewMode === 'stats';
  const isCustomers = state.viewMode === 'customers';

  document.getElementById('week-timetable-view').classList.toggle('hidden', !isWeek);
  document.getElementById('month-view').classList.toggle('hidden', !isMonth);
  document.getElementById('stats-view').classList.toggle('hidden', !isStats);
  document.getElementById('customers-view')?.classList.toggle('hidden', !isCustomers);
  document.getElementById('btn-view-week').classList.toggle('active', isWeek);
  document.getElementById('btn-view-month')?.classList.toggle('active', isMonth);
  document.getElementById('btn-view-stats').classList.toggle('active', isStats);
  document.getElementById('btn-view-customers')?.classList.toggle('active', isCustomers);

  const periodBtn = document.getElementById('period-label');
  if (periodBtn) {
    periodBtn.classList.toggle('is-month-open', isMonth);
    periodBtn.title = isMonth ? 'Bấm để quay lại lịch tuần' : 'Bấm để mở lịch tháng';
  }

  if (isWeek) {
    renderWeekTimetable({
      anchorDate: state.selectedDate,
      appointments: state.appointments,
      usersMap: state.usersMap,
      currentUser: state.currentUser,
      filterUid: state.filterUid,
      showCancelled: state.showCancelled,
      onlyBookedDays: state.onlyBookedDays,
      onJumpToDate: openWeekAtDate,
      onEdit: openEditAppointmentModal,
      onCancel: openCancelAppointmentModal,
      onSlotClick: (dateStr, hour) => {
        state.selectedDate = dateStr;
        openNewAppointmentModal(dateStr, hour);
      }
    });
    updateWeekEmptyHint();
    syncHolidayForDates([state.selectedDate, ...getWeekDays(state.selectedDate).map((d) => d.dateStr)]);
  } else if (isMonth) {
    stopWeekHintSubscription();
    hideWeekHint();
    syncHolidayForDates([state.selectedDate]);
    renderCalendar({
      year: state.viewYear,
      month: state.viewMonth,
      selectedDate: state.selectedDate,
      appointments: state.appointments,
      usersMap: state.usersMap,
      filterUid: state.filterUid,
      onlyBookedDays: state.onlyBookedDays,
      onSelectDate: openWeekAtDate
    });
  } else if (isCustomers) {
    hideWeekHint();
    stopWeekHintSubscription();
    syncHolidayForDates([getTodayVN()]);
    document.getElementById('period-label').textContent = 'Danh sách khách hàng';
    const customerSource = state.appointments.length >= state.allCustomers.length ? state.appointments : state.allCustomers;
    renderCustomersView({
      appointments: customerSource,
      searchQuery: state.customerSearch,
      tierFilter: state.customerTier,
      onSelectCustomer: (customer) => {
        renderCustomerHistoryModal(customer, state.usersMap);
        openModal('customer-history-modal');
      }
    });
  } else {
    hideWeekHint();
    stopWeekHintSubscription();
    syncHolidayForDates([getTodayVN()]);
    const isDay = state.statsPeriod === 'day';
    const isMon = state.statsPeriod === 'month';
    const isYr = state.statsPeriod === 'year';
    document.getElementById('btn-stats-day')?.classList.toggle('active', isDay);
    document.getElementById('btn-stats-month')?.classList.toggle('active', isMon);
    document.getElementById('btn-stats-year')?.classList.toggle('active', isYr);
    document.getElementById('stats-date-input')?.classList.toggle('hidden', !isDay);
    document.getElementById('stats-month-input')?.classList.toggle('hidden', !isMon);
    document.getElementById('stats-year-input')?.classList.toggle('hidden', !isYr);
    const { label } = getStatsRangeAndLabel();
    document.getElementById('period-label').textContent = label;
    renderStatsView({
      statsLabel: label,
      appointments: state.appointments,
      users: state.users,
      usersMap: state.usersMap,
      currentUser: state.currentUser
    });
  }

  renderMemberFilterBar(state.users, state.filterUid, (uid) => {
    state.filterUid = uid;
    refreshAllViews();
  });

  const isLeader = state.currentUser.role === 'leader';
  const teamBtn = document.getElementById('btn-team-manage');
  if (teamBtn) {
    teamBtn.classList.remove('hidden');
    teamBtn.title = isLeader ? 'Quản lý nhóm & thành viên' : 'Thông tin nhóm & thành viên';
  }
}

function subscribeActiveRange(onReady = () => {}) {
  const rangeVersion = ++activeRangeVersion;
  let firstSnapshot = true;
  if (state.unsubAppointments) {
    state.unsubAppointments();
  }
  const range =
    state.viewMode === 'stats'
      ? getStatsRangeAndLabel()
      : (state.onlyBookedDays || state.viewMode === 'customers')
        ? { startDate: '2020-01-01', endDate: '2099-12-31' }
        : getGridDateRange(state.viewYear, state.viewMonth);

  if (!state.currentUser?.groupId) {
    onReady();
    return;
  }
  const subscribedGroup = state.currentUser.groupId;
  const subscribedUid = state.currentUser.uid;
  state.unsubAppointments = subscribeAppointmentsRange(
    subscribedGroup,
    range.startDate,
    range.endDate,
    (list) => {
      if (state.currentUser?.groupId !== subscribedGroup || state.currentUser?.uid !== subscribedUid) return;
      if (rangeVersion !== activeRangeVersion) return;
      if (firstSnapshot || state.knownApptIds === null) {
        firstSnapshot = false;
        state.knownApptIds = new Set(list.map((a) => a.id));
      } else {
        for (const a of list) {
          if (!state.knownApptIds.has(a.id) && a.status === 'active' && a.createdBy !== state.currentUser?.uid) {
            const [y, m, d] = a.date.split('-');
            sendAppNotification(
              'Có lịch đặt mới',
              `${a.customerName} · ${d}/${m}/${y} (${a.startTime}–${a.endTime})`,
              `new_${a.id}`
            );
          }
          state.knownApptIds.add(a.id);
        }
      }
      state.appointments = list;
      if (state.viewMode === 'customers' || state.onlyBookedDays) {
        state.allCustomers = list;
      }
      checkUpcomingNotifications(list);
      refreshAllViews();
      onReady();
    },
    (err) => {
      void handleSyncPermissionError(err, 'Lỗi đồng bộ lịch', subscribedGroup, subscribedUid);
      onReady();
    }
  );
}

function startRealtimeData() {
  clearSubscriptions();
  if (!state.currentUser?.groupId) return;
  let usersReady;
  let appointmentsReady;
  const ready = Promise.all([
    new Promise((r) => { usersReady = r; }),
    new Promise((r) => { appointmentsReady = r; })
  ]);
  const subscribedGroup = state.currentUser.groupId;
  state.unsubUsers = subscribeUsers(
    subscribedGroup,
    (users) => {
      state.users = users;
      state.usersMap = new Map(users.map((u) => [u.uid, u]));
      const me = state.usersMap.get(state.currentUser.uid);
      if (me) {
        state.currentUser = {
          ...state.currentUser,
          name: me.name || state.currentUser.name,
          role: me.role === 'leader' ? 'leader' : 'member',
          color: me.color || '#db2777',
          avatarUrl: me.avatarUrl || '',
          active: me.active !== false
        };
      }
      refreshAllViews();
      usersReady();
    },
    (err) => {
      void handleSyncPermissionError(err, 'Lỗi tải danh sách nhóm', subscribedGroup, state.currentUser?.uid);
      usersReady();
    }
  );
  subscribeActiveRange(appointmentsReady);
  const unsubAllForCustomers = subscribeAppointmentsRange(
    subscribedGroup,
    '2020-01-01',
    '2099-12-31',
    (allList) => {
      if (state.currentUser?.groupId !== subscribedGroup) return;
      state.allCustomers = allList;
      if (state.viewMode === 'customers') refreshAllViews();
    },
    () => {}
  );
  state.unsubAllCustomers = unsubAllForCustomers;
  return ready;
}

let syncPermRecoveryPromise = null;
async function handleSyncPermissionError(err, fallbackPrefix, groupId, uid) {
  if (err?.code !== 'permission-denied' || !groupId || !uid) {
    showToast(`${fallbackPrefix}: ${err?.message || 'Không có quyền truy cập.'}`, 'error');
    return;
  }
  if (syncPermRecoveryPromise) return syncPermRecoveryPromise;
  syncPermRecoveryPromise = (async () => {
    try {
      const result = await diagnoseAndRecoverGroupAccess(uid, groupId);
      if (state.currentUser?.uid !== uid) return;
      if (result.status === 'stale-cache') {
        clearSubscriptions();
        if (!result.serverGroupId) {
          initOneSignalForUser(null);
          state.currentUser = { ...state.currentUser, groupId: '', groupName: '', role: 'member' };
          state.users = [];
          state.appointments = [];
          refreshAllViews();
        }
        return;
      }
      if (result.status === 'group-inactive') {
        clearSubscriptions();
        initOneSignalForUser(null);
        state.currentUser = { ...state.currentUser, groupId: '', groupName: '', role: 'member' };
        state.users = [];
        state.appointments = [];
        refreshAllViews();
        showToast('Nhóm này đã giải tán hoặc không còn tồn tại. Vui lòng tạo hoặc tham gia nhóm mới.', 'info');
        return;
      }
      if (result.status === 'rules-mismatch') {
        showToast('Thiếu quyền Firestore (firestore.rules). Hãy triển khai lại firestore.rules lên Firebase Console hoặc chạy firebase deploy --only firestore.', 'error');
        return;
      }
      if (result.status === 'user-disabled') {
        showToast('Tài khoản của bạn đã bị tạm khoá.', 'error');
        return;
      }
      showToast(`${fallbackPrefix}: ${err?.message || 'Missing or insufficient permissions.'}`, 'error');
    } finally {
      setTimeout(() => { syncPermRecoveryPromise = null; }, 2000);
    }
  })();
  return syncPermRecoveryPromise;
}

function clearSubscriptions() {
  if (state.unsubUsers) {
    state.unsubUsers();
    state.unsubUsers = null;
  }
  if (state.unsubAppointments) {
    state.unsubAppointments();
    state.unsubAppointments = null;
  }
  if (state.unsubAllCustomers) {
    state.unsubAllCustomers();
    state.unsubAllCustomers = null;
  }
  state.allCustomers = [];
  stopWeekHintSubscription();
}

function openNewAppointmentModal(presetDate = null, presetHour = null) {
  if (!state.currentUser?.groupId) {
    showToast('Vui lòng tạo nhóm hoặc nhập mã mời trước khi đặt lịch.', 'error');
    openModal('group-setup-modal');
    return;
  }
  document.getElementById('appt-modal-title').textContent = 'Đặt lịch mới';
  document.getElementById('appt-submit-btn').textContent = 'Lưu lịch';
  document.getElementById('appt-id').value = '';
  document.getElementById('appt-customer-name').value = '';
  document.getElementById('appt-customer-phone').value = '';
  document.getElementById('appt-service').value = '';
  document.getElementById('appt-location').value = '';
  document.getElementById('appt-price').value = '';
  document.getElementById('appt-date').value = presetDate || state.selectedDate || getTodayVN();
  const suggestBox = document.getElementById('customer-suggest-list');
  if (suggestBox) {
    suggestBox.classList.add('hidden');
    suggestBox.innerHTML = '';
  }

  const startHour = typeof presetHour === 'number' ? presetHour : 9;
  const endHour = Math.min(23, startHour + 1);
  document.getElementById('appt-start-time').value = `${String(startHour).padStart(2, '0')}:00`;
  document.getElementById('appt-end-time').value = `${String(endHour).padStart(2, '0')}:00`;
  document.getElementById('appt-form-error').classList.add('hidden');

  populateAssigneeSelect(state.users, state.currentUser, state.currentUser.uid);
  openModal('appointment-modal');
}

function openEditAppointmentModal(appt) {
  if (appt.status === 'cancelled') {
    showToast('Lịch đã huỷ chỉ có thể xem lại.', 'error');
    return;
  }
  const canModify = state.currentUser.role === 'leader' || appt.assigneeId === state.currentUser.uid;
  if (!canModify) {
    showToast('Bạn chỉ có quyền sửa lịch do mình phụ trách.', 'error');
    return;
  }

  document.getElementById('appt-modal-title').textContent = 'Cập nhật lịch hẹn';
  document.getElementById('appt-submit-btn').textContent = 'Lưu thay đổi';
  document.getElementById('appt-id').value = appt.id;
  document.getElementById('appt-customer-name').value = appt.customerName || '';
  document.getElementById('appt-customer-phone').value = appt.customerPhone || '';
  document.getElementById('appt-service').value = appt.service || '';
  document.getElementById('appt-location').value = appt.location || '';
  document.getElementById('appt-price').value = appt.price ? formatPriceInput(appt.price) : '';
  document.getElementById('appt-date').value = appt.date || state.selectedDate;
  document.getElementById('appt-start-time').value = appt.startTime || '09:00';
  document.getElementById('appt-end-time').value = appt.endTime || '10:00';
  document.getElementById('appt-form-error').classList.add('hidden');
  const suggestBox = document.getElementById('customer-suggest-list');
  if (suggestBox) {
    suggestBox.classList.add('hidden');
    suggestBox.innerHTML = '';
  }

  populateAssigneeSelect(state.users, state.currentUser, appt.assigneeId);
  openModal('appointment-modal');
}

function openCancelAppointmentModal(appt) {
  const canModify = state.currentUser.role === 'leader' || appt.assigneeId === state.currentUser.uid;
  if (!canModify) {
    showToast('Bạn chỉ có quyền huỷ lịch của mình.', 'error');
    return;
  }
  document.getElementById('cancel-appt-id').value = appt.id;
  document.getElementById('cancel-reason').value = '';
  document.getElementById('cancel-form-error').classList.add('hidden');
  openModal('cancel-modal');
}

function formatPriceInput(value) {
  const str = String(value ?? '').replace(/,/g, '');
  if (!str) return '';
  const [intPart, decPart] = str.split('.');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return decPart !== undefined ? `${formattedInt}.${decPart}` : formattedInt;
}

function showScreen(screenName) {
  document.getElementById('splash-view')?.classList.add('hidden');
  document.getElementById('loading-view')?.classList.toggle('hidden', screenName !== 'loading');
  document.getElementById('login-view')?.classList.toggle('hidden', screenName !== 'login');
  document.getElementById('app-view')?.classList.toggle('hidden', screenName !== 'app');
}

function bindEvents() {
  let qrMediaStream = null;
  let qrScanTimer = 0;
  let activeQrBoxId = '';
  const stopQrCamera = () => {
    if (qrScanTimer) {
      clearTimeout(qrScanTimer);
      qrScanTimer = 0;
    }
    if (qrMediaStream) {
      qrMediaStream.getTracks().forEach((t) => t.stop());
      qrMediaStream = null;
    }
    activeQrBoxId = '';
    ['qr-camera-video', 'team-qr-camera-video'].forEach((vid) => {
      const el = document.getElementById(vid);
      if (el) el.srcObject = null;
    });
    ['qr-scanner-box', 'team-qr-scanner-box'].forEach((bid) => {
      document.getElementById(bid)?.classList.add('hidden');
    });
  };

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-close-modal');
      if (targetId === 'group-setup-modal' || targetId === 'team-modal') stopQrCamera();
      closeModal(targetId);
    });
  });
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (backdrop.dataset.locked === '1') return;
      if (e.target === backdrop) {
        if (backdrop.id === 'group-setup-modal' || backdrop.id === 'team-modal') stopQrCamera();
        closeModal(backdrop.id);
      }
    });
  });

  document.getElementById('btn-copy-login-invite')?.addEventListener('click', async () => {
    const code = readPendingInvite();
    if (!code) return;
    if (await copyTextReliable(code)) {
      showToast(`Đã copy mã mời: ${code}. Mở app Lịch Nhóm → Tham gia nhóm để dán vào.`, 'success');
    } else {
      showToast(`Mã mời nhóm của bạn là: ${code}`, 'info');
    }
  });

  // Cài đặt: Thông báo & Giao diện (4 Theme)
  const notifyStatusEl = document.getElementById('settings-notify-status');
  const notifyBtn = document.getElementById('btn-enable-notify');
  const syncNotifyBtn = () => {
    if (typeof Notification === 'undefined') {
      if (notifyBtn) notifyBtn.classList.add('hidden');
      if (notifyStatusEl) notifyStatusEl.textContent = 'Trình duyệt không hỗ trợ thông báo';
      return;
    }
    if (notifyBtn) notifyBtn.classList.remove('hidden');
    const muted = localStorage.getItem(PUSH_MUTED_KEY) === '1';
    const granted = Notification.permission === 'granted' && !muted;
    if (notifyBtn) {
      notifyBtn.classList.toggle('is-on', granted);
      notifyBtn.setAttribute('aria-checked', granted ? 'true' : 'false');
    }
    if (notifyStatusEl) {
      notifyStatusEl.textContent = granted
        ? 'Đang bật thông báo đẩy'
        : muted
          ? 'Đã tắt thông báo đẩy'
          : 'Chưa bật thông báo';
    }
  };
  syncNotifyBtn();

  document.getElementById('btn-open-settings')?.addEventListener('click', () => {
    syncNotifyBtn();
    openModal('settings-modal');
  });

  notifyBtn?.addEventListener('click', async () => {
    if (typeof Notification === 'undefined') return;
    const muted = localStorage.getItem(PUSH_MUTED_KEY) === '1';
    if (Notification.permission === 'granted' && !muted) {
      localStorage.setItem(PUSH_MUTED_KEY, '1');
      await withOneSignal((OneSignal) => OneSignal.User.PushSubscription.optOut()).catch(() => {});
      syncNotifyBtn();
      showToast('Đã tắt thông báo đẩy.', 'info');
      return;
    }

    let perm = Notification.permission;
    if (perm !== 'granted') {
      perm = await Notification.requestPermission();
    }
    if (perm === 'granted') {
      localStorage.removeItem(PUSH_MUTED_KEY);
      if (state.currentUser?.groupId) {
        await withOneSignal(async (OneSignal) => {
          await OneSignal.login(state.currentUser.uid);
          await OneSignal.User.addTag('groupId', state.currentUser.groupId);
          await OneSignal.User.PushSubscription.optIn();
        }).catch((err) => {
          showToast('Chưa kết nối được thiết bị với dịch vụ thông báo. ' + (err.message || ''), 'error');
        });
      }
      syncNotifyBtn();
      showToast('Đã bật thông báo lịch mới & lịch sắp tới!', 'success');
      checkUpcomingNotifications(state.appointments);
    } else {
      syncNotifyBtn();
      showToast('Bạn đã từ chối quyền thông báo.', 'error');
    }
  });

  // Cài app về điện thoại (Android & iOS)
  let deferredInstallPrompt = null;
  const installBtn = document.getElementById('btn-install-app');
  const installPromptBtn = document.getElementById('btn-install-prompt');
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const isMobileOrSafari = /android|iphone|ipad|ipod/i.test(navigator.userAgent);
  const openedViaInviteLink = Boolean(readPendingInvite() || /[?&]invite=/i.test(window.location.search));

  if (!isStandalone && isMobileOrSafari) {
    installBtn.classList.remove('hidden');
  }

  if (!isStandalone && isMobileOrSafari && !openedViaInviteLink) {
    const installModal = document.getElementById('install-modal');
    const installTitle = document.getElementById('install-modal-title');
    if (installTitle) installTitle.textContent = 'Cài app để sử dụng';
    installModal?.querySelectorAll('[data-close-modal="install-modal"]').forEach((el) => {
      el.classList.add('hidden');
    });
    if (installModal) {
      installModal.dataset.locked = '1';
      installModal.style.background = 'var(--bg, #f5f8fc)';
      installModal.classList.remove('hidden');
      document.documentElement.style.overflow = 'hidden';
      document.body.style.overflow = 'hidden';
      const appScreen = document.getElementById('app-view');
      const loginScreen = document.getElementById('login-view');
      if (appScreen) appScreen.style.display = 'none';
      if (loginScreen) loginScreen.style.display = 'none';
    }
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (!isStandalone) {
      installBtn.classList.remove('hidden');
      installPromptBtn.classList.remove('hidden');
    }
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    installBtn.classList.add('hidden');
    installPromptBtn.classList.add('hidden');
    closeModal('install-modal');
    showToast('Đã cài app Lịch Nhóm về máy!', 'success');
  });

  installBtn.addEventListener('click', () => {
    openModal('install-modal');
  });

  installPromptBtn.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice;
    if (choice.outcome === 'accepted') {
      deferredInstallPrompt = null;
      closeModal('install-modal');
    }
  });

  // Giao diện 4 Theme: Sáng / Tối / Hồng nhạt sen / Nâu đất nhạt
  const VALID_THEMES = ['light', 'dark', 'lotus', 'earth'];
  const THEME_META_COLORS = {
    light: '#be185d',
    dark: '#0f172a',
    lotus: '#b82e64',
    earth: '#8b5a2b'
  };
  const applyTheme = (theme) => {
    const clean = VALID_THEMES.includes(theme) ? theme : 'lotus';
    document.documentElement.setAttribute('data-theme', clean);
    document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.themeChoice === clean);
    });
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', THEME_META_COLORS[clean] || '#b82e64');
  };

  let initialTheme = 'lotus';
  try {
    const savedTheme = localStorage.getItem(THEME_PREF_KEY);
    if (VALID_THEMES.includes(savedTheme)) {
      initialTheme = savedTheme;
    }
  } catch (_) {}
  applyTheme(initialTheme);

  document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.themeChoice || 'lotus';
      applyTheme(next);
      try {
        localStorage.setItem(THEME_PREF_KEY, next);
      } catch (_) {}
    });
  });

  // Hiện/ẩn mật khẩu
  document.querySelectorAll('.toggle-pw-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-toggle-pw') || btn.getAttribute('data-target');
      const target = document.getElementById(targetId);
      if (!target) return;
      const isHidden = target.type === 'password';
      target.type = isHidden ? 'text' : 'password';
      const icon = btn.querySelector('.material-symbols-outlined');
      if (icon) icon.textContent = isHidden ? 'visibility_off' : 'visibility';
    });
  });

  // Tự điền thông tin đăng nhập đã nhớ
  try {
    const saved = localStorage.getItem(SAVED_LOGIN_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed?.email) document.getElementById('login-email').value = parsed.email;
      if (parsed?.password) document.getElementById('login-password').value = parsed.password;
      document.getElementById('login-remember').checked = true;
    }
  } catch (_) {}

  // Chuyển tab Đăng nhập / Đăng ký
  const tabLoginBtn = document.getElementById('btn-auth-tab-login');
  const tabRegBtn = document.getElementById('btn-auth-tab-register');
  const loginFormEl = document.getElementById('login-form');
  const regFormEl = document.getElementById('register-form');

  const switchAuthTab = (mode) => {
    const isLogin = mode === 'login';
    tabLoginBtn.classList.toggle('active', isLogin);
    tabRegBtn.classList.toggle('active', !isLogin);
    loginFormEl.classList.toggle('hidden', !isLogin);
    regFormEl.classList.toggle('hidden', isLogin);
    document.getElementById('reset-password-form')?.classList.add('hidden');
  };
  tabLoginBtn.addEventListener('click', () => switchAuthTab('login'));
  tabRegBtn.addEventListener('click', () => switchAuthTab('register'));

  // Quên mật khẩu (form đặt lại)
  const forgotBtn = document.getElementById('btn-forgot-password');
  const resetFormEl = document.getElementById('reset-password-form');
  const backToLoginBtn = document.getElementById('btn-back-to-login');
  forgotBtn?.addEventListener('click', () => {
    if (!resetFormEl) return;
    const email = (document.getElementById('login-email')?.value || '').trim();
    const resetEmailInput = document.getElementById('reset-email');
    if (resetEmailInput && email) resetEmailInput.value = email;
    document.getElementById('reset-password-error')?.classList.add('hidden');
    document.getElementById('reset-password-success')?.classList.add('hidden');
    loginFormEl.classList.add('hidden');
    regFormEl.classList.add('hidden');
    resetFormEl.classList.remove('hidden');
  });

  backToLoginBtn?.addEventListener('click', () => {
    resetFormEl?.classList.add('hidden');
    loginFormEl.classList.remove('hidden');
  });

  resetFormEl?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('reset-password-error');
    const okEl = document.getElementById('reset-password-success');
    const btn = document.getElementById('reset-password-submit');
    errEl?.classList.add('hidden');
    okEl?.classList.add('hidden');
    const wait = getPasswordResetWaitSeconds();
    if (wait > 0) {
      if (errEl) {
        errEl.textContent = `Vui lòng đợi ${wait}s trước khi gửi lại.`;
        errEl.classList.remove('hidden');
      }
      return;
    }
    const email = (document.getElementById('reset-email')?.value || '').trim();
    if (btn) btn.disabled = true;
    try {
      await resetPasswordWithEmail(email);
      if (okEl) {
        okEl.textContent = 'Đã gửi email đặt lại mật khẩu! Hãy kiểm tra hộp thư (cả mục Spam).';
        okEl.classList.remove('hidden');
      }
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || 'Không thể gửi email đặt lại mật khẩu.';
        errEl.classList.remove('hidden');
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // Đăng nhập
  loginFormEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('login-error');
    const submitBtn = document.getElementById('login-submit');
    errEl.classList.add('hidden');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Đang đăng nhập...';

    try {
      const email = document.getElementById('login-email').value;
      const password = document.getElementById('login-password').value;
      const remember = document.getElementById('login-remember').checked;
      await loginWithEmail(email, password);
      try {
        if (remember) {
          localStorage.setItem(SAVED_LOGIN_KEY, JSON.stringify({ email, password }));
        } else {
          localStorage.removeItem(SAVED_LOGIN_KEY);
        }
      } catch (_) {}
    } catch (err) {
      errEl.textContent = 'Email hoặc mật khẩu chưa đúng, hoặc tài khoản chưa được cấp.';
      errEl.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Đăng nhập';
    }
  });

  // Tự đăng ký tài khoản
  regFormEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('register-error');
    const submitBtn = document.getElementById('register-submit');
    errEl.classList.add('hidden');

    const name = document.getElementById('reg-name').value.trim();
    const email = document.getElementById('reg-email').value.trim();
    const password = document.getElementById('reg-password').value;
    const color = document.getElementById('reg-color').value || '#db2777';

    submitBtn.disabled = true;
    submitBtn.textContent = 'Đang đăng ký...';

    try {
      await registerWithEmail({ name, email, password, color });
      regFormEl.reset();
      showToast('Đăng ký thành công!', 'success');
    } catch (err) {
      if (err.code === 'auth/email-already-in-use') {
        errEl.textContent = 'Email này đã được đăng ký tài khoản rồi.';
      } else if (err.code === 'auth/invalid-email') {
        errEl.textContent = 'Địa chỉ email không hợp lệ.';
      } else {
        errEl.textContent = err.message || 'Không thể đăng ký tài khoản.';
      }
      errEl.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Đăng ký tài khoản';
    }
  });

  // Đăng xuất
  document.getElementById('btn-logout').addEventListener('click', async () => {
    clearSubscriptions();
    clearHolidayDecorations();
    initOneSignalForUser(null);
    await logoutUser();
  });

  // Chỉnh sửa hồ sơ cá nhân
  let pendingAvatarUrl = undefined;
  const avatarPreviewEl = document.getElementById('profile-avatar');
  const avatarInputEl = document.getElementById('profile-avatar-input');

  const renderProfileAvatarPreview = (url, name, color) => {
    avatarPreviewEl.innerHTML = '';
    avatarPreviewEl.style.background = color || '#db2777';
    if (url) {
      const img = document.createElement('img');
      img.src = url;
      img.alt = name || 'Avatar';
      avatarPreviewEl.appendChild(img);
    } else {
      avatarPreviewEl.textContent = (name || '?').trim().charAt(0).toUpperCase();
    }
  };

  avatarInputEl.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const size = 160;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        pendingAvatarUrl = canvas.toDataURL('image/jpeg', 0.8);
        renderProfileAvatarPreview(
          pendingAvatarUrl,
          document.getElementById('profile-name').value,
          document.getElementById('profile-color').value
        );
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });

  document.getElementById('btn-remove-avatar').addEventListener('click', () => {
    pendingAvatarUrl = '';
    avatarInputEl.value = '';
    renderProfileAvatarPreview(
      '',
      document.getElementById('profile-name').value,
      document.getElementById('profile-color').value
    );
  });

  document.getElementById('profile-color-swatches')?.querySelectorAll('.color-swatch').forEach((swatch) => {
    swatch.addEventListener('click', () => {
      const col = swatch.getAttribute('data-color');
      const colorInput = document.getElementById('profile-color');
      if (col && colorInput) {
        colorInput.value = col;
        renderProfileAvatarPreview(
          pendingAvatarUrl !== undefined ? pendingAvatarUrl : state.currentUser?.avatarUrl,
          document.getElementById('profile-name')?.value || state.currentUser?.name,
          col
        );
      }
    });
  });

  document.getElementById('profile-forgot-password')?.addEventListener('click', async () => {
    const errEl = document.getElementById('profile-reset-error');
    const okEl = document.getElementById('profile-reset-success');
    errEl?.classList.add('hidden');
    okEl?.classList.add('hidden');
    const email = state.currentUser?.email;
    if (!email) return;
    const wait = getPasswordResetWaitSeconds();
    if (wait > 0) {
      if (errEl) {
        errEl.textContent = `Vui lòng đợi ${wait}s trước khi gửi lại.`;
        errEl.classList.remove('hidden');
      }
      return;
    }
    try {
      await resetPasswordWithEmail(email);
      if (okEl) {
        okEl.textContent = `Đã gửi liên kết đặt lại mật khẩu tới ${email}.`;
        okEl.classList.remove('hidden');
      }
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || 'Không thể gửi email đặt lại mật khẩu.';
        errEl.classList.remove('hidden');
      }
    }
  });

  document.getElementById('btn-edit-profile').addEventListener('click', () => {
    if (!state.currentUser) return;
    pendingAvatarUrl = undefined;
    avatarInputEl.value = '';
    document.getElementById('profile-name').value = state.currentUser.name || '';
    document.getElementById('profile-color').value = state.currentUser.color || '#db2777';
    document.getElementById('profile-new-password').value = '';
    document.getElementById('profile-form-error').classList.add('hidden');
    document.getElementById('profile-reset-error')?.classList.add('hidden');
    document.getElementById('profile-reset-success')?.classList.add('hidden');
    const previewEmail = document.getElementById('profile-preview-email');
    if (previewEmail) previewEmail.textContent = state.currentUser.email || '';
    const roleBadge = document.getElementById('profile-role-badge');
    if (roleBadge) roleBadge.textContent = state.currentUser.role === 'leader' ? 'Trưởng nhóm' : 'Thành viên';
    renderProfileAvatarPreview(
      state.currentUser.avatarUrl,
      state.currentUser.name,
      state.currentUser.color
    );
    openModal('profile-modal');
  });

  document.getElementById('profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('profile-form-error');
    const saveBtn = document.getElementById('profile-submit-btn');
    errEl.classList.add('hidden');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Đang lưu...';

    try {
      const name = document.getElementById('profile-name').value;
      const color = document.getElementById('profile-color').value;
      const newPassword = document.getElementById('profile-new-password').value;
      await updateOwnProfile(state.currentUser.uid, {
        name,
        color,
        avatarUrl: pendingAvatarUrl,
        newPassword
      });
      state.currentUser = {
        ...state.currentUser,
        name: name.trim(),
        color,
        ...(pendingAvatarUrl !== undefined ? { avatarUrl: pendingAvatarUrl } : {})
      };
      if (newPassword) {
        try {
          const saved = localStorage.getItem(SAVED_LOGIN_KEY);
          if (saved) {
            const parsed = JSON.parse(saved);
            localStorage.setItem(SAVED_LOGIN_KEY, JSON.stringify({ email: parsed.email, password: newPassword }));
          }
        } catch (_) {}
      }
      closeModal('profile-modal');
      refreshAllViews();
      showToast('Đã cập nhật hồ sơ cá nhân', 'success');
    } catch (err) {
      errEl.textContent =
        err.code === 'auth/requires-recent-login'
          ? 'Vui lòng đăng xuất và đăng nhập lại trước khi đổi mật khẩu.'
          : err.message || 'Không thể cập nhật hồ sơ.';
      errEl.classList.remove('hidden');
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Lưu thay đổi';
    }
  });

  // Chuyển tuần/tháng/kỳ thống kê
  let isTransitioning = false;
  function runConnectedTransition(direction, applyChange, onDone = null) {
    const viewEl =
      state.viewMode === 'week'
        ? document.getElementById('week-timetable-view')
        : state.viewMode === 'month'
          ? document.getElementById('calendar-grid')
          : null;
    if (!viewEl) {
      applyChange();
      return;
    }
    if (isTransitioning) return;
    isTransitioning = true;

    const outClass = direction === 'next' ? 'anim-slide-out-next' : 'anim-slide-out-prev';
    const inClass = direction === 'next' ? 'anim-slide-next' : 'anim-slide-prev';

    const parent = viewEl.parentElement;
    const ghost = viewEl.cloneNode(true);
    ghost.removeAttribute('id');
    ghost.classList.add('transition-ghost');
    ghost.style.position = 'absolute';
    ghost.style.top = `${viewEl.offsetTop}px`;
    ghost.style.left = `${viewEl.offsetLeft}px`;
    ghost.style.width = `${viewEl.offsetWidth}px`;
    ghost.style.height = `${viewEl.offsetHeight}px`;
    ghost.style.pointerEvents = 'none';
    ghost.style.zIndex = '5';
    ghost.scrollTop = viewEl.scrollTop;
    ghost.scrollLeft = viewEl.scrollLeft;

    parent.style.position = 'relative';
    parent.style.overflow = 'hidden';
    parent.appendChild(ghost);

    applyChange();

    ghost.classList.add(outClass);
    viewEl.classList.add(inClass);

    setTimeout(() => {
      ghost.remove();
      viewEl.classList.remove(inClass);
      parent.style.overflow = '';
      isTransitioning = false;
      if (typeof onDone === 'function') onDone();
    }, 280);
  }

  function shiftStatsPeriod(delta) {
    if (state.statsPeriod === 'day') {
      state.statsDate = addDays(state.statsDate, delta);
      document.getElementById('stats-date-input').value = state.statsDate;
    } else if (state.statsPeriod === 'month') {
      let [y, m] = state.statsMonth.split('-').map(Number);
      m += delta;
      if (m < 1) { m = 12; y -= 1; }
      if (m > 12) { m = 1; y += 1; }
      state.statsMonth = `${y}-${String(m).padStart(2, '0')}`;
      document.getElementById('stats-month-input').value = state.statsMonth;
    } else {
      state.statsYear = (Number(state.statsYear) || initialYM.year) + delta;
      document.getElementById('stats-year-input').value = String(state.statsYear);
    }
    subscribeActiveRange();
    refreshAllViews();
  }

  document.getElementById('btn-prev-period').addEventListener('click', () => {
    runConnectedTransition('prev', () => {
      if (state.viewMode === 'stats') {
        shiftStatsPeriod(-1);
        return;
      }
      if (state.viewMode === 'week') {
        state.selectedDate = addDays(state.selectedDate, -7);
        const [y, m] = state.selectedDate.split('-').map(Number);
        if (y !== state.viewYear || m !== state.viewMonth) {
          state.viewYear = y;
          state.viewMonth = m;
          subscribeActiveRange();
        }
      } else if (state.viewMode === 'month') {
        if (state.viewMonth === 1) {
          state.viewMonth = 12;
          state.viewYear -= 1;
        } else {
          state.viewMonth -= 1;
        }
        subscribeActiveRange();
      }
      refreshAllViews();
    });
  });

  document.getElementById('btn-next-period').addEventListener('click', () => {
    runConnectedTransition('next', () => {
      if (state.viewMode === 'stats') {
        shiftStatsPeriod(1);
        return;
      }
      if (state.viewMode === 'week') {
        state.selectedDate = addDays(state.selectedDate, 7);
        const [y, m] = state.selectedDate.split('-').map(Number);
        if (y !== state.viewYear || m !== state.viewMonth) {
          state.viewYear = y;
          state.viewMonth = m;
          subscribeActiveRange();
        }
      } else if (state.viewMode === 'month') {
        if (state.viewMonth === 12) {
          state.viewMonth = 1;
          state.viewYear += 1;
        } else {
          state.viewMonth += 1;
        }
        subscribeActiveRange();
      }
      refreshAllViews();
    });
  });

  // Vuốt ngang trên lịch tuần/tháng để chuyển tuần/tháng mới
  let touchStartX = 0;
  let touchStartY = 0;
  let touchTracking = false;

  const attachSwipe = (el) => {
    if (!el) return;
    el.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      touchTracking = true;
    }, { passive: true });

    el.addEventListener('touchend', (e) => {
      if (!touchTracking || e.changedTouches.length !== 1) return;
      touchTracking = false;
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      if (Math.abs(dx) < 85 || Math.abs(dx) < Math.abs(dy) * 1.8) return;
      if (el.id === 'week-timetable-view') {
        if (dx < 0) {
          const atRight = el.scrollLeft + el.clientWidth >= el.scrollWidth - 8;
          if (!atRight && el.scrollWidth > el.clientWidth + 10) return;
          document.getElementById('btn-next-period').click();
        } else {
          if (el.scrollLeft > 8) return;
          document.getElementById('btn-prev-period').click();
        }
      } else {
        if (dx < 0) document.getElementById('btn-next-period').click();
        else document.getElementById('btn-prev-period').click();
      }
    }, { passive: true });
  };

  attachSwipe(document.getElementById('week-timetable-view'));
  attachSwipe(document.getElementById('month-view'));

  document.getElementById('btn-today').addEventListener('click', () => {
    const ym = getCurrentYearMonthVN();
    const today = getTodayVN();
    const dir = today > state.selectedDate ? 'next' : today < state.selectedDate ? 'prev' : null;
    const applyToday = () => {
      state.viewYear = ym.year;
      state.viewMonth = ym.month;
      state.selectedDate = today;
      state.statsDate = today;
      state.statsMonth = `${ym.year}-${String(ym.month).padStart(2, '0')}`;
      state.statsYear = ym.year;
      document.getElementById('stats-date-input').value = state.statsDate;
      document.getElementById('stats-month-input').value = state.statsMonth;
      document.getElementById('stats-year-input').value = String(state.statsYear);
      resetWeekScroll();
      subscribeActiveRange();
      refreshAllViews();
    };
    if (dir && state.viewMode !== 'stats' && state.viewMode !== 'customers') {
      runConnectedTransition(dir, applyToday);
    } else {
      applyToday();
    }
  });

  document.getElementById('period-label')?.addEventListener('click', () => {
    if (state.viewMode === 'stats' || state.viewMode === 'customers') return;
    const nextMode = state.viewMode === 'month' ? 'week' : 'month';
    state.viewMode = nextMode;
    subscribeActiveRange();
    refreshAllViews();
  });

  document.getElementById('btn-view-week').addEventListener('click', () => {
    const needResub = state.viewMode === 'stats' || state.viewMode === 'customers';
    state.viewMode = 'week';
    if (needResub) subscribeActiveRange();
    refreshAllViews();
  });

  document.getElementById('btn-view-month')?.addEventListener('click', () => {
    const needResub = state.viewMode === 'stats' || state.viewMode === 'customers';
    state.viewMode = 'month';
    if (needResub) subscribeActiveRange();
    refreshAllViews();
  });

  document.getElementById('btn-view-stats').addEventListener('click', () => {
    state.viewMode = 'stats';
    document.getElementById('stats-date-input').value = state.statsDate;
    document.getElementById('stats-month-input').value = state.statsMonth;
    document.getElementById('stats-year-input').value = String(state.statsYear);
    subscribeActiveRange();
    refreshAllViews();
  });

  document.getElementById('btn-view-customers')?.addEventListener('click', () => {
    state.viewMode = 'customers';
    subscribeActiveRange();
    refreshAllViews();
  });

  document.getElementById('customers-search-input')?.addEventListener('input', (e) => {
    state.customerSearch = e.target.value || '';
    refreshAllViews();
  });

  document.getElementById('customers-tier-select')?.addEventListener('change', (e) => {
    state.customerTier = e.target.value || 'ALL';
    refreshAllViews();
  });

  // Gợi ý khách cũ khi đặt lịch mới (chỉ điền Tên, SĐT, Địa điểm; không điền giá, giờ, dịch vụ)
  const suggestBox = document.getElementById('customer-suggest-list');
  const custNameInput = document.getElementById('appt-customer-name');
  const custPhoneInput = document.getElementById('appt-customer-phone');
  const applyCustomerContact = (c) => {
    if (!c) return;
    if (custNameInput) custNameInput.value = c.name;
    if (custPhoneInput && c.phone) custPhoneInput.value = c.phone;
    const locInput = document.getElementById('appt-location');
    if (locInput && c.location) locInput.value = c.location;
  };
  const renderCustomerSuggestions = (rawQuery) => {
    if (!suggestBox) return;
    const q = (rawQuery || '').trim().toLowerCase();
    if (q.length < 1 || document.getElementById('appt-id')?.value) {
      suggestBox.classList.add('hidden');
      suggestBox.innerHTML = '';
      return;
    }
    const sourceList = state.allCustomers.length > 0 ? state.allCustomers : state.appointments;
    const matches = aggregateFinishedCustomers(sourceList)
      .filter((c) => c.name.toLowerCase().includes(q) || (c.phone || '').toLowerCase().includes(q))
      .slice(0, 4);
    if (matches.length === 0) {
      suggestBox.classList.add('hidden');
      suggestBox.innerHTML = '';
      return;
    }
    suggestBox.innerHTML = '';
    for (const c of matches) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'customer-suggest-item';
      const infoParts = [c.phone, c.location].filter(Boolean).join(' · ');
      btn.innerHTML = `<span><strong>${c.name}</strong>${infoParts ? ` · ${infoParts}` : ''}</span><span class="tier-badge tier-${c.tier.key}">${c.tier.label} (${c.visitCount})</span>`;
      btn.addEventListener('click', () => {
        applyCustomerContact(c);
        suggestBox.classList.add('hidden');
      });
      suggestBox.appendChild(btn);
    }
    suggestBox.classList.remove('hidden');
  };
  custNameInput?.addEventListener('input', (e) => renderCustomerSuggestions(e.target.value));
  custNameInput?.addEventListener('change', (e) => {
    if (document.getElementById('appt-id')?.value) return;
    const q = (e.target.value || '').trim().toLowerCase();
    if (!q) return;
    const sourceList = state.allCustomers.length > 0 ? state.allCustomers : state.appointments;
    const exactMatches = aggregateFinishedCustomers(sourceList).filter((c) => c.name.toLowerCase() === q);
    if (exactMatches.length === 1) {
      applyCustomerContact(exactMatches[0]);
      suggestBox?.classList.add('hidden');
    }
  });
  custPhoneInput?.addEventListener('input', (e) => renderCustomerSuggestions(e.target.value));

  // Xuất ảnh lịch tuần / ngày đẹp để chia sẻ (ẩn giá & SĐT)
  let shareCardMode = 'week';
  let shareCardTheme = 'bloc';
  let shareHideCustomer = true;
  let shareDayDate = state.selectedDate;

  const renderShareDayChips = () => {
    const daysRow = document.getElementById('share-days-row');
    if (!daysRow) return;
    daysRow.classList.toggle('hidden', shareCardMode !== 'day');
    if (shareCardMode !== 'day') return;
    const wDays = getWeekDays(shareDayDate || state.selectedDate);
    daysRow.innerHTML = '';
    for (const d of wDays) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn btn-outline btn-sm ${d.dateStr === shareDayDate ? 'active' : ''}`;
      if (d.dateStr === shareDayDate) {
        btn.style.borderColor = 'var(--primary)';
        btn.style.color = 'var(--primary)';
      }
      btn.textContent = `${d.weekdayShort} ${Number(d.dateStr.split('-')[2])}`;
      btn.addEventListener('click', () => {
        shareDayDate = d.dateStr;
        renderSharePreview();
      });
      daysRow.appendChild(btn);
    }
  };

  const renderSharePreview = () => {
    const canvas = document.getElementById('share-schedule-canvas');
    document.getElementById('btn-share-mode-week')?.classList.toggle('active', shareCardMode === 'week');
    document.getElementById('btn-share-mode-day')?.classList.toggle('active', shareCardMode === 'day');
    document.querySelectorAll('.share-theme-btn').forEach((btn) => {
      const active = btn.dataset.shareTheme === shareCardTheme;
      btn.classList.toggle('active', active);
      btn.style.borderColor = active ? 'var(--primary)' : '';
      btn.style.color = active ? 'var(--primary)' : '';
    });
    document.querySelectorAll('.share-priv-btn').forEach((btn) => {
      const active = (btn.dataset.sharePriv === 'hide') === shareHideCustomer;
      btn.classList.toggle('active', active);
      btn.style.borderColor = active ? 'var(--primary)' : '';
      btn.style.color = active ? 'var(--primary)' : '';
    });
    renderShareDayChips();
    drawScheduleShareCard(canvas, {
      mode: shareCardMode,
      selectedDate: shareDayDate || state.selectedDate,
      theme: shareCardTheme,
      hideCustomerName: shareHideCustomer,
      appointments: state.appointments,
      filterUid: state.filterUid
    });
  };

  document.getElementById('btn-share-schedule-img')?.addEventListener('click', () => {
    if (!state.currentUser?.groupId) {
      showToast('Vui lòng tham gia nhóm trước khi xuất ảnh lịch.', 'error');
      return;
    }
    shareCardMode = 'week';
    shareDayDate = state.selectedDate;
    renderSharePreview();
    const nativeBtn = document.getElementById('btn-share-native');
    if (nativeBtn) {
      nativeBtn.classList.toggle('hidden', typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function');
    }
    openModal('share-image-modal');
  });

  document.getElementById('btn-share-mode-week')?.addEventListener('click', () => {
    shareCardMode = 'week';
    renderSharePreview();
  });

  document.getElementById('btn-share-mode-day')?.addEventListener('click', () => {
    shareCardMode = 'day';
    const baseDate = shareDayDate || state.selectedDate;
    const weekDates = getWeekDays(baseDate).map((d) => d.dateStr);
    const hasActiveOn = (dStr) =>
      state.appointments.some(
        (a) =>
          a.status === 'active' &&
          a.date === dStr &&
          (state.filterUid === 'ALL' || a.assigneeId === state.filterUid)
      );
    if (!hasActiveOn(baseDate)) {
      const firstBooked = weekDates.find(hasActiveOn);
      shareDayDate = firstBooked || baseDate;
    } else {
      shareDayDate = baseDate;
    }
    renderSharePreview();
  });

  document.querySelectorAll('.share-theme-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      shareCardTheme = btn.dataset.shareTheme || 'bloc';
      renderSharePreview();
    });
  });

  document.querySelectorAll('.share-priv-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      shareHideCustomer = btn.dataset.sharePriv !== 'show';
      renderSharePreview();
    });
  });

  document.getElementById('btn-share-download')?.addEventListener('click', () => {
    const canvas = document.getElementById('share-schedule-canvas');
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `lich-${shareCardMode}-${shareDayDate || state.selectedDate}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast('Đã tải ảnh lịch về máy!', 'success');
    }, 'image/png');
  });

  document.getElementById('btn-share-native')?.addEventListener('click', () => {
    const canvas = document.getElementById('share-schedule-canvas');
    if (!canvas) return;
    canvas.toBlob(async (blob) => {
      if (!blob) return;
      const file = new File([blob], `lich-${shareCardMode}-${shareDayDate || state.selectedDate}.png`, { type: 'image/png' });
      try {
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({
            files: [file],
            title: state.currentUser?.groupName || 'Lịch Nhóm'
          });
          return;
        }
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
      document.getElementById('btn-share-download')?.click();
    }, 'image/png');
  });

  document.getElementById('btn-stats-day').addEventListener('click', () => {
    state.statsPeriod = 'day';
    subscribeActiveRange();
    refreshAllViews();
  });

  document.getElementById('btn-stats-month').addEventListener('click', () => {
    state.statsPeriod = 'month';
    subscribeActiveRange();
    refreshAllViews();
  });

  document.getElementById('btn-stats-year').addEventListener('click', () => {
    state.statsPeriod = 'year';
    subscribeActiveRange();
    refreshAllViews();
  });

  document.getElementById('stats-date-input').addEventListener('change', (e) => {
    if (!e.target.value) return;
    state.statsDate = e.target.value;
    subscribeActiveRange();
  });

  document.getElementById('stats-month-input').addEventListener('change', (e) => {
    if (!e.target.value) return;
    state.statsMonth = e.target.value;
    subscribeActiveRange();
  });

  const onStatsYearChange = (e) => {
    const yr = Number(e.target.value);
    if (!yr || yr < 2020 || yr > 2100) return;
    state.statsYear = yr;
    subscribeActiveRange();
  };
  document.getElementById('stats-year-input').addEventListener('change', onStatsYearChange);
  document.getElementById('stats-year-input').addEventListener('input', onStatsYearChange);

  document.getElementById('week-hint-banner').addEventListener('click', () => {
    if (!state.nextHintDate) return;
    const targetDate = state.nextHintDate;
    runConnectedTransition(
      'next',
      () => openWeekAtDate(targetDate),
      () => scrollWeekToDate(targetDate)
    );
  });

  const filterBtn = document.getElementById('btn-schedule-filter');
  const filterMenu = document.getElementById('schedule-filter-menu');
  const filterWrap = document.getElementById('schedule-filter-wrap');
  filterBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!filterMenu) return;
    const isOpen = !filterMenu.classList.contains('hidden');
    filterMenu.classList.toggle('hidden', isOpen);
    filterBtn.setAttribute('aria-expanded', isOpen ? 'false' : 'true');
  });
  document.addEventListener('click', (e) => {
    if (!filterMenu || !filterWrap || filterMenu.classList.contains('hidden')) return;
    if (!filterWrap.contains(e.target)) {
      filterMenu.classList.add('hidden');
      filterBtn?.setAttribute('aria-expanded', 'false');
    }
  });

  document.getElementById('toggle-show-cancelled').addEventListener('change', (e) => {
    state.showCancelled = e.target.checked;
    refreshAllViews();
  });

  document.getElementById('toggle-only-booked')?.addEventListener('change', (e) => {
    if (!state.currentUser?.groupId) {
      e.target.checked = false;
      state.onlyBookedDays = false;
      showToast('Vui lòng tạo nhóm hoặc tham gia nhóm trước khi lọc.', 'error');
      return;
    }
    state.onlyBookedDays = e.target.checked;
    subscribeActiveRange();
    refreshAllViews();
  });

  document.getElementById('appt-price').addEventListener('input', (e) => {
    const input = e.target;
    const cleaned = input.value.replace(/[^0-9.]/g, '');
    const parts = cleaned.split('.');
    const normalized = parts.length > 2 ? `${parts[0]}.${parts.slice(1).join('')}` : cleaned;
    input.value = formatPriceInput(normalized);
  });

  document.getElementById('btn-add-appt').addEventListener('click', () => openNewAppointmentModal());
  document.getElementById('fab-add-appt')?.addEventListener('click', () => openNewAppointmentModal());

  // Lưu lịch hẹn (đặt mới hoặc sửa)
  document.getElementById('appointment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('appt-form-error');
    const submitBtn = document.getElementById('appt-submit-btn');
    errEl.classList.add('hidden');
    submitBtn.disabled = true;

    const apptId = document.getElementById('appt-id').value;
    const rawPrice = document.getElementById('appt-price').value.trim().replace(/,/g, '');
    const payload = {
      assigneeId: document.getElementById('appt-assignee').value,
      customerName: document.getElementById('appt-customer-name').value,
      customerPhone: document.getElementById('appt-customer-phone').value,
      service: document.getElementById('appt-service').value,
      location: document.getElementById('appt-location').value,
      price: rawPrice ? Number(rawPrice) : 0,
      date: document.getElementById('appt-date').value,
      startTime: document.getElementById('appt-start-time').value,
      endTime: document.getElementById('appt-end-time').value
    };

    try {
      if (apptId) {
        await updateAppointment(apptId, payload, state.currentUser);
        showToast('Đã cập nhật lịch hẹn', 'success');
      } else {
        const appointmentId = await createAppointment(payload, state.currentUser);
        showToast('Đã đặt lịch thành công', 'success');
        void notifyGroupViaWorker('new', { appointmentId });
      }
      document.getElementById('appt-id').value = '';
      state.selectedDate = payload.date;
      const [y, m] = payload.date.split('-').map(Number);
      if (y && m && (y !== state.viewYear || m !== state.viewMonth)) {
        state.viewYear = y;
        state.viewMonth = m;
        subscribeMonthAppointments();
      }
      closeModal('appointment-modal');
    } catch (err) {
      errEl.textContent = err.message || 'Không thể lưu lịch hẹn.';
      errEl.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
    }
  });

  // Huỷ lịch hẹn
  document.getElementById('cancel-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('cancel-form-error');
    errEl.classList.add('hidden');
    const apptId = document.getElementById('cancel-appt-id').value;
    const reason = document.getElementById('cancel-reason').value;
    try {
      await cancelAppointment(apptId, reason, state.currentUser);
      closeModal('cancel-modal');
      showToast('Đã huỷ lịch hẹn', 'success');
      void notifyGroupViaWorker('cancelled', { appointmentId: apptId });
    } catch (err) {
      errEl.textContent = err.message || 'Không thể huỷ lịch hẹn.';
      errEl.classList.remove('hidden');
    }
  });

  // Quản lý nhóm & thành viên
  const tabListBtn = document.getElementById('btn-team-tab-list');
  const tabQrBtn = document.getElementById('btn-team-tab-qr');
  const tabCreateBtn = document.getElementById('btn-team-tab-create');
  const listSection = document.getElementById('team-list-section');
  const qrSection = document.getElementById('team-qr-section');
  const createSection = document.getElementById('team-create-section');

  const switchTeamTab = (tab) => {
    const isList = tab === 'list';
    const isQr = tab === 'qr';
    const isCreate = tab === 'create';
    tabListBtn?.classList.toggle('active', isList);
    tabQrBtn?.classList.toggle('active', isQr);
    tabCreateBtn?.classList.toggle('active', isCreate);
    listSection?.classList.toggle('hidden', !isList);
    qrSection?.classList.toggle('hidden', !isQr);
    createSection?.classList.toggle('hidden', !isCreate);
    if (!isQr) stopQrCamera();
    if (isQr) renderTeamQrPreview();
  };
  tabListBtn?.addEventListener('click', () => switchTeamTab('list'));
  tabQrBtn?.addEventListener('click', () => switchTeamTab('qr'));
  tabCreateBtn?.addEventListener('click', () => switchTeamTab('create'));
  document.getElementById('btn-open-team-qr')?.addEventListener('click', () => switchTeamTab('qr'));

  document.getElementById('team-search-input')?.addEventListener('input', (e) => {
    renderTeamMembersList(state.users, state.currentUser, handleUpdateMember, e.target.value || '', handleRemoveMember);
  });

  document.getElementById('btn-team-manage').addEventListener('click', () => {
    if (!state.currentUser?.groupId) {
      document.getElementById('group-setup-error').classList.add('hidden');
      openModal('group-setup-modal');
      return;
    }
    document.getElementById('create-member-error').classList.add('hidden');
    document.getElementById('team-search-input').value = '';
    document.getElementById('team-group-name').textContent = state.currentUser?.groupName || 'Nhóm của bạn';
    document.getElementById('team-invite-code').textContent = state.currentUser?.groupId || '---';
    renderTeamQrPreview();
    switchTeamTab('list');
    const isLeader = state.currentUser?.role === 'leader';
    document.getElementById('btn-leave-group')?.classList.toggle('hidden', isLeader);
    document.getElementById('btn-disband-group')?.classList.toggle('hidden', !isLeader);
    renderTeamMembersList(state.users, state.currentUser, handleUpdateMember, '', handleRemoveMember);
    openModal('team-modal');
  });

  function askConfirm(title, message, okLabel = 'Xác nhận') {
    return new Promise((resolve) => {
      const modal = document.getElementById('confirm-modal');
      const titleEl = document.getElementById('confirm-modal-title');
      const msgEl = document.getElementById('confirm-modal-message');
      const okBtn = document.getElementById('btn-confirm-ok');
      const cancelBtn = document.getElementById('btn-confirm-cancel');
      if (!modal || !okBtn || !cancelBtn) {
        resolve(false);
        return;
      }
      if (titleEl) titleEl.textContent = title;
      if (msgEl) msgEl.textContent = message;
      okBtn.textContent = okLabel;

      const cleanup = (result) => {
        okBtn.removeEventListener('click', onOk);
        cancelBtn.removeEventListener('click', onCancel);
        closeModal('confirm-modal');
        resolve(result);
      };
      const onOk = () => cleanup(true);
      const onCancel = () => cleanup(false);
      okBtn.addEventListener('click', onOk);
      cancelBtn.addEventListener('click', onCancel);
      openModal('confirm-modal');
    });
  }

  async function handleRemoveMember(member) {
    if (!member?.uid) return;
    const ok = await askConfirm('Xóa thành viên', `Bạn có chắc muốn xóa "${member.name}" khỏi nhóm?`, 'Xóa');
    if (!ok) return;
    try {
      await removeMemberFromGroup(member.uid);
      showToast(`Đã xóa ${member.name} khỏi nhóm.`, 'success');
    } catch (err) {
      showToast(err.message || 'Không thể xóa thành viên.', 'error');
    }
  }

  document.getElementById('btn-leave-group')?.addEventListener('click', async () => {
    const user = state.currentUser;
    if (!user?.uid || !user?.groupId) return;
    const ok = await askConfirm('Rời nhóm', `Bạn có chắc muốn rời khỏi nhóm "${user.groupName || user.groupId}"?`, 'Rời nhóm');
    if (!ok) return;
    try {
      await notifyGroupViaWorker('left', {});
      await leaveGroup(user.uid);
      closeModal('team-modal');
      clearSubscriptions();
      initOneSignalForUser(null);
      showToast('Đã rời nhóm.', 'success');
    } catch (err) {
      showToast(err.message || 'Không thể rời nhóm.', 'error');
    }
  });

  document.getElementById('btn-disband-group')?.addEventListener('click', async () => {
    const user = state.currentUser;
    if (!user?.uid || !user?.groupId || user.role !== 'leader') return;
    const ok = await askConfirm(
      'Giải tán nhóm',
      `Bạn có chắc muốn giải tán nhóm "${user.groupName || user.groupId}"? Tất cả thành viên sẽ bị đưa ra khỏi nhóm.`,
      'Giải tán'
    );
    if (!ok) return;
    try {
      await notifyGroupViaWorker('disbanded', {});
      await disbandGroup(user.groupId, state.users);
      closeModal('team-modal');
      clearSubscriptions();
      initOneSignalForUser(null);
      showToast('Đã giải tán nhóm.', 'success');
    } catch (err) {
      showToast(err.message || 'Không thể giải tán nhóm.', 'error');
    }
  });

  document.getElementById('btn-copy-invite-code').addEventListener('click', async () => {
    const code = state.currentUser?.groupId;
    if (!code) return;
    if (await copyTextReliable(code)) {
      showToast(`Đã copy mã mời: ${code}`, 'success');
    } else {
      showToast(`Mã mời của nhóm là: ${code}`, 'info');
    }
  });

  const handleCopyInviteLink = async () => {
    const code = state.currentUser?.groupId;
    if (!code) return;
    const inviteUrl = buildGroupInviteUrl(code);
    if (await copyTextReliable(inviteUrl)) {
      showToast('Đã copy link mời nhóm!', 'success');
    } else {
      showToast(`Link mời nhóm: ${inviteUrl}`, 'info');
    }
  };

  document.getElementById('btn-copy-invite-link')?.addEventListener('click', handleCopyInviteLink);
  document.getElementById('team-invite-link-text')?.addEventListener('click', handleCopyInviteLink);

  document.getElementById('btn-copy-qr-img')?.addEventListener('click', () => {
    const user = state.currentUser;
    const canvas = document.getElementById('team-qr-canvas');
    if (!user?.groupId || !canvas) return;
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      const pngPromise = canvasToPngBlob(canvas).then((b) => {
        if (!b) throw new Error('Không tạo được ảnh QR.');
        return b;
      });
      navigator.clipboard
        .write([new ClipboardItem({ 'image/png': pngPromise })])
        .then(() => showToast('Đã copy ảnh mã QR! Chỉ cần dán vào tin nhắn.', 'success'))
        .catch(async () => {
          if (await downloadQrCanvas(canvas, user.groupId)) {
            showToast('Thiết bị không cho copy ảnh trực tiếp, đã tải ảnh QR về máy.', 'info');
          }
        });
      return;
    }
    void downloadQrCanvas(canvas, user.groupId).then((ok) => {
      if (ok) showToast('Trình duyệt không hỗ trợ copy ảnh, đã tải ảnh QR về máy.', 'info');
    });
  });

  document.getElementById('btn-download-qr')?.addEventListener('click', async () => {
    const user = state.currentUser;
    const canvas = document.getElementById('team-qr-canvas');
    if (!user?.groupId || !canvas) return;
    if (await downloadQrCanvas(canvas, user.groupId)) {
      showToast('Đã tải ảnh mã QR.', 'success');
    }
  });

  document.getElementById('btn-share-qr')?.addEventListener('click', async () => {
    const user = state.currentUser;
    const canvas = document.getElementById('team-qr-canvas');
    if (!user?.groupId || !canvas || typeof navigator.share !== 'function') return;
    const inviteUrl = buildGroupInviteUrl(user.groupId);
    const shareTitle = `Mời vào nhóm ${user.groupName || 'Lịch Nhóm'}`;
    const shareText = `Tham gia nhóm "${user.groupName || 'Lịch Nhóm'}" trên Lịch Nhóm (mã ${user.groupId}):`;
    try {
      const blob = await canvasToPngBlob(canvas);
      const file = blob ? new File([blob], `qr-nhom-${user.groupId}.png`, { type: 'image/png' }) : null;
      if (file && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ title: shareTitle, text: `${shareText} ${inviteUrl}`, files: [file] });
      } else {
        await navigator.share({ title: shareTitle, text: shareText, url: inviteUrl });
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        const copied = await copyTextReliable(inviteUrl);
        showToast(copied ? 'Đã copy link mời nhóm để bạn gửi!' : 'Không thể chia sẻ lúc này.', copied ? 'info' : 'error');
      }
    }
  });

  // Chọn/tạo nhóm
  let setupGroupMode = 'create';
  const switchSetupMode = (mode) => {
    setupGroupMode = mode;
    const isCreate = mode === 'create';
    if (isCreate) stopQrCamera();
    document.getElementById('btn-setup-mode-create').classList.toggle('active', isCreate);
    document.getElementById('btn-setup-mode-join').classList.toggle('active', !isCreate);
    document.getElementById('setup-create-box').classList.toggle('hidden', !isCreate);
    document.getElementById('setup-join-box').classList.toggle('hidden', isCreate);
  };
  document.getElementById('btn-setup-mode-create').addEventListener('click', () => switchSetupMode('create'));
  document.getElementById('btn-setup-mode-join').addEventListener('click', () => switchSetupMode('join'));

  const submitDecodedQrInvite = (rawText) => {
    const code = extractInviteFromInput(rawText);
    if (!code) return false;
    const codeInput = document.getElementById('setup-invite-code');
    if (codeInput) codeInput.value = code;
    stopQrCamera();
    showToast(`Đã nhận mã nhóm ${code}, đang tham gia...`, 'info');
    document.getElementById('group-setup-form')?.requestSubmit();
    return true;
  };

  const decodeQrFromSource = async (source, width, height) => {
    if (typeof window.BarcodeDetector === 'function') {
      try {
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        const found = await detector.detect(source);
        const val = found?.find((r) => r.rawValue)?.rawValue;
        if (val) return val;
      } catch (_) {}
    }
    const maxSide = 720;
    const scale = Math.min(1, maxSide / Math.max(width || 1, height || 1));
    const cw = Math.max(1, Math.round((width || 320) * scale));
    const ch = Math.max(1, Math.round((height || 320) * scale));
    const cv = document.createElement('canvas');
    cv.width = cw;
    cv.height = ch;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, cw, ch);
    return decodeQrFromImageData(ctx.getImageData(0, 0, cw, ch));
  };

  document.getElementById('btn-paste-invite')?.addEventListener('click', async () => {
    const codeInput = document.getElementById('setup-invite-code');
    if (!codeInput) return;
    try {
      if (navigator.clipboard?.readText) {
        const txt = await navigator.clipboard.readText();
        const code = extractInviteFromInput(txt);
        if (code) {
          codeInput.value = code;
          showToast(`Đã dán mã mời: ${code}`, 'success');
          return;
        }
      }
    } catch (_) {}
    codeInput.focus();
    showToast('Hãy giữ vào ô nhập và chọn Dán.', 'info');
  });

  document.getElementById('btn-pick-qr-file')?.addEventListener('click', () => {
    document.getElementById('qr-file-input')?.click();
  });

  document.getElementById('qr-file-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const errEl = document.getElementById('group-setup-error');
    errEl?.classList.add('hidden');
    try {
      const img = new Image();
      const objUrl = URL.createObjectURL(file);
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error('Không đọc được file ảnh.'));
        img.src = objUrl;
      });
      URL.revokeObjectURL(objUrl);
      const decoded = await decodeQrFromSource(img, img.naturalWidth, img.naturalHeight);
      if (!decoded || !submitDecodedQrInvite(decoded)) {
        if (errEl) {
          errEl.textContent = 'Không tìm thấy mã QR nhóm hợp lệ trong ảnh này. Hãy chọn ảnh rõ nét hơn hoặc nhập mã LN-...';
          errEl.classList.remove('hidden');
        }
      }
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || 'Không thể đọc ảnh mã QR.';
        errEl.classList.remove('hidden');
      }
    }
  });

  const startQrCameraInto = async ({ boxId, videoId, errEl, onDecoded }) => {
    errEl?.classList.add('hidden');
    if (qrMediaStream) {
      const sameBox = activeQrBoxId === boxId;
      stopQrCamera();
      if (sameBox) return;
    }
    const box = document.getElementById(boxId);
    const videoEl = document.getElementById(videoId);
    if (!navigator.mediaDevices?.getUserMedia || !videoEl || !box) {
      showToast('Thiết bị không mở được camera trực tiếp. Hãy dùng "Chọn ảnh QR" hoặc nhập mã.', 'info');
      return;
    }
    try {
      activeQrBoxId = boxId;
      qrMediaStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false
      });
      videoEl.srcObject = qrMediaStream;
      await videoEl.play();
      box.classList.remove('hidden');

      const scanLoop = async () => {
        if (!qrMediaStream || activeQrBoxId !== boxId) return;
        if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
          try {
            const decoded = await decodeQrFromSource(videoEl, videoEl.videoWidth, videoEl.videoHeight);
            if (decoded && (await onDecoded(decoded))) return;
          } catch (_) {}
        }
        qrScanTimer = setTimeout(scanLoop, 320);
      };
      qrScanTimer = setTimeout(scanLoop, 300);
    } catch (_) {
      stopQrCamera();
      showToast('Không có quyền camera hoặc thiết bị chặn camera.', 'error');
    }
  };

  document.getElementById('btn-stop-qr-camera')?.addEventListener('click', stopQrCamera);
  document.getElementById('btn-team-stop-qr')?.addEventListener('click', stopQrCamera);

  document.getElementById('btn-scan-qr-camera')?.addEventListener('click', () => {
    void startQrCameraInto({
      boxId: 'qr-scanner-box',
      videoId: 'qr-camera-video',
      errEl: document.getElementById('group-setup-error'),
      onDecoded: (decoded) => submitDecodedQrInvite(decoded)
    });
  });

  document.getElementById('btn-team-scan-qr')?.addEventListener('click', () => {
    void startQrCameraInto({
      boxId: 'team-qr-scanner-box',
      videoId: 'team-qr-camera-video',
      onDecoded: async (decoded) => {
        const code = extractInviteFromInput(decoded);
        if (!code) return false;
        stopQrCamera();
        const user = state.currentUser;
        if (!user?.uid) return true;
        if (user.groupId && user.groupId.toUpperCase() === code) {
          showToast(`Bạn đang ở trong nhóm "${user.groupName || code}" rồi.`, 'info');
          return true;
        }
        if (user.groupId && user.role === 'leader') {
          showToast('Bạn đang là Trưởng nhóm hiện tại. Hãy giải tán nhóm trước khi chuyển sang nhóm khác.', 'error');
          return true;
        }
        try {
          const target = await verifyInviteCode(code);
          if (user.groupId) {
            const ok = await askConfirm(
              'Chuyển sang nhóm mới?',
              `Bạn có muốn rời nhóm "${user.groupName || user.groupId}" để tham gia nhóm "${target.groupName}"?`,
              'Tham gia'
            );
            if (!ok) return true;
            try {
              await notifyGroupViaWorker('left', {});
            } catch (_) {}
            await leaveGroup(user.uid);
          }
          const info = await assignGroupToCurrentUser({ uid: user.uid, mode: 'join', inviteCode: target.groupId });
          void notifyGroupViaWorker('joined', {});
          closeModal('team-modal');
          showToast(`Đã tham gia nhóm ${info.groupName}!`, 'success');
        } catch (err) {
          showToast(err.message || 'Không thể tham gia nhóm từ mã QR này.', 'error');
        }
        return true;
      }
    });
  });

  document.getElementById('btn-banner-create-group').addEventListener('click', () => {
    switchSetupMode('create');
    document.getElementById('group-setup-error').classList.add('hidden');
    openModal('group-setup-modal');
  });

  document.getElementById('btn-banner-join-group').addEventListener('click', () => {
    switchSetupMode('join');
    const codeInput = document.getElementById('setup-invite-code');
    const pending = readPendingInvite();
    if (codeInput && !codeInput.value && pending) codeInput.value = pending;
    document.getElementById('group-setup-error').classList.add('hidden');
    openModal('group-setup-modal');
  });

  document.getElementById('group-setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('group-setup-error');
    const btn = document.getElementById('group-setup-submit');
    errEl.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Đang xử lý...';

    try {
      const info = await assignGroupToCurrentUser({
        uid: state.currentUser.uid,
        mode: setupGroupMode,
        groupName: document.getElementById('setup-group-name').value,
        inviteCode: document.getElementById('setup-invite-code').value
      });
      stopQrCamera();
      savePendingInvite('');
      cleanInviteQueryParam();
      syncLoginInviteBanner();
      closeModal('group-setup-modal');
      if (setupGroupMode === 'join') void notifyGroupViaWorker('joined', {});
      showToast(`Đã vào nhóm ${info.groupName}!`, 'success');
    } catch (err) {
      errEl.textContent =
        err.code === 'permission-denied'
          ? 'Firebase từ chối lưu thông tin nhóm. Cần triển khai firestore.rules mới (có trường groupJoinedAt), sau đó thử lại.'
          : err.message || 'Không thể thiết lập nhóm.';
      openModal('group-setup-modal');
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Xác nhận';
    }
  });

  document.getElementById('create-member-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('create-member-error');
    const btn = document.getElementById('create-member-btn');
    errEl.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Đang tạo...';

    try {
      const memberId = await createTeamMember({
        name: document.getElementById('new-member-name').value,
        email: document.getElementById('new-member-email').value,
        password: document.getElementById('new-member-password').value,
        role: document.getElementById('new-member-role').value,
        color: document.getElementById('new-member-color').value,
        groupId: state.currentUser.groupId,
        groupName: state.currentUser.groupName
      });
      void notifyGroupViaWorker('joined', { memberId });
      document.getElementById('create-member-form').reset();
      switchTeamTab('list');
      showToast('Đã tạo tài khoản thành viên mới', 'success');
    } catch (err) {
      errEl.textContent = err.message || 'Không thể tạo tài khoản.';
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Tạo tài khoản';
    }
  });
}

async function handleUpdateMember(uid, updates) {
  try {
    await updateTeamMember(uid, updates);
    showToast('Đã cập nhật thành viên', 'success');
  } catch (err) {
    showToast(err.message || 'Không thể cập nhật thành viên.', 'error');
  }
}

function subscribeMonthAppointments() {
  subscribeActiveRange();
}

function bootstrap() {
  captureInviteFromUrl();
  syncLoginInviteBanner();
  if (window.launchQueue?.setConsumer) {
    window.launchQueue.setConsumer((launchParams) => {
      if (!launchParams?.targetURL) return;
      const code = extractInviteFromInput(launchParams.targetURL);
      if (!code) return;
      savePendingInvite(code);
      syncLoginInviteBanner();
      if (state.currentUser) void tryAutoJoinPendingInvite(state.currentUser);
    });
  }
  registerAppUpdates();
  initMobileInputs();

  const ok = initFirebase();
  if (!ok) {
    document.getElementById('config-banner').classList.remove('hidden');
    showScreen('login');
    return;
  }

  try {
    bindEvents();
  } catch (err) {
    console.error('Lỗi khởi tạo sự kiện:', err);
    showScreen('login');
  }
  setInterval(() => {
    if (state.currentUser && state.viewMode === 'week') {
      updateCurrentTimeLine();
    }
  }, 60000);

  let authResolved = false;
  const authTimeout = setTimeout(() => {
    if (!authResolved) {
      showScreen('login');
      showToast('Kết nối Firebase chậm. Vui lòng kiểm tra mạng hoặc tải lại trang.', 'error');
    }
  }, 10000);

  subscribeAuth(async (user) => {
    authResolved = true;
    clearTimeout(authTimeout);
    if (!user) {
      clearSubscriptions();
      clearHolidayDecorations();
      initOneSignalForUser(null);
      state.currentUser = null;
      syncLoginInviteBanner();
      showScreen('login');
      return;
    }

    if (user.missingProfile) {
      const errEl = document.getElementById('login-error');
      const msg = 'Tài khoản chưa được đăng ký hồ sơ. Vui lòng chuyển sang tab Đăng ký.';
      if (errEl) {
        errEl.textContent = msg;
        errEl.classList.remove('hidden');
      }
      showToast(msg, 'error');
      await logoutUser();
      return;
    }

    if (user.active === false) {
      showToast('Tài khoản của bạn đã bị tạm khoá.', 'error');
      await logoutUser();
      return;
    }

    if (user.error) {
      const code = user.error.code || '';
      const msg =
        code === 'permission-denied'
          ? 'Lỗi quyền Firestore (permission-denied): Hãy publish firestore.rules lên Firebase Console hoặc chạy firebase deploy.'
          : `Không thể tải thông tin tài khoản (${code || user.error.message || 'lỗi kết nối'}).`;
      showToast(msg, 'error');
      showScreen('login');
      return;
    }

    const prevGroupId = state.currentUser?.groupId || '';
    state.currentUser = user;
    if (readPendingInvite()) {
      const joined = await tryAutoJoinPendingInvite(user);
      if (joined) return;
    }
    showScreen('app');
    initHolidayDecorations();
    if (user.groupId) {
      if (prevGroupId !== user.groupId || !state.unsubUsers) {
        await startRealtimeData();
      } else {
        refreshAllViews();
      }
      initOneSignalForUser(user);
    } else {
      clearSubscriptions();
      initOneSignalForUser(null);
      state.users = [];
      state.appointments = [];
      refreshAllViews();
    }
  });
}

// Chặn chuột phải và phím tắt mở DevTools (F12, Ctrl+Shift+I/J/C/M, Ctrl+U)
document.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('keydown', (e) => {
  const key = (e.key || '').toUpperCase();
  const ctrlOrCmd = e.ctrlKey || e.metaKey;
  if (
    key === 'F12' ||
    (ctrlOrCmd && e.shiftKey && ['I', 'J', 'C', 'M'].includes(key)) ||
    (ctrlOrCmd && key === 'U')
  ) {
    e.preventDefault();
  }
});

bootstrap();
