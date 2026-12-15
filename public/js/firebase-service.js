import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  updatePassword,
  sendPasswordResetEmail,
  setPersistence,
  browserLocalPersistence
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  deleteField,
  writeBatch,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  onSnapshot,
  runTransaction,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import { firebaseConfig, isFirebaseConfigured } from './firebase-config.js';
import { isTimeOverlap, timeToMinutes } from './timezone.js';

let app = null;
let auth = null;
let db = null;
let registrationInProgress = false;
let authListenerCallback = null;
let unsubscribeProfile = null;
let restartProfileListener = null;

export function initFirebase() {
  if (!isFirebaseConfigured()) {
    return false;
  }
  if (!app) {
    app = getApps().some((a) => a.name === '[DEFAULT]') ? getApp() : initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app);
  }
  return true;
}

export function normalizeGroupRole(role) {
  if (role === 'leader') return 'leader';
  if (role === 'deputy') return 'deputy';
  return 'member';
}

export function extractUserGroups(data) {
  const map = new Map();
  const rawMap = data?.memberships && typeof data.memberships === 'object' ? data.memberships : {};
  for (const [gid, entry] of Object.entries(rawMap)) {
    if (!gid || !entry || typeof entry !== 'object') continue;
    map.set(gid, {
      groupId: gid,
      groupName: entry.groupName || gid,
      role: normalizeGroupRole(entry.role),
      joinedAt: entry.joinedAt || null
    });
  }
  if (Array.isArray(data?.groupIds)) {
    for (const gid of data.groupIds) {
      if (gid && !map.has(gid)) {
        map.set(gid, {
          groupId: gid,
          groupName: data.groupId === gid ? (data.groupName || gid) : gid,
          role: data.groupId === gid ? normalizeGroupRole(data.role) : 'member',
          joinedAt: data.groupId === gid ? (data.groupJoinedAt || null) : null
        });
      }
    }
  }
  if (data?.groupId && !map.has(data.groupId)) {
    map.set(data.groupId, {
      groupId: data.groupId,
      groupName: data.groupName || data.groupId,
      role: normalizeGroupRole(data.role),
      joinedAt: data.groupJoinedAt || null
    });
  }
  return [...map.values()];
}

export function subscribeAuth(callback) {
  authListenerCallback = callback;
  if (!auth) return () => {};
  const handleAuth = async (firebaseUser) => {
    if (unsubscribeProfile) { unsubscribeProfile(); unsubscribeProfile = null; }
    if (registrationInProgress) return;
    if (!firebaseUser) {
      callback(null);
      return;
    }
    try {
      const userRef = doc(db, 'users', firebaseUser.uid);
      unsubscribeProfile = onSnapshot(userRef, { includeMetadataChanges: true }, (userSnap) => {
        if (registrationInProgress || auth.currentUser?.uid !== firebaseUser.uid) return;

        if (userSnap.metadata.hasPendingWrites) return;
        if (!userSnap.exists()) {
          callback({
            uid: firebaseUser.uid,
            email: firebaseUser.email,
            missingProfile: true
          });
          return;
        }
        const data = userSnap.data();
        const groups = extractUserGroups(data);
        const primaryGroup =
          (data.groupId && groups.find((g) => g.groupId === data.groupId)) ||
          groups[0] ||
          null;
        callback({
          uid: firebaseUser.uid,
          email: firebaseUser.email || data.email || '',
          name: data.name || 'Thành viên',
          role: primaryGroup?.role || normalizeGroupRole(data.role),
          color: data.color || '#db2777',
          avatarUrl: data.avatarUrl || '',
          groupId: primaryGroup?.groupId || '',
          groupName: primaryGroup?.groupName || '',
          groups,
          groupIds: groups.map((g) => g.groupId),
          hasLegacyMembershipOnly: Boolean(data.groupId && (!data.memberships || !data.memberships[data.groupId])),
          active: data.active !== false
        });
      }, (err) => callback({ uid: firebaseUser.uid, email: firebaseUser.email, error: err }));
    } catch (err) {
      console.error('Lỗi tải hồ sơ người dùng:', err);
      callback({ uid: firebaseUser.uid, email: firebaseUser.email, error: err });
    }
  };
  restartProfileListener = handleAuth;
  const unsubscribeAuth = onAuthStateChanged(auth, handleAuth);
  return () => { unsubscribeAuth(); unsubscribeProfile?.(); };
}

export async function loginWithEmail(email, password) {
  await setPersistence(auth, browserLocalPersistence);
  return signInWithEmailAndPassword(auth, email.trim(), password);
}

const RESET_COOLDOWN_KEY = 'makeup_password_reset_next_allowed';
const RESET_COOLDOWN_MS = 60000;
let resetNextAllowedAt = 0;

export function getPasswordResetWaitSeconds() {
  try {
    const saved = Number(localStorage.getItem(RESET_COOLDOWN_KEY));
    if (Number.isFinite(saved)) resetNextAllowedAt = Math.max(resetNextAllowedAt, saved);
  } catch (_) {                                                                 }
  return Math.max(0, Math.ceil((resetNextAllowedAt - Date.now()) / 1000));
}

export async function resetPasswordWithEmail(email) {
  if (!auth) throw new Error('Vui lòng cấu hình Firebase trước khi đặt lại mật khẩu.');
  if (getPasswordResetWaitSeconds() > 0) {
    const error = new Error('Vui lòng chờ trước khi gửi lại.');
    error.code = 'auth/reset-cooldown';
    throw error;
  }

  resetNextAllowedAt = Date.now() + RESET_COOLDOWN_MS;
  try { localStorage.setItem(RESET_COOLDOWN_KEY, String(resetNextAllowedAt)); } catch (_) {}
  auth.languageCode = 'vi';
  return sendPasswordResetEmail(auth, email.trim());
}

function generateInviteCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 8; i++) {
    suffix += chars[crypto.getRandomValues(new Uint32Array(1))[0] % chars.length];
  }
  return `LN-${suffix}`;
}

async function createUniqueGroup(groupName, uid) {
  const cleanGroupName = (groupName || '').trim();
  if (!cleanGroupName) throw new Error('Vui lòng nhập tên nhóm.');

  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateInviteCode();
    const ref = doc(db, 'groups', code);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        code,
        name: cleanGroupName,
        createdBy: uid,
        active: true,
        createdAt: serverTimestamp()
      });
      return { groupId: code, groupName: cleanGroupName };
    }
  }
  throw new Error('Không thể tạo mã nhóm, vui lòng thử lại.');
}

function extractInviteCode(raw) {
  const str = (raw || '').trim();
  if (!str) return '';
  const urlMatch = str.match(/[?&]invite=([A-Za-z0-9_-]+)/i);
  if (urlMatch) return urlMatch[1].trim().toUpperCase();
  const codeMatch = str.match(/\bLN-[A-Z0-9]{4,16}\b/i);
  if (codeMatch) return codeMatch[0].toUpperCase();
  return str.toUpperCase();
}

export async function verifyInviteCode(rawCode) {
  const code = extractInviteCode(rawCode);
  if (!code) throw new Error('Vui lòng nhập mã mời nhóm.');
  const snap = await getDoc(doc(db, 'groups', code));
  if (!snap.exists()) {
    throw new Error('Mã mời nhóm không tồn tại. Vui lòng kiểm tra lại.');
  }
  const data = snap.data();
  if (data.active === false) throw new Error('Nhóm này đã giải tán.');
  return { groupId: code, groupName: data.name || code };
}

function buildLegacyBackfillData(uData) {
  const groups = extractUserGroups(uData);
  const existingMemberships = uData?.memberships && typeof uData.memberships === 'object' ? uData.memberships : {};
  const memberships = {};
  for (const g of groups) {
    const existing = existingMemberships[g.groupId];
    memberships[g.groupId] = existing && typeof existing === 'object'
      ? existing
      : {
          groupName: g.groupName || g.groupId,
          role: normalizeGroupRole(g.role),
          joinedAt: g.joinedAt || uData.groupJoinedAt || uData.createdAt || serverTimestamp()
        };
  }
  return {
    groups,
    groupIds: groups.map((g) => g.groupId),
    memberships
  };
}

export async function ensureLegacyUserMembershipSync(user) {
  if (!db || !user?.uid || !user.groupId) return;
  try {
    const userRef = doc(db, 'users', user.uid);
    const snap = await getDoc(userRef);
    if (!snap.exists()) return;
    const uData = snap.data() || {};
    const { groups, groupIds, memberships } = buildLegacyBackfillData(uData);
    const batch = writeBatch(db);
    let dirty = false;

    if (!uData.memberships || !uData.groupIds || groups.some((g) => !uData.memberships[g.groupId])) {
      batch.update(userRef, {
        groupIds,
        memberships,
        updatedAt: serverTimestamp()
      });
      dirty = true;
    }

    for (const g of groups) {
      const gSnap = await getDoc(doc(db, 'groups', g.groupId));
      if (!gSnap.exists() || gSnap.data()?.active === false) continue;
      const mRef = doc(db, 'groups', g.groupId, 'members', user.uid);
      const mSnap = await getDoc(mRef);
      if (!mSnap.exists()) {
        batch.set(mRef, {
          uid: user.uid,
          groupId: g.groupId,
          name: uData.name || user.name || 'Thành viên',
          email: uData.email || user.email || '',
          role: normalizeGroupRole(g.role),
          color: uData.color || '#db2777',
          avatarUrl: uData.avatarUrl || '',
          active: true,
          joinedAt: g.joinedAt || uData.groupJoinedAt || serverTimestamp(),
          updatedAt: serverTimestamp()
        });
        dirty = true;
      }
    }
    if (dirty) await batch.commit();
  } catch (err) {
    if (err?.code !== 'permission-denied') {
      console.warn('Đồng bộ membership cũ:', err?.message || err);
    }
  }
}

export async function assignGroupToCurrentUser({ uid, mode, groupName, inviteCode }) {
  const tagStep = (step, err) => {
    if (err && typeof err === 'object') err.step = step;
    throw err;
  };
  let groupInfo;
  let role = 'member';
  if (mode === 'create') {
    try {
      groupInfo = await createUniqueGroup(groupName, uid);
    } catch (err) {
      tagStep('1-create-group', err);
    }
    role = 'leader';
  } else {
    groupInfo = await verifyInviteCode(inviteCode);
    role = 'member';
  }

  const userRef = doc(db, 'users', uid);
  const userSnap = await getDoc(userRef);
  const uData = userSnap.exists() ? (userSnap.data() || {}) : {};
  const { groupIds, memberships } = buildLegacyBackfillData(uData);

  if (mode === 'join' && memberships[groupInfo.groupId]) {
    const existingRole = memberships[groupInfo.groupId].role || 'member';
    const memberRef = doc(db, 'groups', groupInfo.groupId, 'members', uid);
    const mSnap = await getDoc(memberRef);
    if (!mSnap.exists()) {
      await setDoc(memberRef, {
        uid,
        groupId: groupInfo.groupId,
        name: uData.name || 'Thành viên',
        email: uData.email || '',
        role: existingRole,
        color: uData.color || '#db2777',
        avatarUrl: uData.avatarUrl || '',
        active: true,
        joinedAt: memberships[groupInfo.groupId].joinedAt || serverTimestamp(),
        updatedAt: serverTimestamp()
      }).catch((err) => tagStep('2b-sync-member', err));
    }
    return { ...groupInfo, role: existingRole, alreadyMember: true };
  }

  // Nếu tài khoản cũ chưa chuẩn hoá memberships/groupIds cho khớp nhau, chuẩn hoá trước 1 bước cho sạch rules
  const needsBackfill = uData.groupId && (
    !Array.isArray(uData.groupIds)
    || uData.groupIds.length !== groupIds.length
    || !uData.memberships
    || !uData.memberships[uData.groupId]
  );
  if (needsBackfill) {
    await updateDoc(userRef, {
      groupIds,
      memberships,
      updatedAt: serverTimestamp()
    }).catch((err) => tagStep('2-sync-legacy-user', err));
  }

  const targetMemberRef = doc(db, 'groups', groupInfo.groupId, 'members', uid);
  const targetMemberSnap = await getDoc(targetMemberRef);
  if (targetMemberSnap.exists() && targetMemberSnap.data()?.active === false) {
    throw new Error('Bạn đang bị Trưởng/Phó nhóm khóa quyền xem lịch trong nhóm này.');
  }

  const nextGroupIds = groupIds.includes(groupInfo.groupId) ? groupIds : [...groupIds, groupInfo.groupId];
  const nextMemberships = {
    ...memberships,
    [groupInfo.groupId]: {
      groupName: groupInfo.groupName,
      role,
      joinedAt: serverTimestamp()
    }
  };

  await updateDoc(userRef, {
    groupId: groupInfo.groupId,
    groupName: groupInfo.groupName,
    groupJoinedAt: serverTimestamp(),
    role,
    groupIds: nextGroupIds,
    memberships: nextMemberships,
    lastGroupId: groupInfo.groupId,
    updatedAt: serverTimestamp()
  }).catch((err) => tagStep('3a-save-user', err));

  if (targetMemberSnap.exists()) {
    await updateDoc(targetMemberRef, {
      name: uData.name || 'Thành viên',
      color: uData.color || '#db2777',
      avatarUrl: uData.avatarUrl || '',
      updatedAt: serverTimestamp()
    }).catch((err) => tagStep('3b-save-member', err));
  } else {
    await setDoc(targetMemberRef, {
      uid,
      groupId: groupInfo.groupId,
      name: uData.name || 'Thành viên',
      email: uData.email || '',
      role,
      color: uData.color || '#db2777',
      avatarUrl: uData.avatarUrl || '',
      active: true,
      joinedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }).catch((err) => tagStep('3b-save-member', err));
  }

  return { ...groupInfo, role, alreadyMember: false };
}

export async function registerWithEmail({ name, email, password, color }) {
  const cleanName = (name || '').trim();
  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanName) throw new Error('Vui lòng nhập họ tên.');
  if (!cleanEmail) throw new Error('Vui lòng nhập email.');
  if (!password || password.length < 6) {
    throw new Error('Mật khẩu phải có ít nhất 6 ký tự.');
  }

  registrationInProgress = true;
  let createdUser = null;
  try {
    const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
    createdUser = cred.user;

    const profile = {
      name: cleanName,
      email: cleanEmail,
      role: 'member',
      color: color || '#db2777',
      avatarUrl: '',
      groupId: '',
      groupName: '',
      active: true,
      createdAt: serverTimestamp()
    };
    await setDoc(doc(db, 'users', cred.user.uid), profile);
    registrationInProgress = false;

    if (authListenerCallback) {
      authListenerCallback({
        uid: cred.user.uid,
        email: cleanEmail,
        name: cleanName,
        role: 'member',
        color: profile.color,
        avatarUrl: '',
        groupId: '',
        groupName: '',
        active: true
      });
    }
    restartProfileListener?.(cred.user);
    return cred.user;
  } catch (err) {
    registrationInProgress = false;
    if (createdUser) {
      try {
        await createdUser.delete();
      } catch (_) {
        try {
          await signOut(auth);
        } catch (__) {}
      }
    }
    throw err;
  }
}

export async function getCurrentIdToken() {
  if (!auth?.currentUser) throw new Error('Vui lòng đăng nhập lại.');
  return auth.currentUser.getIdToken();
}

export async function logoutUser() {
  return signOut(auth);
}

export function subscribeUsers(groupId, callback, onError) {
  const legacyMap = new Map();
  const memberMap = new Map();
  let legacyLoaded = false;
  let membersLoaded = false;
  let membersFromCache = true;

  const emit = () => {
    if (!legacyLoaded || !membersLoaded) return;
    const merged = new Map();
    for (const [uid, u] of legacyMap.entries()) {
      merged.set(uid, u);
    }
    for (const [uid, m] of memberMap.entries()) {
      const prev = merged.get(uid) || {};
      merged.set(uid, {
        ...prev,
        ...m,
        uid
      });
    }
    const list = [...merged.values()].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'vi'));
    callback(list, { fromCache: membersFromCache });
  };

  const unsubMembers = onSnapshot(
    collection(db, 'groups', groupId, 'members'),
    (snapshot) => {
      memberMap.clear();
      for (const d of snapshot.docs) {
        memberMap.set(d.id, { uid: d.id, ...d.data() });
      }
      membersLoaded = true;
      membersFromCache = Boolean(snapshot.metadata?.fromCache);
      emit();
    },
    (err) => {
      if (err?.code !== 'permission-denied' || !onError) {
        console.error('Lỗi đồng bộ thành viên nhóm:', err);
      }
      membersLoaded = true;
      membersFromCache = false;
      emit();
      if (onError) onError(err);
    }
  );

  const unsubLegacy = onSnapshot(
    query(collection(db, 'users'), where('groupId', '==', groupId)),
    (snapshot) => {
      legacyMap.clear();
      for (const d of snapshot.docs) {
        legacyMap.set(d.id, { uid: d.id, ...d.data() });
      }
      legacyLoaded = true;
      emit();
    },
    () => {
      // Nếu lỗi query legacy vẫn giữ dữ liệu từ subcollection members
      legacyLoaded = true;
      emit();
    }
  );

  return () => {
    unsubMembers();
    unsubLegacy();
  };
}

export function subscribeAllMyUsers(currentUser, leaderGroupIds, callback, onError) {
  const groupIds = [...new Set([...(leaderGroupIds || [])].map((g) => String(g || '').trim()).filter(Boolean))];
  if (!currentUser?.uid) {
    callback([]);
    return () => {};
  }
  if (!groupIds.length) {
    callback([currentUser]);
    return () => {};
  }

  let disposed = false;
  const perGroup = new Map();
  const settled = new Set();
  const cacheFlags = new Map();

  const emit = () => {
    if (disposed || settled.size < groupIds.length) return;
    const merged = new Map([[currentUser.uid, currentUser]]);
    for (const list of perGroup.values()) {
      for (const u of list) {
        if (!u?.uid) continue;
        const prev = merged.get(u.uid) || {};
        merged.set(u.uid, { ...prev, ...u, uid: u.uid });
      }
    }
    const users = [...merged.values()].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'vi'));
    const anyFromCache = [...cacheFlags.values()].some(Boolean);
    callback(users, { fromCache: anyFromCache });
  };

  const unsubs = groupIds.map((gid) =>
    subscribeUsers(
      gid,
      (list, meta) => {
        if (disposed) return;
        perGroup.set(gid, list);
        cacheFlags.set(gid, Boolean(meta?.fromCache));
        settled.add(gid);
        emit();
      },
      (err) => {
        if (disposed) return;
        perGroup.set(gid, []);
        cacheFlags.set(gid, false);
        settled.add(gid);
        if (err?.code !== 'permission-denied' && onError) onError(err);
        emit();
      }
    )
  );

  return () => {
    disposed = true;
    for (const u of unsubs) {
      try {
        if (typeof u === 'function') u();
      } catch (_) {}
    }
  };
}

export function subscribeAppointmentsRange(groupId, startDate, endDate, callback, onError) {
  const q = query(collection(db, 'appointments'), where('groupId', '==', groupId), where('date', '>=', startDate), where('date', '<=', endDate), orderBy('date'), orderBy('startMin'));
  return onSnapshot(
    q,
    (snapshot) => {
      const list = snapshot.docs
        .map((d) => ({
          id: d.id,
          ...d.data()
        }))
        .filter((a) => a.date >= startDate && a.date <= endDate)
        .sort((a, b) => {
          if (a.date !== b.date) return a.date.localeCompare(b.date);
          return (a.startMin || 0) - (b.startMin || 0);
        });
      callback(list);
    },
    (err) => {
      if (err?.code !== 'permission-denied' || !onError) {
        console.error('Lỗi đồng bộ lịch hẹn:', err);
      }
      if (onError) onError(err);
    }
  );
}

export function subscribeAllMyAppointmentsRange(uid, startDate, endDate, allowedGroupIds, callback, onError, leaderGroupIds = null) {
  const groupIds = [...new Set([...(allowedGroupIds || [])].map((g) => String(g || '').trim()).filter(Boolean))];
  const leaderSet = leaderGroupIds instanceof Set ? leaderGroupIds : new Set(leaderGroupIds || []);
  if (!uid || !groupIds.length) {
    callback([]);
    return () => {};
  }

  let disposed = false;
  const perGroup = new Map();
  const settled = new Set();
  const succeeded = new Set();
  let lastErr = null;

  const emit = () => {
    if (disposed || settled.size < groupIds.length) return;
    if (succeeded.size === 0 && lastErr && onError) {
      onError(lastErr);
    }
    const mergedMap = new Map();
    for (const items of perGroup.values()) {
      for (const item of items) {
        mergedMap.set(item.id, item);
      }
    }
    const list = [...mergedMap.values()].sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      return (a.startMin || 0) - (b.startMin || 0);
    });
    callback(list);
  };

  const unsubs = groupIds.map((gid) =>
    subscribeAppointmentsRange(
      gid,
      startDate,
      endDate,
      (groupList) => {
        if (disposed) return;
        perGroup.set(
          gid,
          leaderSet.has(gid) ? groupList : groupList.filter((a) => a.assigneeId === uid)
        );
        succeeded.add(gid);
        settled.add(gid);
        emit();
      },
      (err) => {
        if (disposed) return;
        if (err?.code === 'permission-denied') {
          perGroup.set(gid, []);
          lastErr = err;
          settled.add(gid);
          emit();
          return;
        }
        console.error(`Lỗi đồng bộ lịch nhóm ${gid}:`, err);
        settled.add(gid);
        if (onError) onError(err);
        emit();
      }
    )
  );

  return () => {
    disposed = true;
    for (const u of unsubs) {
      try {
        if (typeof u === 'function') u();
      } catch (_) {}
    }
  };
}

export async function findCrossGroupConflicts({
  assigneeId,
  date,
  startMin,
  endMin,
  excludeGroupId,
  excludeApptId = '',
  otherGroupIds = []
}) {
  if (!db || !assigneeId || !date) return { conflicts: [], failedGroups: [] };
  const targets = [...new Set((otherGroupIds || []).map((g) => String(g || '').trim()).filter((g) => g && g !== excludeGroupId))];
  if (!targets.length) return { conflicts: [], failedGroups: [] };

  const conflicts = [];
  const failedGroups = [];
  await Promise.all(
    targets.map(async (gid) => {
      try {
        const q = query(
          collection(db, 'appointments'),
          where('groupId', '==', gid),
          where('date', '==', date)
        );
        const snap = await getDocs(q);
        for (const d of snap.docs) {
          const a = { id: d.id, ...d.data() };
          if (
            a.assigneeId === assigneeId &&
            a.status === 'active' &&
            a.id !== excludeApptId &&
            isTimeOverlap(startMin, endMin, a.startMin, a.endMin)
          ) {
            conflicts.push(a);
          }
        }
      } catch (err) {
        failedGroups.push({ groupId: gid, error: err?.message || err?.code || 'Lỗi kết nối' });
      }
    })
  );
  return { conflicts, failedGroups };
}

export async function findNextActiveAppointmentDate(groupId, afterDate, filterUid = 'ALL', selfUid = '', allowedGroupIds = null, leaderGroupIds = null) {
  if (groupId === 'ALL_MY_GROUPS' && selfUid) {
    const groupIds = [...new Set([...(allowedGroupIds || [])].map((g) => String(g || '').trim()).filter(Boolean))];
    const leaderSet = leaderGroupIds instanceof Set ? leaderGroupIds : new Set(leaderGroupIds || []);
    if (!groupIds.length) return null;
    const dates = await Promise.all(
      groupIds.map(async (gid) => {
        try {
          const filtered = query(
            collection(db, 'appointments'),
            where('groupId', '==', gid),
            where('date', '>', afterDate),
            orderBy('date')
          );
          const snap = await getDocs(filtered);
          return snap.docs.find((docItem) => {
            const d = docItem.data();
            if (d.status !== 'active') return false;
            if (filterUid !== 'ALL') {
              return d.assigneeId === filterUid && (leaderSet.has(gid) || filterUid === selfUid);
            }
            return leaderSet.has(gid) || d.assigneeId === selfUid;
          })?.data().date || null;
        } catch (_) {
          return null;
        }
      })
    );
    const valid = dates.filter(Boolean).sort();
    return valid[0] || null;
  }
  const q = query(collection(db, 'appointments'), where('groupId', '==', groupId), where('status', '==', 'active'), where('date', '>', afterDate), orderBy('date'), limit(1));
  if (filterUid !== 'ALL') {
    const filtered = query(collection(db, 'appointments'), where('groupId', '==', groupId), where('date', '>', afterDate), orderBy('date'));
    const snap = await getDocs(filtered);
    return snap.docs.find(doc => doc.data().status === 'active' && doc.data().assigneeId === filterUid)?.data().date || null;
  }
  const snap = await getDocs(q);
  return snap.docs[0]?.data().date || null;
}

function validateAppointmentInput(input) {
  const startMin = timeToMinutes(input.startTime);
  const endMin = timeToMinutes(input.endTime);
  if (startMin === null || endMin === null) {
    throw new Error('Giờ bắt đầu hoặc giờ kết thúc không hợp lệ.');
  }
  if (endMin <= startMin) {
    throw new Error('Giờ kết thúc phải sau giờ bắt đầu.');
  }
  if (!input.date || !/^\d{4}-\d{2}-\d{2}$/.test(input.date) || new Date(input.date + 'T00:00:00Z').toISOString().slice(0, 10) !== input.date) {
    throw new Error('Ngày hẹn không hợp lệ.');
  }
  if (!input.assigneeId) {
    throw new Error('Vui lòng chọn người phụ trách.');
  }
  if (!input.customerName?.trim()) {
    throw new Error('Vui lòng nhập tên khách.');
  }
  if (!input.customerPhone?.trim()) {
    throw new Error('Vui lòng nhập số điện thoại khách.');
  }
  if (!input.service?.trim()) {
    throw new Error('Vui lòng nhập dịch vụ.');
  }
  if (!input.location?.trim()) {
    throw new Error('Vui lòng nhập địa điểm.');
  }
  const rawPrice = String(input.price ?? '').trim().replace(/[\s,]/g, '');
  if (!rawPrice) {
    throw new Error('Vui lòng nhập giá tiền.');
  }
  const parsedPrice = Number(rawPrice);
  if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
    throw new Error('Giá tiền không hợp lệ.');
  }
  const price = Math.round(parsedPrice * 100) / 100;
  return { startMin, endMin, price };
}

function lockKey(groupId, uid, date) { return groupId + '_' + uid + '_' + date; }
async function legacySlots(uid, date, groupId) {
  try {
    const snap = await getDoc(doc(db, 'dayLocks', uid + '_' + date));
    return snap.exists() && snap.data().groupId === groupId ? snap.data().slots || {} : {};
  } catch (error) {
    if (error.code === 'permission-denied') return {};
    throw error;
  }
}
function lockPayload(groupId, assigneeId, date, slots, appointmentId) {
  const sortedIds = Object.keys(slots).sort((a, b) => slots[a].startMin - slots[b].startMin);
  if (sortedIds.length > 16 && appointmentId in slots) throw new Error('Mỗi người được tối đa 16 lịch trong một ngày.');
  return { groupId, assigneeId, date, slots, sortedIds, appointmentId, updatedAt: serverTimestamp() };
}

async function assertNoCrossGroupLockOverlapInTx(tx, { assigneeId, date, startMin, endMin, excludeGroupId, otherGroupIds = [] }) {
  const targets = [...new Set((otherGroupIds || []).map((g) => String(g || '').trim()).filter((g) => g && g !== excludeGroupId))].slice(0, 8);
  if (!targets.length) return;

  const conflictGroupIds = [];
  const failedGroupIds = [];
  const snaps = await Promise.all(
    targets.map(async (ogid) => {
      try {
        const snap = await tx.get(doc(db, 'dayLocks', lockKey(ogid, assigneeId, date)));
        return { ogid, snap, err: null };
      } catch (err) {
        return { ogid, snap: null, err };
      }
    })
  );

  for (const { ogid, snap, err } of snaps) {
    if (err) {
      failedGroupIds.push(ogid);
      continue;
    }
    if (!snap || !snap.exists()) continue;
    const slots = snap.data()?.slots || {};
    for (const slot of Object.values(slots)) {
      if (isTimeOverlap(startMin, endMin, slot?.startMin, slot?.endMin)) {
        conflictGroupIds.push(ogid);
        break;
      }
    }
  }

  if (conflictGroupIds.length > 0) {
    throw Object.assign(
      new Error('Phát hiện lịch trùng giờ ở nhóm khác trong lúc lưu.'),
      { code: 'cross-group-conflict', conflictGroupIds }
    );
  }
  if (failedGroupIds.length > 0) {
    throw Object.assign(
      new Error('Không thể kiểm tra trùng lịch ở nhóm khác trong lúc lưu.'),
      { code: 'cross-group-check-failed', failedGroupIds }
    );
  }
}

export async function createAppointment(input, currentUser, options = {}) {
  const { startMin, endMin, price } = validateAppointmentInput(input);
  if (currentUser.role !== 'leader' && input.assigneeId !== currentUser.uid) {
    throw new Error('Thành viên chỉ được đặt lịch cho chính mình.');
  }

  const apptRef = doc(collection(db, 'appointments'));
  const lockRef = doc(db, 'dayLocks', lockKey(currentUser.groupId, input.assigneeId, input.date));
  const legacy = await legacySlots(input.assigneeId, input.date, currentUser.groupId);

  await runTransaction(db, async (tx) => {
    const lockSnap = await tx.get(lockRef);
    if (!options.allowCrossGroupOverlap && input.assigneeId === currentUser.uid) {
      await assertNoCrossGroupLockOverlapInTx(tx, {
        assigneeId: input.assigneeId,
        date: input.date,
        startMin,
        endMin,
        excludeGroupId: currentUser.groupId,
        otherGroupIds: options.otherGroupIds
      });
    }
    const existingSlots = lockSnap.exists() ? { ...(lockSnap.data().slots || {}) } : { ...legacy };

    for (const [slotId, slot] of Object.entries(existingSlots)) {
      if (isTimeOverlap(startMin, endMin, slot.startMin, slot.endMin)) {
        throw new Error(
          `Người phụ trách đã có lịch trùng giờ trong ngày ${input.date}. Vui lòng chọn khung giờ khác.`
        );
      }

      void slotId;
    }

    existingSlots[apptRef.id] = { startMin, endMin };

    tx.set(lockRef, lockPayload(currentUser.groupId, input.assigneeId, input.date, existingSlots, apptRef.id));

    tx.set(apptRef, {
      groupId: currentUser.groupId,
      assigneeId: input.assigneeId,
      customerName: input.customerName.trim(),
      customerPhone: input.customerPhone.trim(),
      service: input.service.trim(),
      location: input.location.trim(),
      date: input.date,
      startTime: input.startTime,
      endTime: input.endTime,
      startMin,
      endMin,
      price,
      status: 'active',
      createdBy: currentUser.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  });

  return apptRef.id;
}

export async function updateAppointment(apptId, input, currentUser, options = {}) {
  const { startMin, endMin, price } = validateAppointmentInput(input);
  const apptRef = doc(db, 'appointments', apptId);
  const before = await getDoc(apptRef);
  if (!before.exists() || before.data().groupId !== currentUser.groupId) throw new Error('Lịch không thuộc nhóm hiện tại.');
  const previous = before.data();
  const oldLegacy = await legacySlots(previous.assigneeId, previous.date, currentUser.groupId);
  const newLegacy = await legacySlots(input.assigneeId, input.date, currentUser.groupId);

  await runTransaction(db, async (tx) => {
    const apptSnap = await tx.get(apptRef);
    if (!apptSnap.exists()) {
      throw new Error('Lịch hẹn không tồn tại.');
    }
    const existing = apptSnap.data();
    if (existing.assigneeId !== previous.assigneeId || existing.date !== previous.date) throw new Error('Lịch vừa được thay đổi. Vui lòng mở lại.');
    if (existing.status !== 'active') {
      throw new Error('Không thể sửa lịch đã huỷ.');
    }
    if (currentUser.role !== 'leader' && (existing.assigneeId !== currentUser.uid || input.assigneeId !== currentUser.uid)) {
      throw new Error('Thành viên chỉ được sửa lịch của chính mình.');
    }

    const oldLockId = lockKey(currentUser.groupId, existing.assigneeId, existing.date);
    const newLockId = lockKey(currentUser.groupId, input.assigneeId, input.date);
    const oldLockRef = doc(db, 'dayLocks', oldLockId);
    const newLockRef = doc(db, 'dayLocks', newLockId);

    const oldLockSnap = await tx.get(oldLockRef);
    const newLockSnap = oldLockId === newLockId ? oldLockSnap : await tx.get(newLockRef);
    if (!options.allowCrossGroupOverlap && input.assigneeId === currentUser.uid) {
      await assertNoCrossGroupLockOverlapInTx(tx, {
        assigneeId: input.assigneeId,
        date: input.date,
        startMin,
        endMin,
        excludeGroupId: currentUser.groupId,
        otherGroupIds: options.otherGroupIds
      });
    }

    const newSlots = newLockSnap.exists() ? { ...(newLockSnap.data().slots || {}) } : { ...newLegacy };

    for (const [slotId, slot] of Object.entries(newSlots)) {
      if (slotId === apptId) continue;
      if (isTimeOverlap(startMin, endMin, slot.startMin, slot.endMin)) {
        throw new Error(
          `Người phụ trách đã có lịch trùng giờ trong ngày ${input.date}. Vui lòng chọn khung giờ khác.`
        );
      }
    }

    if (oldLockId !== newLockId) {
      const oldSlots = oldLockSnap.exists() ? { ...(oldLockSnap.data().slots || {}) } : { ...oldLegacy };
      delete oldSlots[apptId];
      tx.set(oldLockRef, lockPayload(currentUser.groupId, existing.assigneeId, existing.date, oldSlots, apptId));
    }

    newSlots[apptId] = { startMin, endMin };
    tx.set(newLockRef, lockPayload(currentUser.groupId, input.assigneeId, input.date, newSlots, apptId));

    tx.update(apptRef, {
      assigneeId: input.assigneeId,
      customerName: input.customerName.trim(),
      customerPhone: input.customerPhone.trim(),
      service: input.service.trim(),
      location: input.location.trim(),
      date: input.date,
      startTime: input.startTime,
      endTime: input.endTime,
      startMin,
      endMin,
      price,
      updatedBy: currentUser.uid,
      updatedAt: serverTimestamp()
    });
  });
}

export async function cancelAppointment(apptId, reason, currentUser) {
  const apptRef = doc(db, 'appointments', apptId);
  const before = await getDoc(apptRef);
  if (!before.exists() || before.data().groupId !== currentUser.groupId) throw new Error('Lịch không thuộc nhóm hiện tại.');
  const previous = before.data();
  const legacy = await legacySlots(previous.assigneeId, previous.date, currentUser.groupId);

  await runTransaction(db, async (tx) => {
    const apptSnap = await tx.get(apptRef);
    if (!apptSnap.exists()) {
      throw new Error('Lịch hẹn không tồn tại.');
    }
    const existing = apptSnap.data();
    if (existing.assigneeId !== previous.assigneeId || existing.date !== previous.date) throw new Error('Lịch vừa được thay đổi. Vui lòng mở lại.');
    if (existing.status === 'cancelled') {
      throw new Error('Lịch này đã được huỷ trước đó.');
    }
    if (currentUser.role !== 'leader' && existing.assigneeId !== currentUser.uid) {
      throw new Error('Thành viên chỉ được hủy lịch của chính mình.');
    }

    const lockRef = doc(db, 'dayLocks', lockKey(currentUser.groupId, existing.assigneeId, existing.date));
    const lockSnap = await tx.get(lockRef);

    const slots = lockSnap.exists() ? { ...(lockSnap.data().slots || {}) } : { ...legacy };
    delete slots[apptId];
    tx.set(lockRef, lockPayload(currentUser.groupId, existing.assigneeId, existing.date, slots, apptId));

    tx.update(apptRef, {
      status: 'cancelled',
      cancelReason: (reason || '').trim(),
      cancelledBy: currentUser.uid,
      cancelledAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  });
}

export async function deleteAppointment(apptId, currentUser) {
  if (currentUser?.role !== 'leader') throw new Error('Chỉ trưởng nhóm mới được xóa lịch.');
  const apptRef = doc(db, 'appointments', apptId);
  const before = await getDoc(apptRef);
  if (!before.exists() || before.data().groupId !== currentUser.groupId) throw new Error('Lịch không thuộc nhóm hiện tại.');
  const previous = before.data();
  const legacy = await legacySlots(previous.assigneeId, previous.date, currentUser.groupId);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(apptRef);
    if (!snap.exists()) throw new Error('Lịch hẹn không tồn tại.');
    const existing = snap.data();
    if (existing.groupId !== currentUser.groupId) throw new Error('Lịch không thuộc nhóm hiện tại.');
    if (existing.assigneeId !== previous.assigneeId || existing.date !== previous.date) throw new Error('Lịch vừa được thay đổi. Vui lòng mở lại.');
    const lockRef = doc(db, 'dayLocks', lockKey(currentUser.groupId, existing.assigneeId, existing.date));
    const lockSnap = await tx.get(lockRef);
    const slots = lockSnap.exists() ? { ...(lockSnap.data().slots || {}) } : { ...legacy };
    if (!lockSnap.exists() || Object.prototype.hasOwnProperty.call(slots, apptId)) {
      delete slots[apptId];
      tx.set(lockRef, lockPayload(currentUser.groupId, existing.assigneeId, existing.date, slots, apptId));
    }
    tx.delete(apptRef);
  });
}

export async function createTeamMember({ name, email, password, role, color, groupId, groupName }) {
  const secondaryName = 'member-creator';
  const secondaryApp = getApps().some((a) => a.name === secondaryName)
    ? getApp(secondaryName)
    : initializeApp(firebaseConfig, secondaryName);
  const secondaryAuth = getAuth(secondaryApp);

  const cred = await createUserWithEmailAndPassword(secondaryAuth, email.trim(), password);
  const newUid = cred.user.uid;
  await signOut(secondaryAuth);

  const cleanName = name.trim();
  const cleanEmail = email.trim().toLowerCase();
  const cleanRole = role === 'deputy' ? 'deputy' : 'member';
  const cleanColor = color || '#db2777';
  const cleanGroupName = groupName || '';

  const batch = writeBatch(db);
  batch.set(doc(db, 'users', newUid), {
    name: cleanName,
    email: cleanEmail,
    role: cleanRole,
    color: cleanColor,
    avatarUrl: '',
    groupId,
    groupName: cleanGroupName,
    groupJoinedAt: serverTimestamp(),
    groupIds: [groupId],
    memberships: {
      [groupId]: {
        groupName: cleanGroupName,
        role: cleanRole,
        joinedAt: serverTimestamp()
      }
    },
    active: true,
    createdAt: serverTimestamp()
  });
  batch.set(doc(db, 'groups', groupId, 'members', newUid), {
    uid: newUid,
    groupId,
    name: cleanName,
    email: cleanEmail,
    role: cleanRole,
    color: cleanColor,
    avatarUrl: '',
    active: true,
    joinedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  await batch.commit();

  return newUid;
}

export async function updateTeamMember(uid, updates, groupId = '', options = {}) {
  const targetGid = groupId || updates.groupId || '';
  if (!targetGid) {
    throw new Error('Không xác định được nhóm cần cập nhật thành viên.');
  }
  const batch = writeBatch(db);
  const memberRef = doc(db, 'groups', targetGid, 'members', uid);
  const userRef = doc(db, 'users', uid);
  const [memberSnap, userSnap] = await Promise.all([getDoc(memberRef), getDoc(userRef)]);
  const uData = userSnap.exists() ? (userSnap.data() || {}) : {};

  // Khóa trong nhóm chỉ khóa quyền xem lịch của thành viên ở nhóm đó, không khóa nick/tài khoản chung.
  const memberUpdates = { ...updates };
  if (memberSnap.exists()) {
    batch.update(memberRef, {
      ...memberUpdates,
      updatedAt: serverTimestamp()
    });
  } else {
    batch.set(memberRef, {
      uid,
      groupId: targetGid,
      name: memberUpdates.name || uData.name || 'Thành viên',
      email: uData.email || '',
      role: normalizeGroupRole(memberUpdates.role || uData.memberships?.[targetGid]?.role || uData.role),
      color: memberUpdates.color || uData.color || '#db2777',
      avatarUrl: memberUpdates.avatarUrl ?? uData.avatarUrl ?? '',
      active: memberUpdates.active !== undefined ? memberUpdates.active : true,
      joinedAt: uData.memberships?.[targetGid]?.joinedAt || uData.groupJoinedAt || serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  }

  const userUpdate = {};
  if (updates.role) {
    const { groupIds, memberships } = buildLegacyBackfillData(uData);
    const nextGroupIds = groupIds.includes(targetGid) ? groupIds : [...groupIds, targetGid];
    const nextMemberships = {
      ...memberships,
      [targetGid]: {
        groupName: memberships[targetGid]?.groupName || uData.groupName || targetGid,
        role: normalizeGroupRole(updates.role),
        joinedAt: memberships[targetGid]?.joinedAt || uData.groupJoinedAt || serverTimestamp()
      }
    };
    if (!Array.isArray(uData.groupIds) || !uData.groupIds.includes(targetGid)) {
      userUpdate.groupIds = nextGroupIds;
    }
    userUpdate.memberships = nextMemberships;
    userUpdate.lastGroupId = targetGid;
    if (uData.groupId === targetGid) userUpdate.role = normalizeGroupRole(updates.role);
  }
  if (updates.active === true && uData.active === false && options?.actorRole !== 'deputy') {
    userUpdate.active = true;
    userUpdate.lastGroupId = targetGid;
  }
  if (Object.keys(userUpdate).length > 0) {
    userUpdate.updatedAt = serverTimestamp();
    batch.update(userRef, userUpdate);
  }
  await batch.commit();
}

export async function diagnoseAndRecoverGroupAccess(uid, expectedGroupId) {
  if (!db || !uid || !expectedGroupId) return { status: 'unknown' };
  const readServer = async (ref) => {
    try {
      if (typeof getDocFromServer === 'function') return await getDocFromServer(ref);
    } catch (_) {}
    return await getDoc(ref);
  };
  try {
    const userSnap = await readServer(doc(db, 'users', uid));
    if (!userSnap.exists()) return { status: 'missing-user' };
    const uData = userSnap.data() || {};
    if (uData.active === false) return { status: 'user-disabled' };
    const groups = extractUserGroups(uData);
    if (!groups.some((g) => g.groupId === expectedGroupId)) {
      return { status: 'stale-cache', serverGroupId: groups[0]?.groupId || '' };
    }
    const groupSnap = await readServer(doc(db, 'groups', expectedGroupId));
    if (!groupSnap.exists() || groupSnap.data()?.active === false) {
      await leaveGroup(uid, expectedGroupId);
      return { status: 'group-inactive' };
    }
    const memberSnap = await readServer(doc(db, 'groups', expectedGroupId, 'members', uid));
    if (memberSnap.exists() && memberSnap.data()?.active === false) {
      return { status: 'member-locked', groupId: expectedGroupId };
    }
    return { status: 'rules-mismatch' };
  } catch (err) {
    return { status: 'error', error: err };
  }
}

async function detachUserFromGroup(batch, userRef, uData, targetGroupId) {
  const { groupIds, memberships } = buildLegacyBackfillData(uData);
  const nextGroupIds = groupIds.filter((g) => g !== targetGroupId);
  const nextMemberships = { ...memberships };
  delete nextMemberships[targetGroupId];

  const fallbackId = nextGroupIds[0] || '';
  const fallbackEntry = fallbackId ? nextMemberships[fallbackId] : null;
  const userUpdate = {
    groupIds: nextGroupIds,
    memberships: nextMemberships,
    lastGroupId: targetGroupId,
    updatedAt: serverTimestamp()
  };
  if ((uData.groupId || '') === targetGroupId || !uData.groupId) {
    userUpdate.groupId = fallbackId;
    userUpdate.groupName = fallbackEntry?.groupName || '';
    userUpdate.role = fallbackEntry?.role || 'member';
    userUpdate.groupJoinedAt = fallbackEntry?.joinedAt || null;
  }
  batch.update(userRef, userUpdate);
  batch.delete(doc(db, 'groups', targetGroupId, 'members', userRef.id));
}

export async function leaveGroup(uid, groupId) {
  const userRef = doc(db, 'users', uid);
  const snap = await getDoc(userRef);
  const uData = snap.exists() ? (snap.data() || {}) : {};
  const targetGid = groupId || uData.groupId || '';
  if (!targetGid) return;
  const batch = writeBatch(db);
  await detachUserFromGroup(batch, userRef, uData, targetGid);
  await batch.commit();
}

export async function removeMemberFromGroup(uid, groupId) {
  const userRef = doc(db, 'users', uid);
  const snap = await getDoc(userRef);
  const uData = snap.exists() ? (snap.data() || {}) : {};
  const targetGid = groupId || uData.groupId || '';
  if (!targetGid) return;
  const batch = writeBatch(db);
  await detachUserFromGroup(batch, userRef, uData, targetGid);
  await batch.commit();
}

export async function disbandGroup(groupId) {
  const leaderUid = auth.currentUser?.uid;
  if (!leaderUid || !groupId) throw new Error('Phiên đăng nhập không hợp lệ.');

  const memberDocs = await getDocs(collection(db, 'groups', groupId, 'members'));
  const legacyDocs = await getDocs(query(collection(db, 'users'), where('groupId', '==', groupId)));
  const uidSet = new Set();
  for (const d of memberDocs.docs) uidSet.add(d.id);
  for (const d of legacyDocs.docs) uidSet.add(d.id);

  const others = [...uidSet].filter((id) => id !== leaderUid);
  // Gỡ toàn bộ thành viên khác trước (<= 200 người/đợt) để Trưởng nhóm luôn giữ quyền ghi tới đợt cuối.
  for (let i = 0; i < others.length; i += 200) {
    const chunk = others.slice(i, i + 200);
    const batch = writeBatch(db);
    for (const memberUid of chunk) {
      const userRef = doc(db, 'users', memberUid);
      const userSnap = await getDoc(userRef);
      if (userSnap.exists()) {
        await detachUserFromGroup(batch, userRef, userSnap.data() || {}, groupId);
      } else {
        batch.delete(doc(db, 'groups', groupId, 'members', memberUid));
      }
    }
    await batch.commit();
  }

  // Đặt active = false cho nhóm khi Trưởng nhóm vẫn còn quyền leaderOf(groupId),
  // rồi mới tự gỡ Trưởng nhóm (khớp validSelfMultiGroupChange khi !groupActive(groupId)).
  await updateDoc(doc(db, 'groups', groupId), { active: false });

  if (uidSet.has(leaderUid)) {
    const finalBatch = writeBatch(db);
    const leaderRef = doc(db, 'users', leaderUid);
    const leaderSnap = await getDoc(leaderRef);
    if (leaderSnap.exists()) {
      await detachUserFromGroup(finalBatch, leaderRef, leaderSnap.data() || {}, groupId);
    } else {
      finalBatch.delete(doc(db, 'groups', groupId, 'members', leaderUid));
    }
    await finalBatch.commit();
  }
}

export function subscribeMyGroupsMeta(groupIds, callback) {
  const ids = [...new Set([...(groupIds || [])].map((g) => String(g || '').trim()).filter(Boolean))];
  if (!ids.length) {
    callback(new Map());
    return () => {};
  }

  let disposed = false;
  const metaMap = new Map();
  const emit = () => {
    if (disposed) return;
    callback(new Map(metaMap));
  };

  const unsubs = ids.map((gid) =>
    onSnapshot(
      doc(db, 'groups', gid),
      (snap) => {
        if (disposed) return;
        if (snap.exists()) {
          const d = snap.data() || {};
          metaMap.set(gid, {
            groupId: gid,
            name: d.name || gid,
            avatarUrl: d.avatarUrl || '',
            color: d.color || '#db2777',
            icon: d.icon || ''
          });
        } else {
          metaMap.delete(gid);
        }
        emit();
      },
      () => {}
    )
  );

  return () => {
    disposed = true;
    for (const u of unsubs) {
      try {
        if (typeof u === 'function') u();
      } catch (_) {}
    }
  };
}

export async function updateGroupAppearance(groupId, { avatarUrl, color, icon } = {}) {
  if (!groupId) throw new Error('Không xác định được nhóm.');
  const updates = {};
  if (avatarUrl !== undefined) updates.avatarUrl = String(avatarUrl || '');
  if (color !== undefined) {
    const c = String(color || '').trim();
    if (c && !/^#[0-9a-fA-F]{6}$/.test(c)) {
      throw new Error('Mã màu nhóm không hợp lệ.');
    }
    updates.color = c || '#db2777';
  }
  if (icon !== undefined) {
    updates.icon = String(icon || '').trim().slice(0, 16);
  }
  if (!Object.keys(updates).length) return updates;
  await updateDoc(doc(db, 'groups', groupId), updates);
  return updates;
}

export async function renameGroup(groupId, newName) {
  const cleanName = (newName || '').trim();
  if (!cleanName) throw new Error('Vui lòng nhập tên nhóm.');
  if (cleanName.length > 100) throw new Error('Tên nhóm tối đa 100 ký tự.');
  if (!groupId) throw new Error('Không xác định được nhóm.');

  await updateDoc(doc(db, 'groups', groupId), { name: cleanName });

  const memberDocs = await getDocs(collection(db, 'groups', groupId, 'members'));
  const legacyDocs = await getDocs(query(collection(db, 'users'), where('groupId', '==', groupId)));
  const uidSet = new Set();
  for (const d of memberDocs.docs) uidSet.add(d.id);
  for (const d of legacyDocs.docs) uidSet.add(d.id);

  const uids = [...uidSet];
  for (let i = 0; i < uids.length; i += 400) {
    const chunk = uids.slice(i, i + 400);
    const batch = writeBatch(db);
    let ops = 0;
    for (const memberUid of chunk) {
      const userRef = doc(db, 'users', memberUid);
      const userSnap = await getDoc(userRef);
      if (!userSnap.exists()) continue;
      const uData = userSnap.data() || {};
      const userUpdate = { lastGroupId: groupId, updatedAt: serverTimestamp() };
      if (uData.memberships && uData.memberships[groupId]) {
        userUpdate.memberships = {
          ...uData.memberships,
          [groupId]: {
            ...uData.memberships[groupId],
            groupName: cleanName
          }
        };
      }
      if (uData.groupId === groupId) {
        userUpdate.groupName = cleanName;
      }
      if (Object.keys(userUpdate).length > 1) {
        batch.update(userRef, userUpdate);
        ops++;
      }
    }
    if (ops > 0) await batch.commit();
  }
  return cleanName;
}

export async function updateOwnProfile(uid, { name, color, avatarUrl, newPassword }) {
  const cleanName = (name || '').trim();
  if (!cleanName) {
    throw new Error('Vui lòng nhập họ tên.');
  }

  const updates = {
    name: cleanName,
    color: color || '#db2777',
    updatedAt: serverTimestamp()
  };
  if (avatarUrl !== undefined) {
    updates.avatarUrl = avatarUrl;
  }

  const userRef = doc(db, 'users', uid);
  const snap = await getDoc(userRef);
  const groups = snap.exists() ? extractUserGroups(snap.data() || {}) : [];

  const batch = writeBatch(db);
  batch.update(userRef, updates);
  for (const g of groups) {
    const mRef = doc(db, 'groups', g.groupId, 'members', uid);
    const mSnap = await getDoc(mRef);
    if (mSnap.exists()) {
      batch.update(mRef, updates);
    }
  }
  await batch.commit();

  if (newPassword) {
    if (newPassword.length < 6) {
      throw new Error('Mật khẩu mới phải có ít nhất 6 ký tự.');
    }
    if (!auth.currentUser) {
      throw new Error('Phiên đăng nhập không hợp lệ.');
    }
    await updatePassword(auth.currentUser, newPassword);
  }
}
