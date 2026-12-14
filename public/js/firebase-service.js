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
  setDoc,
  updateDoc,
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
        // Chỉ đổi nhóm sau khi máy chủ chấp nhận ghi hồ sơ. Nếu cập nhật bị
        // từ chối, không khởi chạy truy vấn nhóm bằng groupId tạm trên máy.
        // includeMetadataChanges bảo đảm nhận lại snapshot khi ghi thành công.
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
        callback({
          uid: firebaseUser.uid,
          email: firebaseUser.email || data.email || '',
          name: data.name || 'Thành viên',
          role: data.role === 'leader' ? 'leader' : 'member',
          color: data.color || '#db2777',
          avatarUrl: data.avatarUrl || '',
          groupId: data.groupId || '',
          groupName: data.groupName || '',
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
  } catch (_) { /* Vẫn áp dụng thời gian chờ trong phiên nếu không lưu được. */ }
  return Math.max(0, Math.ceil((resetNextAllowedAt - Date.now()) / 1000));
}

export async function resetPasswordWithEmail(email) {
  if (!auth) throw new Error('Vui lòng cấu hình Firebase trước khi đặt lại mật khẩu.');
  if (getPasswordResetWaitSeconds() > 0) {
    const error = new Error('Vui lòng chờ trước khi gửi lại.');
    error.code = 'auth/reset-cooldown';
    throw error;
  }
  // Giới hạn mọi lần thử, kể cả khi lỗi, trước khi bắt đầu gọi Firebase.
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

async function verifyInviteCode(rawCode) {
  const code = (rawCode || '').trim().toUpperCase();
  if (!code) throw new Error('Vui lòng nhập mã mời nhóm.');
  const snap = await getDoc(doc(db, 'groups', code));
  if (!snap.exists()) {
    throw new Error('Mã mời nhóm không tồn tại. Vui lòng kiểm tra lại.');
  }
  const data = snap.data();
  if (data.active === false) throw new Error('Nhóm này đã giải tán.');
  return { groupId: code, groupName: data.name || code };
}

/**
 * Gán nhóm cho tài khoản cũ chưa có groupId.
 */
export async function assignGroupToCurrentUser({ uid, mode, groupName, inviteCode }) {
  let groupInfo;
  let role = 'member';
  if (mode === 'create') {
    groupInfo = await createUniqueGroup(groupName, uid);
    role = 'leader';
  } else {
    groupInfo = await verifyInviteCode(inviteCode);
    role = 'member';
  }

  await updateDoc(doc(db, 'users', uid), {
    groupId: groupInfo.groupId,
    groupName: groupInfo.groupName,
    groupJoinedAt: serverTimestamp(),
    role,
    updatedAt: serverTimestamp()
  });

  return { ...groupInfo, role };
}

/**
 * Thành viên tự đăng ký tài khoản mới (mỗi email chỉ 1 tài khoản, chưa gán nhóm).
 */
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
  const q = query(collection(db, 'users'), where('groupId', '==', groupId));
  return onSnapshot(
    q,
    (snapshot) => {
      const list = snapshot.docs
        .map((d) => ({
          uid: d.id,
          ...d.data()
        }))
        .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'vi'));
      callback(list);
    },
    (err) => {
      console.error('Lỗi đồng bộ danh sách nhóm:', err);
      if (onError) onError(err);
    }
  );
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
      console.error('Lỗi đồng bộ lịch hẹn:', err);
      if (onError) onError(err);
    }
  );
}

export async function findNextActiveAppointmentDate(groupId, afterDate) {
  const q = query(collection(db, 'appointments'), where('groupId', '==', groupId), where('status', '==', 'active'), where('date', '>', afterDate), orderBy('date'), limit(1));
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

// Scoped keys prevent an old group's lock blocking the same user in a new group.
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

/**
 * Đặt lịch mới với Firestore Transaction để chống trùng giờ cho cùng người phụ trách.
 */
export async function createAppointment(input, currentUser) {
  const { startMin, endMin, price } = validateAppointmentInput(input);
  if (currentUser.role !== 'leader' && input.assigneeId !== currentUser.uid) {
    throw new Error('Thành viên chỉ được đặt lịch cho chính mình.');
  }

  const apptRef = doc(collection(db, 'appointments'));
  const lockRef = doc(db, 'dayLocks', lockKey(currentUser.groupId, input.assigneeId, input.date));
  const legacy = await legacySlots(input.assigneeId, input.date, currentUser.groupId);

  await runTransaction(db, async (tx) => {
    const lockSnap = await tx.get(lockRef);
    const existingSlots = lockSnap.exists() ? { ...(lockSnap.data().slots || {}) } : { ...legacy };

    for (const [slotId, slot] of Object.entries(existingSlots)) {
      if (isTimeOverlap(startMin, endMin, slot.startMin, slot.endMin)) {
        throw new Error(
          `Người phụ trách đã có lịch trùng giờ trong ngày ${input.date}. Vui lòng chọn khung giờ khác.`
        );
      }
      // Giữ nguyên slotId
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

/**
 * Cập nhật lịch với Firestore Transaction (hỗ trợ đổi giờ, đổi ngày, hoặc đổi người phụ trách nếu là Trưởng nhóm).
 */
export async function updateAppointment(apptId, input, currentUser) {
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
    if (currentUser.role !== 'leader' && existing.assigneeId !== currentUser.uid) {
      throw new Error('Bạn không có quyền sửa lịch của người khác.');
    }
    if (currentUser.role !== 'leader' && input.assigneeId !== currentUser.uid) {
      throw new Error('Thành viên không thể chuyển lịch sang người khác.');
    }

    const oldLockId = lockKey(currentUser.groupId, existing.assigneeId, existing.date);
    const newLockId = lockKey(currentUser.groupId, input.assigneeId, input.date);
    const oldLockRef = doc(db, 'dayLocks', oldLockId);
    const newLockRef = doc(db, 'dayLocks', newLockId);

    // Đọc toàn bộ document cần thiết trước khi ghi
    const oldLockSnap = await tx.get(oldLockRef);
    const newLockSnap = oldLockId === newLockId ? oldLockSnap : await tx.get(newLockRef);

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

/**
 * Huỷ lịch không xoá dữ liệu: đặt status = 'cancelled' và giải phóng khung giờ trong dayLocks.
 */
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
      throw new Error('Bạn không có quyền huỷ lịch của người khác.');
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

/**
 * Trưởng nhóm tạo tài khoản thành viên mới mà không làm đăng xuất phiên hiện tại
 * (dùng Secondary Firebase App instance).
 */
export async function createTeamMember({ name, email, password, role, color, groupId, groupName }) {
  const secondaryName = 'member-creator';
  const secondaryApp = getApps().some((a) => a.name === secondaryName)
    ? getApp(secondaryName)
    : initializeApp(firebaseConfig, secondaryName);
  const secondaryAuth = getAuth(secondaryApp);

  const cred = await createUserWithEmailAndPassword(secondaryAuth, email.trim(), password);
  const newUid = cred.user.uid;
  await signOut(secondaryAuth);

  await setDoc(doc(db, 'users', newUid), {
    name: name.trim(),
    email: email.trim().toLowerCase(),
    role: role === 'leader' ? 'leader' : 'member',
    color: color || '#db2777',
    avatarUrl: '',
    groupId,
    groupName: groupName || '',
    groupJoinedAt: serverTimestamp(),
    active: true,
    createdAt: serverTimestamp()
  });

  return newUid;
}

export async function updateTeamMember(uid, updates) {
  await updateDoc(doc(db, 'users', uid), {
    ...updates,
    updatedAt: serverTimestamp()
  });
}

export async function leaveGroup(uid) {
  await updateDoc(doc(db, 'users', uid), {
    groupId: '',
    groupName: '',
    groupJoinedAt: null,
    role: 'member',
    updatedAt: serverTimestamp()
  });
}

export async function removeMemberFromGroup(uid) {
  await updateDoc(doc(db, 'users', uid), {
    groupId: '',
    groupName: '',
    groupJoinedAt: null,
    role: 'member',
    updatedAt: serverTimestamp()
  });
}

export async function disbandGroup(groupId) {
  const leaderUid = auth.currentUser?.uid;
  if (!leaderUid || !groupId) throw new Error('Phiên đăng nhập không hợp lệ.');
  const members = await getDocs(query(collection(db, 'users'), where('groupId', '==', groupId)));
  if (members.size > 498) throw new Error('Nhóm quá lớn để giải tán trong một lần. Vui lòng liên hệ quản trị.');
  const batch = writeBatch(db);
  for (const member of members.docs) {
    batch.update(member.ref, { groupId: '', groupName: '', groupJoinedAt: null, role: 'member', updatedAt: serverTimestamp() });
  }
  // Keep the invite code reserved so a new group cannot inherit old appointments.
  batch.update(doc(db, 'groups', groupId), { active: false });
  await batch.commit();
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

  await updateDoc(doc(db, 'users', uid), updates);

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
