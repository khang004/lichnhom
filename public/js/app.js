import {
  assignGroupToCurrentUser,
  cancelAppointment,
  createAppointment,
  deleteAppointment,
  createTeamMember,
  findNextActiveAppointmentDate,
  initFirebase,
  getCurrentIdToken,
  loginWithEmail,
  logoutUser,
  registerWithEmail,
  resetPasswordWithEmail,
  getPasswordResetWaitSeconds,
  subscribeAppointmentsRange,
  subscribeAuth,
  subscribeUsers,
  updateAppointment,
  updateOwnProfile,
  updateTeamMember,
  leaveGroup,
  removeMemberFromGroup,
  disbandGroup
} from './firebase-service.js';

const SAVED_LOGIN_KEY = 'makeup_saved_login';
const THEME_PREF_KEY = 'makeup_theme';
const NOTIFIED_UPCOMING_KEY = 'makeup_notified_upcoming';
import { clearHolidayDecorations, initHolidayDecorations, syncHolidayForDates } from './holidays.js';
import { drawScheduleShareCard } from './share-card.js';
import { isPushConfigured, PUSH_CONFIG } from './push-config.js';
import { initMobileInputs } from './mobile-inputs.js';
import { registerAppUpdates } from './app-update.js';
import { addDays, getCurrentYearMonthVN, getGridDateRange, getTodayVN, getWeekDays } from './timezone.js';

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
        } catch (error) { reject(error); }
      });
      const script = document.createElement('script');
      script.src = 'https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js';
      script.defer = true;
      script.onerror = () => reject(new Error('Không tải được dịch vụ thông báo.'));
      document.head.appendChild(script);
    });
  }
  const task = pushQueue.then(() => oneSignalReady).then(action);
  pushQueue = task.catch(error => console.warn('Thông báo đẩy:', error));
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
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && localStorage.getItem('makeup_push_muted') !== '1') {
        await OneSignal.User.PushSubscription.optIn();
      }
    }
  }).catch(error => {
    if (pushIdentity !== identity) return;
    pushIdentity = '';
    showToast('Chưa kết nối được thiết bị với dịch vụ thông báo. ' + (error.message || ''), 'error');
  });
}
async function notifyGroupViaWorker(event, data) {
  if (!isPushConfigured()) return;
  const savedMessage = event === 'joined' ? 'Đã vào nhóm' : event === 'left' ? 'Đã rời nhóm' : event === 'disbanded' ? 'Đã giải tán nhóm' : event === 'cancelled' ? 'Đã hủy lịch' : 'Lịch đã lưu';
  try {
    const token = await getCurrentIdToken();
    const response = await fetch(PUSH_CONFIG.workerUrl.replace(/\/$/, '') + '/notify-' + event, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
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
  closeModal,
  openModal,
  populateAssigneeSelect,
  renderCalendar,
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
  viewMode: 'week',
  viewYear: initialYM.year,
  viewMonth: initialYM.month,
  selectedDate: initialToday,
  statsPeriod: 'day',
  statsDate: initialToday,
  statsMonth: `${initialYM.year}-${String(initialYM.month).padStart(2, '0')}`,
  statsYear: initialYM.year,
  filterUid: 'ALL',
  showCancelled: false,
  onlyBookedDays: false,
  nextHintDate: null,
  knownApptIds: null,
  unsubUsers: null,
  unsubAppointments: null
};

function registerServiceWorker() {
  registerAppUpdates();
}

function showScreen(screen) {
  document.getElementById('splash-view').classList.toggle('hidden', screen !== 'splash');
  document.getElementById('loading-view').classList.toggle('hidden', screen !== 'loading');
  document.getElementById('login-view').classList.toggle('hidden', screen !== 'login');
  document.getElementById('app-view').classList.toggle('hidden', screen !== 'app');
}

function clearSubscriptions() {
  stopWeekHintSubscription();
  activeRangeVersion++;
  if (state.unsubUsers) {
    state.unsubUsers();
    state.unsubUsers = null;
  }
  if (state.unsubAppointments) {
    state.unsubAppointments();
    state.unsubAppointments = null;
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
  if (onlyBookedEl) {
    onlyBookedEl.checked = state.onlyBookedDays;
    onlyBookedEl.disabled = !hasGroup;
    onlyBookedEl.closest('.toggle-cancelled')?.classList.toggle('hidden', !hasGroup);
  }
  if (showCancelledEl) {
    showCancelledEl.checked = state.showCancelled;
    showCancelledEl.disabled = !hasGroup;
    showCancelledEl.closest('.toggle-cancelled')?.classList.toggle('hidden', !hasGroup);
  }
  document.getElementById('btn-share-schedule-img')?.classList.toggle('hidden', !hasGroup);

  const noGroupBanner = document.getElementById('no-group-banner');
  if (noGroupBanner) {
    noGroupBanner.classList.toggle('hidden', Boolean(state.currentUser.groupId));
  }
  const isWeek = state.viewMode === 'week';
  const isMonth = state.viewMode === 'month';
  const isStats = state.viewMode === 'stats';

  document.getElementById('week-timetable-view').classList.toggle('hidden', !isWeek);
  document.getElementById('month-view').classList.toggle('hidden', !isMonth);
  document.getElementById('stats-view').classList.toggle('hidden', !isStats);
  document.getElementById('btn-view-week').classList.toggle('active', isWeek);
  document.getElementById('btn-view-month').classList.toggle('active', isMonth);
  document.getElementById('btn-view-stats').classList.toggle('active', isStats);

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
  } else {
    hideWeekHint();
    stopWeekHintSubscription();
    syncHolidayForDates([getTodayVN()]);
    const { label } = getStatsRangeAndLabel();
    document.getElementById('btn-stats-day').classList.toggle('active', state.statsPeriod === 'day');
    document.getElementById('btn-stats-month').classList.toggle('active', state.statsPeriod === 'month');
    document.getElementById('btn-stats-year').classList.toggle('active', state.statsPeriod === 'year');
    document.getElementById('stats-date-input').classList.toggle('hidden', state.statsPeriod !== 'day');
    document.getElementById('stats-month-input').classList.toggle('hidden', state.statsPeriod !== 'month');
    document.getElementById('stats-year-input').classList.toggle('hidden', state.statsPeriod !== 'year');

    renderStatsView({
      statsLabel: label,
      appointments: state.appointments,
      users: state.users,
      usersMap: state.usersMap,
      currentUser: state.currentUser
    });
  }

  if (state.currentUser.groupId) {
    const query = document.getElementById('team-search-input')?.value || '';
    renderTeamMembersList(state.users, state.currentUser, handleUpdateMember, query, handleRemoveMemberFromList);
  }
}

function openWeekAtDate(dateStr) {
  state.selectedDate = dateStr;
  state.onlyBookedDays = false;
  state.viewMode = 'week';
  const [year, month] = dateStr.split('-').map(Number);
  state.viewYear = year;
  state.viewMonth = month;
  const onlyBookedInput = document.getElementById('toggle-only-booked');
  if (onlyBookedInput) onlyBookedInput.checked = false;
  subscribeActiveRange();
  refreshAllViews();
  scrollWeekToDate(dateStr);
}

function hideWeekHint() {
  state.nextHintDate = null;
  document.getElementById('week-hint-banner').classList.add('hidden');
  document.getElementById('btn-next-period').classList.remove('has-hint');
}

let weekHintSubscription = null;
let weekHintKey = '';
let weekHintAppointments = null;
let weekHintVersion = 0;

function stopWeekHintSubscription() {
  weekHintSubscription?.();
  weekHintSubscription = null;
  weekHintKey = '';
  weekHintAppointments = null;
  weekHintVersion++;
}

async function updateWeekEmptyHint() {
  const version = ++weekHintVersion;
  const banner = document.getElementById('week-hint-banner');
  const nextBtn = document.getElementById('btn-next-period');
  const hintGroup = state.currentUser?.groupId;
  const hintDate = state.selectedDate;
  const weekDays = getWeekDays(state.selectedDate);
  const weekStart = weekDays[0].dateStr;
  const weekEnd = weekDays[6].dateStr;
  if (!hintGroup || state.viewMode !== 'week' || state.onlyBookedDays) {
    stopWeekHintSubscription();
    hideWeekHint();
    return;
  }
  const key = state.currentUser.uid + ':' + hintGroup + ':' + weekEnd;
  if (weekHintKey !== key) {
    weekHintSubscription?.();
    weekHintKey = key;
    weekHintAppointments = null;
    hideWeekHint();
    weekHintSubscription = subscribeAppointmentsRange(hintGroup, addDays(weekEnd, 1), addDays(weekEnd, 7), (list) => {
      if (weekHintKey !== key) return;
      weekHintAppointments = list;
      updateWeekEmptyHint();
    }, (error) => {
      if (weekHintKey !== key) return;
      hideWeekHint();
      console.warn('Không tải được lịch tuần kế tiếp:', error);
    });
    return;
  }
  if (weekHintAppointments === null) return;
  const matchesFilter = a => a.status === 'active' && (state.filterUid === 'ALL' || a.assigneeId === state.filterUid);
  const nextWeek = weekHintAppointments.filter(matchesFilter).sort((a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin);
  if (nextWeek.length) {
    state.nextHintDate = nextWeek[0].date;
    banner.textContent = `Tuần tiếp theo có ${nextWeek.length} lịch · Bấm để xem →`;
    banner.classList.remove('hidden');
    nextBtn.classList.add('has-hint');
    return;
  }

  const hasThisWeek = state.appointments.some(
    (a) => matchesFilter(a) && a.date >= weekStart && a.date <= weekEnd
  );
  if (hasThisWeek) {
    hideWeekHint();
    return;
  }

  let nextDate =
    state.appointments.filter(a => matchesFilter(a) && a.date > weekEnd).sort((a, b) => a.date.localeCompare(b.date))[0]?.date || null;

  if (!nextDate && state.currentUser?.groupId) {
    try {
      nextDate = await findNextActiveAppointmentDate(state.currentUser.groupId, weekEnd, state.filterUid);
    } catch (_) {
      nextDate = null;
    }
  }

  if (version !== weekHintVersion || state.currentUser?.groupId !== hintGroup || state.selectedDate !== hintDate || state.viewMode !== 'week' || state.onlyBookedDays) return;
  if (!nextDate) {
    hideWeekHint();
    return;
  }

  state.nextHintDate = nextDate;
  const [y, m, d] = nextDate.split('-');
  banner.textContent = `Tuần này đang trống · Có lịch sắp tới vào ${d}/${m}/${y} — Bấm để xem →`;
  banner.classList.remove('hidden');
  nextBtn.classList.add('has-hint');
}

async function sendAppNotification(title, body, tag) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted' || localStorage.getItem('makeup_push_muted') === '1') return;
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready;
      if (reg && reg.showNotification) {
        await reg.showNotification(title, {
          body,
          icon: 'icons/icon-192.png',
          badge: 'icons/icon-192.png',
          tag
        });
        return;
      }
    }
    new Notification(title, { body, icon: 'icons/icon-192.png', tag });
  } catch (_) {}
}

function checkUpcomingNotifications(appointments) {

  if (isPushConfigured() && PUSH_CONFIG.scheduledRemindersEnabled) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted' || localStorage.getItem('makeup_push_muted') === '1') return;
  const today = getTodayVN();
  const limitDate = addDays(today, 2);
  let notified = {};
  try {
    notified = JSON.parse(localStorage.getItem(NOTIFIED_UPCOMING_KEY) || '{}');
  } catch (_) {
    notified = {};
  }

  let changed = false;
  for (const a of appointments) {
    if (a.status !== 'active') continue;
    if (a.date < today || a.date > limitDate) continue;
    const key = `${a.id}_${a.date}`;
    if (notified[key]) continue;

    const ownerName = state.usersMap.get(a.assigneeId)?.name || 'Nhóm';
    const dayText = a.date === today ? 'Hôm nay' : a.date === addDays(today, 1) ? 'Ngày mai' : `Ngày ${a.date.split('-').reverse().join('/')}`;
    sendAppNotification(
      `Lịch sắp tới (${dayText})`,
      `${a.startTime}–${a.endTime} · Khách: ${a.customerName} (${ownerName})`,
      `upcoming_${key}`
    );
    notified[key] = true;
    changed = true;
  }

  if (changed) {
    try {
      localStorage.setItem(NOTIFIED_UPCOMING_KEY, JSON.stringify(notified));
    } catch (_) {}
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
      : state.onlyBookedDays
        ? { startDate: '2020-01-01', endDate: '2099-12-31' }
        : getGridDateRange(state.viewYear, state.viewMonth);

  if (!state.currentUser?.groupId) return;
  const subscribedGroup = state.currentUser.groupId;
  const subscribedUid = state.currentUser.uid;
  state.unsubAppointments = subscribeAppointmentsRange(
    state.currentUser.groupId,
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
          if (!state.knownApptIds.has(a.id)) {
            state.knownApptIds.add(a.id);
            if (a.status === 'active') {
              const ownerName = state.usersMap.get(a.assigneeId)?.name || 'Thành viên';
              if (!isPushConfigured()) sendAppNotification(
                'Có lịch đặt mới',
                `${a.date.split('-').reverse().join('/')} (${a.startTime}–${a.endTime}) · ${a.customerName} · ${ownerName}`,
                `new_${a.id}`
              );
            }
          }
        }
      }
      state.appointments = list;
      checkUpcomingNotifications(list);
      refreshAllViews();
      onReady();
    },
    (err) => {
      if (state.currentUser?.groupId !== subscribedGroup || state.currentUser?.uid !== subscribedUid) return;
      if (rangeVersion !== activeRangeVersion) return;
      showToast(`Lỗi đồng bộ lịch: ${err.message}`, 'error');
      onReady();
    }
  );
}

function subscribeMonthAppointments() {
  subscribeActiveRange();
}

function startRealtimeData() {
  clearSubscriptions();
  if (!state.currentUser?.groupId) return;
  let usersReady;
  let appointmentsReady;
  const ready = Promise.all([
    new Promise((resolve) => { usersReady = resolve; }),
    new Promise((resolve) => { appointmentsReady = resolve; }),
  ]);
  const subscribedGroup = state.currentUser.groupId;
  const subscribedUid = state.currentUser.uid;
  state.unsubUsers = subscribeUsers(
    state.currentUser.groupId,
    (users) => {
      if (state.currentUser?.groupId !== subscribedGroup || state.currentUser?.uid !== subscribedUid) return;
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
      if (state.currentUser?.groupId !== subscribedGroup || state.currentUser?.uid !== subscribedUid) return;
      showToast(`Lỗi tải danh sách nhóm: ${err.message}`, 'error');
      usersReady();
    }
  );
  subscribeActiveRange(appointmentsReady);
  return ready;
}

function openNewAppointmentModal(presetDate = null, presetHour = null) {
  if (!state.currentUser?.groupId) {
    showToast('Vui lòng tạo nhóm hoặc nhập mã mời trước khi đặt lịch.', 'error');
    openModal('group-setup-modal');
    return;
  }
  document.getElementById('appt-modal-title').textContent = 'Đặt lịch mới';
  document.getElementById('appointment-form').reset();
  document.getElementById('appt-id').value = '';
  document.getElementById('appt-customer-name').value = '';
  document.getElementById('appt-customer-phone').value = '';
  document.getElementById('appt-service').value = '';
  document.getElementById('appt-location').value = '';
  document.getElementById('appt-price').value = '';
  document.getElementById('appt-date').value = typeof presetDate === 'string' ? presetDate : state.selectedDate;
  const startH = typeof presetHour === 'number' ? presetHour : 8;
  const endH = Math.min(23, startH + 2);
  document.getElementById('appt-start-time').value = `${String(startH).padStart(2, '0')}:00`;
  document.getElementById('appt-end-time').value = `${String(endH).padStart(2, '0')}:00`;
  document.getElementById('appt-form-error').classList.add('hidden');

  const defaultAssignee =
    state.filterUid !== 'ALL' && state.currentUser.role === 'leader'
      ? state.filterUid
      : state.currentUser.uid;
  populateAssigneeSelect(state.users, state.currentUser, defaultAssignee);
  openModal('appointment-modal');
}

function openEditAppointmentModal(appt) {
  if (!state.currentUser || appt.groupId !== state.currentUser.groupId
    || (state.currentUser.role !== 'leader' && appt.assigneeId !== state.currentUser.uid)) {
    showToast('Bạn chỉ được sửa lịch của chính mình.', 'error');
    return;
  }
  document.getElementById('appt-modal-title').textContent = 'Chỉnh sửa lịch hẹn';
  document.getElementById('appt-id').value = appt.id;
  document.getElementById('appt-customer-name').value = appt.customerName || '';
  document.getElementById('appt-customer-phone').value = appt.customerPhone || '';
  document.getElementById('appt-service').value = appt.service || '';
  document.getElementById('appt-location').value = appt.location || '';
  document.getElementById('appt-price').value =
    appt.price != null
      ? new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(Number(appt.price) || 0)
      : '0';
  document.getElementById('appt-date').value = appt.date;
  document.getElementById('appt-start-time').value = appt.startTime;
  document.getElementById('appt-end-time').value = appt.endTime;
  document.getElementById('appt-form-error').classList.add('hidden');

  populateAssigneeSelect(state.users, state.currentUser, appt.assigneeId);
  openModal('appointment-modal');
}

function openCancelAppointmentModal(appt) {
  if (!state.currentUser || appt.groupId !== state.currentUser.groupId
    || (state.currentUser.role !== 'leader' && appt.assigneeId !== state.currentUser.uid)) {
    showToast('Bạn chỉ được hủy lịch của chính mình.', 'error');
    return;
  }
  const owner = state.usersMap.get(appt.assigneeId);
  document.getElementById('cancel-appt-id').value = appt.id;
  document.getElementById('cancel-reason').value = '';
  document.getElementById('cancel-form-error').classList.add('hidden');
  document.getElementById('cancel-appt-summary').textContent =
    `${appt.date} (${appt.startTime}–${appt.endTime}) · Khách: ${appt.customerName} · Phụ trách: ${owner?.name || ''}`;
  openModal('cancel-modal');
}

async function handleUpdateMember(uid, updates) {
  try {
    await updateTeamMember(uid, updates);
    showToast('Đã cập nhật thông tin thành viên', 'success');
  } catch (err) {
    showToast(err.message || 'Không thể cập nhật thành viên', 'error');
  }
}

let handleRemoveMemberFromList = null;
function bindEvents() {

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
  });
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (backdrop.dataset.locked === '1') return;
      if (e.target === backdrop) closeModal(backdrop.id);
    });
  });

  const PUSH_MUTED_KEY = 'makeup_push_muted';
  const notifyBtn = document.getElementById('btn-enable-notify');
  const syncNotifyBtn = () => {
    if (typeof Notification === 'undefined') {
      notifyBtn.classList.add('hidden');
      return;
    }
    notifyBtn.classList.remove('hidden');
    const muted = localStorage.getItem(PUSH_MUTED_KEY) === '1';
    const granted = Notification.permission === 'granted' && !muted;
    const icon = notifyBtn.querySelector('.material-symbols-outlined');
    const label = notifyBtn.querySelector('span:not(.material-symbols-outlined)');
    if (icon) icon.textContent = granted ? 'notifications_active' : (muted ? 'notifications_off' : 'notifications');
    if (label) label.textContent = granted ? 'Đã bật TB' : (muted ? 'Đã tắt TB' : 'Thông báo');
  };
  syncNotifyBtn();

  notifyBtn.addEventListener('click', async () => {
    if (typeof Notification === 'undefined') return;
    notifyBtn.disabled = true;
    try {
      const muted = localStorage.getItem(PUSH_MUTED_KEY) === '1';
      if (Notification.permission === 'granted' && !muted) {
        localStorage.setItem(PUSH_MUTED_KEY, '1');
        await withOneSignal(OneSignal => OneSignal.User.PushSubscription.optOut());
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
        await withOneSignal(async OneSignal => {
          if (!state.currentUser?.groupId) throw new Error('Vui lòng tham gia nhóm trước khi bật thông báo.');
          await OneSignal.login(state.currentUser.uid);
          await OneSignal.User.PushSubscription.optIn();
          if (!OneSignal.User.PushSubscription.optedIn) throw new Error('Thiết bị chưa đăng ký nhận thông báo thành công.');
        });
        syncNotifyBtn();
        showToast('Đã bật thông báo lịch mới & lịch sắp tới!', 'success');
        checkUpcomingNotifications(state.appointments);
      } else {
        syncNotifyBtn();
        showToast('Bạn đã từ chối quyền thông báo.', 'error');
      }
    } catch (error) {
      localStorage.setItem(PUSH_MUTED_KEY, '1');
      syncNotifyBtn();
      showToast('Chưa bật được thông báo. ' + (error.message || 'Vui lòng thử lại.'), 'error');
    } finally {
      notifyBtn.disabled = false;
    }
  });

  let deferredInstallPrompt = null;
  const installBtn = document.getElementById('btn-install-app');
  const installPromptBtn = document.getElementById('btn-install-prompt');
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const isMobileOrSafari = /android|iphone|ipad|ipod/i.test(navigator.userAgent);

  if (!isStandalone && isMobileOrSafari) {
    installBtn.classList.remove('hidden');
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
      const appScreen = document.getElementById('app-screen');
      const loginScreen = document.getElementById('login-screen');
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
    showToast('Đã cài đặt Lịch Nhóm lên màn hình chính!', 'success');
  });

  const triggerNativeInstall = async () => {
    if (!deferredInstallPrompt) return false;
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    if (outcome === 'accepted') {
      deferredInstallPrompt = null;
      installPromptBtn.classList.add('hidden');
      closeModal('install-modal');
    }
    return true;
  };

  installBtn.addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      await triggerNativeInstall();
    } else {
      openModal('install-modal');
    }
  });

  installPromptBtn.addEventListener('click', triggerNativeInstall);

  const themeBtn = document.getElementById('btn-toggle-theme');
  const applyTheme = (theme) => {
    document.documentElement.setAttribute('data-theme', theme);
    const icon = themeBtn.querySelector('.material-symbols-outlined');
    const label = themeBtn.querySelector('span:not(.material-symbols-outlined)');
    if (icon) icon.textContent = theme === 'dark' ? 'light_mode' : 'dark_mode';
    if (label) label.textContent = theme === 'dark' ? 'Sáng' : 'Tối';
    themeBtn.setAttribute('aria-label', theme === 'dark' ? 'Chuyển sang chế độ sáng' : 'Chuyển sang chế độ tối');
  };

  let initialTheme = 'light';
  try {
    const savedTheme = localStorage.getItem(THEME_PREF_KEY);
    if (savedTheme === 'dark' || savedTheme === 'light') {
      initialTheme = savedTheme;
    }
  } catch (_) {}
  applyTheme(initialTheme);

  themeBtn.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    const next = cur === 'dark' ? 'light' : 'dark';
    try {
      localStorage.setItem(THEME_PREF_KEY, next);
    } catch (_) {}
    applyTheme(next);
  });

  document.querySelectorAll('[data-toggle-pw]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.getAttribute('data-toggle-pw'));
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      const icon = btn.querySelector('.material-symbols-outlined');
      if (icon) {
        icon.textContent = show ? 'visibility_off' : 'visibility';
      } else {
        btn.textContent = show ? 'Ẩn' : 'Hiện';
      }
    });
  });

  try {
    const raw = localStorage.getItem(SAVED_LOGIN_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      if (saved.email) document.getElementById('login-email').value = saved.email;

      localStorage.setItem(SAVED_LOGIN_KEY, JSON.stringify({ email: saved.email || '' }));
      document.getElementById('login-remember').checked = true;
    }
  } catch (_) {
    try { localStorage.removeItem(SAVED_LOGIN_KEY); } catch (_) {}

  }

  const switchAuthTab = (tab) => {
    const isLogin = tab === 'login';
    document.getElementById('btn-auth-tab-login').classList.toggle('active', isLogin);
    document.getElementById('btn-auth-tab-register').classList.toggle('active', tab === 'register');
    document.getElementById('login-form').classList.toggle('hidden', !isLogin);
    document.getElementById('register-form').classList.toggle('hidden', tab !== 'register');
    document.getElementById('reset-password-form').classList.toggle('hidden', tab !== 'reset');
    document.getElementById('login-error').classList.add('hidden');
    document.getElementById('register-error').classList.add('hidden');
  };

  document.getElementById('btn-auth-tab-login').addEventListener('click', () => switchAuthTab('login'));
  document.getElementById('btn-auth-tab-register').addEventListener('click', () => switchAuthTab('register'));

  let resetSending = false;
  let resetCountdownTimer;
  const updateResetButton = () => {
    clearTimeout(resetCountdownTimer);
    const wait = getPasswordResetWaitSeconds();
    for (const id of ['reset-password-submit', 'profile-forgot-password']) {
      const btn = document.getElementById(id);
      btn.disabled = resetSending || wait > 0;
      btn.textContent = resetSending ? 'Đang gửi...'
        : wait > 0 ? `Gửi lại sau ${wait} giây`
        : id === 'profile-forgot-password' ? 'Quên mật khẩu?' : 'Gửi email đặt lại mật khẩu';
    }
    if (wait > 0) resetCountdownTimer = setTimeout(updateResetButton, 1000);
  };
  updateResetButton();
  window.addEventListener('storage', (event) => {
    if (event.key === 'makeup_password_reset_next_allowed' || event.key === null) updateResetButton();
  });

  document.getElementById('btn-forgot-password').addEventListener('click', () => {
    document.getElementById('reset-email').value = document.getElementById('login-email').value.trim();
    document.getElementById('reset-password-error').classList.add('hidden');
    document.getElementById('reset-password-success').classList.add('hidden');
    switchAuthTab('reset');
    updateResetButton();
    document.getElementById('reset-email').focus();
  });
  document.getElementById('btn-back-to-login').addEventListener('click', () => switchAuthTab('login'));

  const sendResetEmail = async (email, error, success) => {
    if (resetSending || getPasswordResetWaitSeconds() > 0) {
      updateResetButton();
      return;
    }
    error.classList.add('hidden');
    success.classList.add('hidden');
    resetSending = true;
    updateResetButton();
    try {
      try {
        await resetPasswordWithEmail(email);
      } catch (err) {
        if (err.code !== 'auth/user-not-found') throw err;
      }
      success.textContent = 'Nếu email đã đăng ký, bạn sẽ nhận được liên kết đặt lại mật khẩu. Hãy kiểm tra hộp thư đến và thư rác.';
      success.classList.remove('hidden');
    } catch (err) {
      const messages = {
        'auth/reset-cooldown': 'Vui lòng chờ hết thời gian đếm ngược trước khi gửi lại.',
        'auth/invalid-email': 'Địa chỉ email không hợp lệ.',
        'auth/too-many-requests': 'Bạn đã gửi quá nhiều yêu cầu. Vui lòng thử lại sau.',
        'auth/network-request-failed': 'Không thể kết nối. Vui lòng kiểm tra mạng và thử lại.',
      };
      error.textContent = messages[err.code] || 'Không thể gửi email đặt lại mật khẩu. Vui lòng thử lại sau.';
      error.classList.remove('hidden');
    } finally {
      resetSending = false;
      updateResetButton();
    }
  };

  document.getElementById('reset-password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await sendResetEmail(document.getElementById('reset-email').value,
      document.getElementById('reset-password-error'), document.getElementById('reset-password-success'));
  });
  document.getElementById('profile-forgot-password').addEventListener('click', async () => {
    if (!state.currentUser?.email) return;
    await sendResetEmail(state.currentUser.email,
      document.getElementById('profile-reset-error'), document.getElementById('profile-reset-success'));
  });

  document.getElementById('register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('register-error');
    const submitBtn = document.getElementById('register-submit');
    errEl.classList.add('hidden');

    const name = document.getElementById('reg-name').value;
    const color = document.getElementById('reg-color').value;
    const email = document.getElementById('reg-email').value;
    const password = document.getElementById('reg-password').value;
    const confirm = document.getElementById('reg-password-confirm').value;

    if (password !== confirm) {
      errEl.textContent = 'Mật khẩu nhập lại không khớp.';
      errEl.classList.remove('hidden');
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Đang tạo tài khoản...';

    try {
      await registerWithEmail({
        name,
        email,
        password,
        color
      });
      document.getElementById('register-form').reset();
      showToast('Đăng ký thành công!', 'success');
    } catch (err) {
      if (err.code === 'auth/email-already-in-use') {
        errEl.textContent = 'Email này đã được đăng ký tài khoản rồi.';
      } else if (err.code === 'auth/invalid-email') {
        errEl.textContent = 'Địa chỉ email không hợp lệ.';
      } else if (err.code === 'auth/weak-password') {
        errEl.textContent = 'Mật khẩu quá yếu (tối thiểu 6 ký tự).';
      } else {
        errEl.textContent = err.message || 'Không thể đăng ký tài khoản.';
      }
      errEl.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Tạo tài khoản';
    }
  });

  document.getElementById('login-form').addEventListener('submit', async (e) => {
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
          localStorage.setItem(SAVED_LOGIN_KEY, JSON.stringify({ email }));
        } else {
          localStorage.removeItem(SAVED_LOGIN_KEY);
        }
      } catch (_) {

      }
    } catch (err) {
      errEl.textContent = 'Email hoặc mật khẩu chưa đúng, hoặc tài khoản chưa được cấp.';
      errEl.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Đăng nhập';
    }
  });

  document.getElementById('btn-logout').addEventListener('click', async () => {
    clearSubscriptions();
    await logoutUser();
  });

  const weekWrapper = document.getElementById('week-timetable-view');
  let touchStartX = 0;
  let touchStartY = 0;
  let touchStartScrollLeft = 0;

  weekWrapper.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      touchStartScrollLeft = weekWrapper.scrollLeft;
    },
    { passive: true }
  );

  weekWrapper.addEventListener(
    'touchend',
    (e) => {
      if (state.viewMode !== 'week' || e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.4) return;

      const atLeftEdge = touchStartScrollLeft <= 4;
      const atRightEdge =
        touchStartScrollLeft + weekWrapper.clientWidth >= weekWrapper.scrollWidth - 4;

      if (dx < 0 && atRightEdge) {
        document.getElementById('btn-next-period').click();
      } else if (dx > 0 && atLeftEdge) {
        document.getElementById('btn-prev-period').click();
      }
    },
    { passive: true }
  );

  function runConnectedTransition(direction, updateFn) {
    const targetId =
      state.viewMode === 'week'
        ? 'week-timetable-view'
        : state.viewMode === 'month'
          ? 'calendar-grid'
          : 'stats-view';
    const el = document.getElementById(targetId);
    const parent = el?.parentElement;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (!el || !parent || reduced) {
      updateFn();
      return;
    }

    parent.querySelectorAll('.anim-ghost').forEach((g) => g.remove());

    const prevScrollLeft = el.scrollLeft;
    const prevScrollTop = el.scrollTop;
    const ghost = el.cloneNode(true);
    ghost.removeAttribute('id');
    ghost.classList.remove('anim-slide-next', 'anim-slide-prev');
    ghost.classList.add('anim-ghost', direction === 'prev' ? 'anim-ghost-out-right' : 'anim-ghost-out-left');
    ghost.style.top = `${el.offsetTop}px`;
    ghost.style.left = '0';
    ghost.style.width = `${el.clientWidth}px`;
    ghost.style.height = `${el.clientHeight}px`;
    ghost.style.overflow = 'hidden';

    updateFn();

    parent.appendChild(ghost);
    ghost.scrollLeft = prevScrollLeft;
    ghost.scrollTop = prevScrollTop;

    const inCls = direction === 'prev' ? 'anim-slide-prev' : 'anim-slide-next';
    el.classList.remove('anim-slide-next', 'anim-slide-prev');
    void el.offsetWidth;
    el.classList.add(inCls);

    setTimeout(() => {
      ghost.remove();
      el.classList.remove('anim-slide-next', 'anim-slide-prev');
    }, 320);
  }

  function shiftStatsPeriod(delta) {
    if (state.statsPeriod === 'day') {
      state.statsDate = addDays(state.statsDate, delta);
      document.getElementById('stats-date-input').value = state.statsDate;
    } else if (state.statsPeriod === 'month') {
      let [y, m] = state.statsMonth.split('-').map(Number);
      m += delta;
      if (m < 1) {
        m = 12;
        y -= 1;
      } else if (m > 12) {
        m = 1;
        y += 1;
      }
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
      } else {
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
      } else {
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

  document.getElementById('btn-today').addEventListener('click', () => {
    const ym = getCurrentYearMonthVN();
    const today = getTodayVN();
    const dir = today >= state.selectedDate ? 'next' : 'prev';
    runConnectedTransition(dir, () => {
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
      scrollWeekToDate(state.selectedDate);
    });
  });

  document.getElementById('btn-view-week').addEventListener('click', () => {
    const wasStats = state.viewMode === 'stats';
    state.viewMode = 'week';
    if (wasStats) subscribeActiveRange();
    refreshAllViews();
  });

  document.getElementById('btn-view-month').addEventListener('click', () => {
    const wasStats = state.viewMode === 'stats';
    state.viewMode = 'month';
    if (wasStats) subscribeActiveRange();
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
      if (firstBooked) shareDayDate = firstBooked;
      else shareDayDate = baseDate;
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
      a.download = `lich-${shareCardMode}-${state.selectedDate}.png`;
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
      const file = new File([blob], `lich-${shareCardMode}-${state.selectedDate}.png`, { type: 'image/png' });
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
    const nextDate = state.nextHintDate;
    if (!nextDate) return;
    runConnectedTransition('next', () => {
      openWeekAtDate(nextDate);
    });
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
    const intPart = (parts[0] || '').replace(/^0+(?=\d)/, '');
    const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    input.value =
      parts.length > 1
        ? `${formattedInt || '0'}.${parts.slice(1).join('').slice(0, 2)}`
        : formattedInt;
  });

  document.getElementById('btn-add-appt').addEventListener('click', () => openNewAppointmentModal());
  document.getElementById('fab-add-appt').addEventListener('click', () => openNewAppointmentModal());

  setInterval(() => {
    if (state.currentUser && state.viewMode === 'week') {
      updateCurrentTimeLine();
    }
  }, 30000);

  document.getElementById('appointment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('appt-form-error');
    const submitBtn = document.getElementById('appt-submit-btn');
    errEl.classList.add('hidden');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Đang lưu...';

    const apptId = document.getElementById('appt-id').value;
    const payload = {
      assigneeId: document.getElementById('appt-assignee').value,
      customerName: document.getElementById('appt-customer-name').value,
      customerPhone: document.getElementById('appt-customer-phone').value,
      service: document.getElementById('appt-service').value,
      location: document.getElementById('appt-location').value,
      date: document.getElementById('appt-date').value,
      price: document.getElementById('appt-price').value,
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
      document.getElementById('appointment-form').reset();
      state.selectedDate = payload.date;
      const [y, m] = payload.date.split('-').map(Number);
      if (y !== state.viewYear || m !== state.viewMonth) {
        state.viewYear = y;
        state.viewMonth = m;
        subscribeMonthAppointments();
      }
      closeModal('appointment-modal');
      refreshAllViews();
    } catch (err) {
      errEl.textContent = err.message || 'Không thể lưu lịch hẹn.';
      errEl.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Lưu lịch';
    }
  });

  document.getElementById('cancel-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('cancel-form-error');
    const submitBtn = document.getElementById('cancel-submit-btn');
    errEl.classList.add('hidden');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Đang huỷ...';

    const apptId = document.getElementById('cancel-appt-id').value;
    const reason = document.getElementById('cancel-reason').value;

    try {
      await cancelAppointment(apptId, reason, state.currentUser);
      void notifyGroupViaWorker('cancelled', { appointmentId: apptId });
      closeModal('cancel-modal');
      showToast('Đã huỷ lịch hẹn (dữ liệu vẫn được lưu)', 'success');
    } catch (err) {
      errEl.textContent = err.message || 'Không thể huỷ lịch.';
      errEl.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Xác nhận huỷ';
    }
  });

  let pendingAvatarUrl = '';

  function resizeImageToDataUrl(file, size = 128, quality = 0.78) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Không thể đọc tệp ảnh.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Tệp không phải là ảnh hợp lệ.'));
        img.onload = () => {
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          const minSide = Math.min(img.width, img.height);
          const sx = (img.width - minSide) / 2;
          const sy = (img.height - minSide) / 2;
          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
          resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  }

  function updateProfilePreview() {
    const name = document.getElementById('profile-name').value.trim() || 'Thành viên';
    const color = document.getElementById('profile-color').value || '#be185d';
    const avatar = document.getElementById('profile-avatar');
    avatar.innerHTML = '';
    avatar.style.backgroundColor = color;
    if (pendingAvatarUrl) {
      const img = document.createElement('img');
      img.src = pendingAvatarUrl;
      img.alt = name;
      avatar.appendChild(img);
    } else {
      avatar.textContent = name.charAt(0).toUpperCase();
    }
    document.getElementById('btn-remove-avatar').classList.toggle('hidden', !pendingAvatarUrl);
    document.getElementById('profile-modal-title').textContent = name;
    document.querySelectorAll('#profile-color-swatches .color-swatch').forEach((sw) => {
      sw.classList.toggle('active', sw.getAttribute('data-color')?.toLowerCase() === color.toLowerCase());
    });
  }

  document.getElementById('profile-avatar-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      pendingAvatarUrl = await resizeImageToDataUrl(file, 128, 0.78);
      updateProfilePreview();
    } catch (err) {
      showToast(err.message || 'Không thể tải ảnh đại diện', 'error');
    } finally {
      e.target.value = '';
    }
  });

  document.getElementById('btn-remove-avatar').addEventListener('click', () => {
    pendingAvatarUrl = '';
    updateProfilePreview();
  });

  document.getElementById('profile-name').addEventListener('input', updateProfilePreview);
  document.getElementById('profile-color').addEventListener('input', updateProfilePreview);
  document.querySelectorAll('#profile-color-swatches .color-swatch').forEach((sw) => {
    sw.addEventListener('click', () => {
      document.getElementById('profile-color').value = sw.getAttribute('data-color');
      updateProfilePreview();
    });
  });

  document.getElementById('btn-edit-profile').addEventListener('click', () => {
    if (!state.currentUser) return;
    pendingAvatarUrl = state.currentUser.avatarUrl || '';
    document.getElementById('profile-email').value = state.currentUser.email || '';
    document.getElementById('profile-preview-email').textContent = state.currentUser.email || '';
    document.getElementById('profile-role-badge').textContent =
      state.currentUser.role === 'leader' ? 'Trưởng nhóm' : 'Thành viên';
    document.getElementById('profile-name').value = state.currentUser.name || '';
    document.getElementById('profile-color').value = state.currentUser.color || '#be185d';
    document.getElementById('profile-new-password').value = '';
    document.getElementById('profile-form-error').classList.add('hidden');
    document.getElementById('profile-reset-error').classList.add('hidden');
    document.getElementById('profile-reset-success').classList.add('hidden');
    updateResetButton();
    updateProfilePreview();
    openModal('profile-modal');
  });

  document.getElementById('profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('profile-form-error');
    const btn = document.getElementById('profile-submit-btn');
    errEl.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Đang lưu...';

    try {
      const newPassword = document.getElementById('profile-new-password').value;
      await updateOwnProfile(state.currentUser.uid, {
        name: document.getElementById('profile-name').value,
        color: document.getElementById('profile-color').value,
        avatarUrl: pendingAvatarUrl,
        newPassword
      });

      closeModal('profile-modal');
      showToast('Đã cập nhật hồ sơ cá nhân', 'success');
    } catch (err) {
      if (err.code === 'auth/requires-recent-login') {
        errEl.textContent = 'Để đổi mật khẩu, bạn vui lòng đăng xuất rồi đăng nhập lại trước khi đổi.';
      } else {
        errEl.textContent = err.message || 'Không thể cập nhật hồ sơ.';
      }
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Lưu thay đổi';
    }
  });

  function switchTeamTab(tab) {
    const isList = tab === 'list';
    document.getElementById('btn-team-tab-list').classList.toggle('active', isList);
    document.getElementById('btn-team-tab-create').classList.toggle('active', !isList);
    document.getElementById('team-list-section').classList.toggle('hidden', !isList);
    document.getElementById('team-create-section').classList.toggle('hidden', isList);
  }

  document.getElementById('btn-team-tab-list').addEventListener('click', () => switchTeamTab('list'));
  document.getElementById('btn-team-tab-create').addEventListener('click', () => switchTeamTab('create'));
  document.getElementById('team-search-input').addEventListener('input', (e) => {
    renderTeamMembersList(state.users, state.currentUser, handleUpdateMember, e.target.value, handleRemoveMemberFromList);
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

  let deletingAppointment = false;
  document.addEventListener('delete-appointment', async (event) => {
    const appt = event.detail;
    const user = state.currentUser;
    if (deletingAppointment || user?.role !== 'leader' || appt?.groupId !== user.groupId) return;
    deletingAppointment = true;
    closeModal('detail-modal');
    try {
      const ok = await askConfirm('Xóa lịch hẹn', `Xóa vĩnh viễn lịch của ${appt.customerName} ngày ${appt.date} (${appt.startTime}–${appt.endTime})? Thao tác này không thể khôi phục.`, 'Xóa lịch');
      if (!ok || state.currentUser?.uid !== user.uid || state.currentUser?.groupId !== user.groupId) return;
      await deleteAppointment(appt.id, state.currentUser);
      showToast('Đã xóa lịch và giải phóng khung giờ.', 'success');
    } catch (error) {
      showToast(error.message || 'Không thể xóa lịch.', 'error');
    } finally {
      deletingAppointment = false;
    }
  });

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

  handleRemoveMemberFromList = handleRemoveMember;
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
    const ok = await askConfirm('Giải tán nhóm', `Bạn có chắc muốn giải tán nhóm "${user.groupName || user.groupId}"? Tất cả thành viên sẽ bị đưa ra khỏi nhóm.`, 'Giải tán');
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
    try {
      await navigator.clipboard.writeText(code);
      showToast(`Đã copy mã mời: ${code}`, 'success');
    } catch (_) {
      showToast(`Mã mời của nhóm là: ${code}`, 'success');
    }
  });

  let setupGroupMode = 'create';
  const switchSetupMode = (mode) => {
    setupGroupMode = mode;
    const isCreate = mode === 'create';
    document.getElementById('btn-setup-mode-create').classList.toggle('active', isCreate);
    document.getElementById('btn-setup-mode-join').classList.toggle('active', !isCreate);
    document.getElementById('setup-create-box').classList.toggle('hidden', !isCreate);
    document.getElementById('setup-join-box').classList.toggle('hidden', isCreate);
  };
  document.getElementById('btn-setup-mode-create').addEventListener('click', () => switchSetupMode('create'));
  document.getElementById('btn-setup-mode-join').addEventListener('click', () => switchSetupMode('join'));

  document.getElementById('btn-banner-create-group').addEventListener('click', () => {
    switchSetupMode('create');
    document.getElementById('group-setup-error').classList.add('hidden');
    openModal('group-setup-modal');
  });

  document.getElementById('btn-banner-join-group').addEventListener('click', () => {
    switchSetupMode('join');
    document.getElementById('group-setup-error').classList.add('hidden');
    openModal('group-setup-modal');
  });

  document.getElementById('group-setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.currentUser) return;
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
      closeModal('group-setup-modal');
      if (setupGroupMode === 'join') void notifyGroupViaWorker('joined', {});
      showToast(`Đã vào nhóm ${info.groupName}!`, 'success');
    } catch (err) {
      errEl.textContent = err.code === 'permission-denied'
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

function bootstrap() {
  initMobileInputs();
  registerServiceWorker();
  bindEvents();
  showScreen('splash');
  const splashDurationMs = 3000;
  const splashReady = new Promise((resolve) => setTimeout(resolve, splashDurationMs));
  const showLoginAfterSplash = () => splashReady.then(() => showScreen('login'));
  let authVersion = 0;
  let groupReady = Promise.resolve();
  let authResolved = false;
  const splashTimer = setTimeout(() => {
    if (!authResolved) showScreen('login');
  }, splashDurationMs);

  const ok = initFirebase();
  if (!ok) {
    document.getElementById('config-banner').classList.remove('hidden');
    clearTimeout(splashTimer);
    showLoginAfterSplash();
    return;
  }

  const authTimeout = setTimeout(() => {
    if (!authResolved) {
      showScreen('login');
      showToast('Kết nối chậm, vui lòng kiểm tra mạng và thử lại.', 'error');
    }
  }, 8000);

  subscribeAuth(async (user) => {
    const version = ++authVersion;
    authResolved = true;
    clearTimeout(splashTimer);
    clearTimeout(authTimeout);
    await splashReady;
    if (version !== authVersion) return;
    if (!user) {
      clearSubscriptions();
      clearHolidayDecorations();
      initOneSignalForUser(null);
      state.users = [];
      state.usersMap = new Map();
      state.appointments = [];
      state.knownApptIds = null;
      document.querySelectorAll('.modal-backdrop:not([data-locked])').forEach(m => closeModal(m.id));
      document.getElementById('login-password').value = '';
      state.currentUser = null;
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
      clearSubscriptions();
      initOneSignalForUser(null);
      state.currentUser = null; state.users = []; state.usersMap = new Map(); state.appointments = [];
      showToast(msg, 'error');
      showScreen('login');
      return;
    }

    const groupChanged = state.currentUser?.uid !== user.uid || state.currentUser?.groupId !== user.groupId;
    if (groupChanged) {
      clearSubscriptions();
      state.users = []; state.usersMap = new Map(); state.appointments = [];
      state.knownApptIds = null; state.filterUid = 'ALL';
      document.querySelectorAll('.modal-backdrop:not([data-locked])').forEach(m => closeModal(m.id));
    }
    state.currentUser = user;
    initOneSignalForUser(user);
    if (user.groupId) {
      if (groupChanged) {
        showScreen('loading');
        groupReady = startRealtimeData();
      }
      await groupReady;
      if (version !== authVersion) return;
      refreshAllViews();
    } else {
      state.users = [];
      state.appointments = [];
      refreshAllViews();
    }
    showScreen('app');
    initHolidayDecorations();
  });
}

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
