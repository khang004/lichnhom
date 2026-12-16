
function reply(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}
function firestoreRootPath(env) {
  return 'projects/' + env.FIREBASE_PROJECT_ID + '/databases/(default)/documents';
}
function firestoreUrl(env) {
  return 'https://firestore.googleapis.com/v1/' + firestoreRootPath(env);
}
async function documentData(env, token, path) {
  const response = await fetch(firestoreUrl(env) + '/' + path, { headers: { Authorization: 'Bearer ' + token } });
  if (!response.ok) {
    if (response.status === 404) {
      throw Object.assign(new Error('Không tìm thấy dữ liệu.'), { status: 404 });
    }
    if (response.status === 401 || response.status === 403) {
      throw Object.assign(new Error('Không có quyền đọc dữ liệu.'), { status: 403 });
    }
    throw Object.assign(
      new Error('Dịch vụ dữ liệu tạm thời bận hoặc gặp sự cố (HTTP ' + response.status + '). Vui lòng thử lại sau.'),
      { status: 502 }
    );
  }
  return (await response.json()).fields || {};
}
async function optionalDocumentData(env, token, path) {
  const response = await fetch(firestoreUrl(env) + '/' + path, { headers: { Authorization: 'Bearer ' + token } });
  if (response.status === 404) return null;
  if (!response.ok) throw Object.assign(new Error('Không đọc được hồ sơ thành viên (HTTP ' + response.status + ').'), { status: 502 });
  return (await response.json()).fields || {};
}
async function commitWritesWithToken(env, token, writes) {
  const response = await fetch(firestoreUrl(env) + ':commit', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ writes })
  });
  if (response.ok) return { ok: true, status: response.status, detail: '' };
  let detail = '';
  try {
    detail = (await response.text()).slice(0, 400);
  } catch {}
  return { ok: false, status: response.status, detail };
}
async function commitWrites(env, userToken, adminToken, writes, debugContext = null) {
  if (!writes.length) return;
  const primary = await commitWritesWithToken(env, userToken, writes);
  if (primary.ok) return;
  let fallback = null;
  if (primary.status === 403 && adminToken) {
    fallback = await commitWritesWithToken(env, adminToken, writes);
    if (fallback.ok) return;
  }
  const status = fallback ? fallback.status : primary.status;
  console.error('firestore_commit_failed', {
    primaryStatus: primary.status,
    primaryDetail: primary.detail,
    ...(fallback ? { fallbackStatus: fallback.status, fallbackDetail: fallback.detail } : {}),
    writeSummary: writes.map((w) => {
      if (w.delete) return 'delete:' + w.delete.split('/documents/')[1];
      const docPath = w.update?.name?.split('/documents/')[1] || 'unknown';
      return 'update:' + docPath + '[' + (w.updateMask?.fieldPaths || []).join(',') + ']';
    }),
    ...(debugContext ? { debugContext } : {})
  });
  throw Object.assign(new Error('Không thể cập nhật dữ liệu nhóm trên Firestore (HTTP ' + status + ').'), { status: 502 });
}
async function queryDocuments(env, token, collectionId, where) {
  const response = await fetch(firestoreUrl(env) + ':runQuery', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId }], ...(where ? { where } : {}) } })
  });
  if (!response.ok) throw Object.assign(new Error('Không đọc được danh sách ' + collectionId + ' từ Firebase (HTTP ' + response.status + ').'), { status: 502 });
  return (await response.json()).filter(row => row.document).map(row => ({
    id: row.document.name.split('/').pop(), fields: row.document.fields || {}
  }));
}
async function queryCollectionGroup(env, token, collectionId, where) {
  const response = await fetch(firestoreUrl(env) + ':runQuery', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId, allDescendants: true }], ...(where ? { where } : {}) } })
  });
  if (!response.ok) throw Object.assign(new Error('Không đọc được danh sách ' + collectionId + ' từ Firebase (HTTP ' + response.status + ').'), { status: 502 });
  return (await response.json()).filter(row => row.document).map(row => {
    const parts = row.document.name.split('/');
    return {
      id: parts[parts.length - 1],
      parentId: parts.length >= 3 ? parts[parts.length - 3] : '',
      fields: row.document.fields || {}
    };
  });
}
function equal(fieldPath, value) {
  return { fieldFilter: { field: { fieldPath }, op: 'EQUAL', value: { stringValue: value } } };
}
function arrayContains(fieldPath, value) {
  return { fieldFilter: { field: { fieldPath }, op: 'ARRAY_CONTAINS', value: { stringValue: value } } };
}
async function listGroupMemberDocs(env, token, groupId) {
  const baseUrl = firestoreUrl(env) + '/groups/' + encodeURIComponent(groupId) + '/members?pageSize=1000';
  const docs = [];
  let pageToken = '';
  const seenTokens = new Set();
  do {
    const url = pageToken ? baseUrl + '&pageToken=' + encodeURIComponent(pageToken) : baseUrl;
    const response = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
    if (response.status === 404) break;
    if (!response.ok) throw Object.assign(new Error('Không đọc được thành viên nhóm (HTTP ' + response.status + ').'), { status: 502 });
    const data = await response.json();
    for (const docItem of data.documents || []) {
      docs.push({
        id: docItem.name.split('/').pop(),
        fields: docItem.fields || {}
      });
    }
    const nextToken = typeof data.nextPageToken === 'string' ? data.nextPageToken : '';
    if (!nextToken || seenTokens.has(nextToken)) break;
    seenTokens.add(nextToken);
    pageToken = nextToken;
  } while (pageToken);
  return docs;
}
function userInGroup(fields, groupId) {
  if (text(fields, 'groupId') === groupId) return true;
  if (fields.memberships?.mapValue?.fields?.[groupId]) return true;
  return (fields.groupIds?.arrayValue?.values || []).some(v => v.stringValue === groupId);
}
function userGroupEntry(fields, groupId) {
  return fields.memberships?.mapValue?.fields?.[groupId]?.mapValue?.fields || null;
}
function userRoleInGroup(fields, groupId) {
  const entry = userGroupEntry(fields, groupId);
  if (entry) return text(entry, 'role', 'member');
  return text(fields, 'groupId') === groupId ? text(fields, 'role', 'member') : 'member';
}
function userJoinedAtInGroup(fields, groupId) {
  const entry = userGroupEntry(fields, groupId);
  if (entry?.joinedAt?.timestampValue) return entry.joinedAt.timestampValue;
  return text(fields, 'groupId') === groupId ? (fields.groupJoinedAt?.timestampValue || '') : '';
}
function recipientsFromDocs(memberDocs, legacyMembers) {
  const activeUids = new Set();
  const blockedUids = new Set();
  for (const m of memberDocs) {
    if (m.fields.active?.booleanValue === false) blockedUids.add(m.id);
    else activeUids.add(m.id);
  }
  for (const member of legacyMembers) {
    if (member.fields.active?.booleanValue === false) blockedUids.add(member.id);
    else if (!blockedUids.has(member.id)) activeUids.add(member.id);
  }
  return [...activeUids].filter(id => !blockedUids.has(id)).sort();
}
async function groupRecipients(env, token, groupId) {
  const [memberDocs, legacyMembers] = await Promise.all([
    listGroupMemberDocs(env, token, groupId),
    queryDocuments(env, token, 'users', equal('groupId', groupId))
  ]);
  return recipientsFromDocs(memberDocs, legacyMembers);
}
async function idempotencyKey(value) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  digest[6] = (digest[6] & 15) | 64;
  digest[8] = (digest[8] & 63) | 128;
  const hex = Array.from(digest.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
}
function buildNotificationUrl(appUrl, groupId) {
  if (!appUrl) return undefined;
  if (!groupId) return appUrl;
  try {
    const u = new URL(appUrl);
    u.searchParams.set('group', groupId);
    return u.href;
  } catch {
    return appUrl;
  }
}
async function sendPush(env, recipients, eventKey, title, message, groupId = '') {
  if (!recipients.length) return;
  if (recipients.length > 20000) throw new Error('Nhóm vượt giới hạn gửi thông báo.');
  const push = await fetch('https://api.onesignal.com/notifications', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Key ' + env.ONESIGNAL_REST_API_KEY },
    body: JSON.stringify({ app_id: env.ONESIGNAL_APP_ID, target_channel: 'push',
      idempotency_key: await idempotencyKey(env.FIREBASE_PROJECT_ID + ':' + eventKey),
      include_aliases: { external_id: recipients },
      headings: { en: title, vi: title }, contents: { en: message.slice(0, 500), vi: message.slice(0, 500) },
      url: buildNotificationUrl(env.APP_URL, groupId) })
  });
  if (!push.ok) throw Object.assign(new Error(push.status === 401 || push.status === 403
    ? 'OneSignal từ chối API key. Cần kiểm tra REST API key thuộc đúng ứng dụng.'
    : 'OneSignal từ chối yêu cầu gửi thông báo (HTTP ' + push.status + ').'), { status: 502 });
  const result = await push.json();
  if (!result.id) throw Object.assign(new Error('Chưa có thiết bị nhận push hợp lệ trong nhóm. Hãy đăng nhập và bật thông báo trên website chính thức.'), { status: 502 });

  if (result.errors) console.warn('push_partial_recipients', { eventKey });
}
async function sendPushBestEffort(env, recipients, eventKey, title, message, groupId = '') {
  if (!recipients.length) return '';
  try {
    await sendPush(env, recipients, eventKey, title, message, groupId);
    return '';
  } catch (err) {
    console.warn('push_after_commit_failed', { eventKey, message: err?.message });
    return err?.message || 'Không gửi được thông báo đẩy.';
  }
}
function buildDetachWrites(env, memberUid, uFields, groupId) {
  const root = firestoreRootPath(env);
  const deleteMemberWrite = { delete: `${root}/groups/${groupId}/members/${memberUid}` };
  if (!uFields || !userInGroup(uFields, groupId)) return [deleteMemberWrite];

  const membershipsFields = { ...(uFields.memberships?.mapValue?.fields || {}) };
  const legacyGid = text(uFields, 'groupId');
  delete membershipsFields[groupId];

  const rawGroupIds = (uFields.groupIds?.arrayValue?.values || []).map(v => v.stringValue).filter(Boolean);
  const nextGroupIds = [...new Set(rawGroupIds)].filter(id => id && id !== groupId);
  const fallbackId = nextGroupIds[0] || Object.keys(membershipsFields)[0] || '';
  const fallbackEntryFields = fallbackId ? (membershipsFields[fallbackId]?.mapValue?.fields || null) : null;

  const fields = {
    groupIds: nextGroupIds.length ? { arrayValue: { values: nextGroupIds.map(v => ({ stringValue: v })) } } : { arrayValue: {} },
    memberships: Object.keys(membershipsFields).length ? { mapValue: { fields: membershipsFields } } : { mapValue: {} },
    lastGroupId: { stringValue: groupId }
  };
  const fieldPaths = ['groupIds', 'memberships', 'lastGroupId'];

  if (legacyGid === groupId || !legacyGid) {
    fields.groupId = { stringValue: fallbackId };
    fields.groupName = { stringValue: fallbackEntryFields?.groupName?.stringValue || '' };
    fields.role = { stringValue: fallbackEntryFields?.role?.stringValue || 'member' };
    fields.groupJoinedAt = fallbackEntryFields?.joinedAt || { nullValue: null };
    fieldPaths.push('groupId', 'groupName', 'role', 'groupJoinedAt');
  }

  const userUpdateWrite = {
    update: { name: `${root}/users/${memberUid}`, fields },
    updateMask: { fieldPaths },
    currentDocument: { exists: true },
    updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }]
  };
  return [userUpdateWrite, deleteMemberWrite];
}
async function tryGetAdminToken(env) {
  if (!env.FIREBASE_SERVICE_ACCOUNT) return null;
  try {
    return await scheduledToken(env);
  } catch (err) {
    console.warn('service_account_token_unavailable', { message: err?.message });
    return null;
  }
}
async function handleServerGroupAction(env, userToken, uid, path, body) {
  if (typeof body.groupId !== 'string' || !/^[A-Za-z0-9_-]{2,24}$/.test(body.groupId)) {
    return { error: 'Mã nhóm không hợp lệ.', status: 400 };
  }
  const groupId = body.groupId;
  const adminToken = await tryGetAdminToken(env);
  const readToken = adminToken || userToken;
  const [user, group] = await Promise.all([
    documentData(env, readToken, 'users/' + encodeURIComponent(uid)),
    documentData(env, readToken, 'groups/' + encodeURIComponent(groupId))
  ]);
  const actor = text(user, 'name', 'Thành viên').slice(0, 100);
  const actorRole = userRoleInGroup(user, groupId);
  const groupName = text(group, 'name', groupId).slice(0, 80);

  if (path === '/leave-group') {
    if (user.active?.booleanValue === false || !userInGroup(user, groupId)) {
      return { error: 'Bạn không thuộc nhóm này.', status: 403 };
    }
    if (group.active?.booleanValue === false) {
      return { error: 'Nhóm đã giải tán.', status: 403 };
    }
    if (actorRole === 'leader') {
      return { error: 'Trưởng nhóm không thể rời nhóm.', status: 403 };
    }
    const recipients = (await groupRecipients(env, readToken, groupId)).filter(id => id !== uid);
    const leftKey = 'left:' + groupId + ':' + uid + ':' + (userJoinedAtInGroup(user, groupId) || Math.floor(Date.now() / 60000));
    await commitWrites(env, userToken, adminToken, buildDetachWrites(env, uid, user, groupId));
    const pushWarning = await sendPushBestEffort(
      env,
      recipients,
      leftKey,
      `[${groupName}] Thành viên rời nhóm`,
      actor + ' vừa rời khỏi nhóm ' + groupName + '.',
      groupId
    );
    return { ok: true, ...(pushWarning ? { pushWarning } : {}) };
  }

  // POST /disband-group (hỗ trợ chạy tiếp nếu lần trước bị lỗi giữa chừng)
  const isAlreadyInactive = group.active?.booleanValue === false;
  const canStartDisband = !isAlreadyInactive && user.active?.booleanValue !== false && userInGroup(user, groupId) && actorRole === 'leader';
  const canResumeDisband = isAlreadyInactive && user.active?.booleanValue !== false && text(group, 'createdBy') === uid;
  if (!canStartDisband && !canResumeDisband) {
    return { error: 'Chỉ trưởng nhóm mới có thể giải tán nhóm.', status: 403 };
  }

  const root = firestoreRootPath(env);
  const groupDeactivateWrite = {
    update: { name: `${root}/groups/${groupId}`, fields: { active: { booleanValue: false } } },
    updateMask: { fieldPaths: ['active'] },
    currentDocument: { exists: true }
  };

  let memberDocs = [];
  let legacyUsers = [];
  let multiUsers = [];
  try {
    [memberDocs, legacyUsers, multiUsers] = await Promise.all([
      listGroupMemberDocs(env, readToken, groupId),
      queryDocuments(env, readToken, 'users', equal('groupId', groupId)),
      adminToken ? queryDocuments(env, adminToken, 'users', arrayContains('groupIds', groupId)) : Promise.resolve([])
    ]);
  } catch (err) {
    if (isAlreadyInactive && !adminToken) {
      return {
        error: 'Nhóm đã ngừng hoạt động nhưng chưa thể kiểm tra và gỡ hết thành viên còn lại (cần cấu hình FIREBASE_SERVICE_ACCOUNT có quyền đọc).',
        status: 503
      };
    }
    throw err;
  }
  const recipients = recipientsFromDocs(memberDocs, legacyUsers).filter(id => id !== uid);

  const prefetchedUsers = new Map();
  const uidSet = new Set();
  for (const d of memberDocs) uidSet.add(d.id);
  for (const d of legacyUsers) {
    uidSet.add(d.id);
    prefetchedUsers.set(d.id, d.fields || {});
  }
  for (const d of multiUsers) {
    uidSet.add(d.id);
    prefetchedUsers.set(d.id, d.fields || {});
  }
  if (userInGroup(user, groupId)) {
    uidSet.add(uid);
    prefetchedUsers.set(uid, user);
  }

  const detachWritesFor = async (memberUid) => {
    let uFields = prefetchedUsers.has(memberUid) ? prefetchedUsers.get(memberUid) : undefined;
    if (uFields === undefined) {
      uFields = memberUid === uid
        ? user
        : await optionalDocumentData(env, readToken, 'users/' + encodeURIComponent(memberUid));
    }
    return buildDetachWrites(env, memberUid, uFields, groupId);
  };

  const others = [...uidSet].filter(id => id !== uid);
  const totalDetached = others.length + (uidSet.has(uid) ? 1 : 0);
  const debugContext = {
    isAlreadyInactive,
    actorRole,
    othersCount: others.length,
    hasSelf: uidSet.has(uid),
    userGroupId: text(user, 'groupId'),
    userGroupIds: (user.groupIds?.arrayValue?.values || []).map(v => v.stringValue),
    userMembershipKeys: Object.keys(user.memberships?.mapValue?.fields || {}),
    userRole: text(user, 'role'),
    userActive: user.active?.booleanValue,
    userColor: text(user, 'color'),
    groupActive: group.active?.booleanValue,
    groupColor: text(group, 'color'),
    groupIconLen: text(group, 'icon').length,
    groupAvatarLen: text(group, 'avatarUrl').length
  };

  // 1. Gỡ toàn bộ thành viên khác trước khi đặt active = false để leaderOf(groupId) còn hiệu lực
  for (let i = 0; i < others.length; i += 150) {
    const chunk = others.slice(i, i + 150);
    const writes = [];
    for (const memberUid of chunk) {
      writes.push(...(await detachWritesFor(memberUid)));
    }
    await commitWrites(env, userToken, adminToken, writes, { ...debugContext, step: 'detach-others' });
  }

  // 2. Đặt nhóm active = false trong khi leader vẫn còn quyền leaderOf(groupId)
  if (!isAlreadyInactive) {
    await commitWrites(env, userToken, adminToken, [groupDeactivateWrite], { ...debugContext, step: 'deactivate-group' });
  }

  // 3. Sau khi nhóm đã inactive, leader tự gỡ mình (khớp validSelfMultiGroupChange vì !groupActive(gid))
  if (uidSet.has(uid)) {
    const selfWrites = await detachWritesFor(uid);
    await commitWrites(env, userToken, adminToken, selfWrites, { ...debugContext, step: 'detach-leader' });
  }

  const pushWarning = await sendPushBestEffort(
    env,
    recipients,
    'disbanded:' + groupId,
    `[${groupName}] Nhóm đã giải tán`,
    actor + ' đã giải tán nhóm ' + groupName + '.',
    groupId
  );
  return { ok: true, detachedCount: totalDetached, ...(pushWarning ? { pushWarning } : {}) };
}
function text(fields, key, fallback = '') { return fields[key]?.stringValue || fallback; }
function displayDate(date) { return date.split('-').reverse().join('/'); }
function recent(timestamp) {
  const age = Date.now() - Date.parse(timestamp || '');
  return Number.isFinite(age) && age >= -60000 && age <= 10 * 60000;
}
async function notifyEvent(env, token, uid, path, body) {
  const user = await documentData(env, token, 'users/' + encodeURIComponent(uid));
  const isApptEvent = path === '/notify-new' || path === '/notify-cancelled';
  let appt = null;
  if (isApptEvent) {
    if (typeof body.appointmentId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.appointmentId)) return { error: 'Mã lịch không hợp lệ.', status: 400 };
    appt = await documentData(env, token, 'appointments/' + body.appointmentId);
  }
  if (!isApptEvent && body.groupId !== undefined && (typeof body.groupId !== 'string' || !/^[A-Za-z0-9_-]{2,24}$/.test(body.groupId))) {
    return { error: 'Mã nhóm không hợp lệ.', status: 400 };
  }
  const reqGroupId = typeof body.groupId === 'string' ? body.groupId : '';
  const groupId = isApptEvent ? text(appt, 'groupId') : (reqGroupId || text(user, 'groupId'));
  if (user.active?.booleanValue === false || !groupId || !userInGroup(user, groupId)) return { error: 'Không có quyền gửi thông báo.', status: 403 };
  const group = await documentData(env, token, 'groups/' + encodeURIComponent(groupId));
  if (group.active?.booleanValue === false) return { error: 'Nhóm đã giải tán.', status: 403 };
  let key, title, message;
  const actor = text(user, 'name', 'Thành viên').slice(0, 100);
  const actorRole = userRoleInGroup(user, groupId);
  const groupName = text(group, 'name', groupId).slice(0, 80);
  if (path === '/notify-joined') {
    const targetUid = body.memberId || uid;
    if (typeof targetUid !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(targetUid)) return { error: 'Mã thành viên không hợp lệ.', status: 400 };
    if (targetUid !== uid && actorRole !== 'leader') return { error: 'Không có quyền gửi thông báo.', status: 403 };
    const member = targetUid === uid ? user : await documentData(env, token, 'users/' + targetUid);
    const joinedAt = userJoinedAtInGroup(member, groupId);
    if (member.active?.booleanValue === false || !userInGroup(member, groupId) || !recent(joinedAt)) return { error: 'Không có lượt tham gia nhóm mới hợp lệ.', status: 403 };
    key = 'joined:' + groupId + ':' + targetUid + ':' + joinedAt;
    title = `[${groupName}] Thành viên mới`;
    message = text(member, 'name', 'Thành viên').slice(0, 100) + ' vừa tham gia nhóm ' + groupName + '.';
    if (targetUid === uid) {
      const allRecipients = await groupRecipients(env, token, groupId);
      const others = allRecipients.filter(id => id !== uid);
      const warnings = [];
      if (others.length) {
        const wOthers = await sendPushBestEffort(env, others, key, title, message, groupId);
        if (wOthers) warnings.push(wOthers);
      }
      if (allRecipients.includes(uid)) {
        const wSelf = await sendPushBestEffort(env, [uid], key + ':self', `[${groupName}] Đã tham gia nhóm`, `Bạn đã tham gia nhóm ${groupName}.`, groupId);
        if (wSelf) warnings.push(wSelf);
      }
      const pushWarning = [...new Set(warnings)].join(' ');
      return pushWarning ? { ok: true, pushWarning } : { ok: true };
    }
  } else if (path === '/notify-left' || path === '/notify-disbanded') {
    return { error: 'Vui lòng cập nhật ứng dụng; thao tác rời/giải tán nhóm được xử lý và gửi thông báo sau khi máy chủ xác nhận.', status: 410 };
  } else {
    const cancelled = path === '/notify-cancelled';
    const actorField = cancelled ? 'cancelledBy' : 'createdBy';
    const timestamp = appt[cancelled ? 'cancelledAt' : 'createdAt']?.timestampValue;
    if (text(appt, 'groupId') !== groupId || text(appt, actorField) !== uid
      || text(appt, 'status') !== (cancelled ? 'cancelled' : 'active') || !recent(timestamp)) return { error: 'Không có quyền gửi thông báo.', status: 403 };

    key = cancelled ? 'cancelled:' + body.appointmentId : body.appointmentId;
    title = `[${groupName}] ` + (cancelled ? 'Lịch đã hủy' : 'Có lịch đặt mới');
    message = actor + (cancelled ? ' đã hủy lịch' : ' vừa đặt lịch') + ' cho ' + text(appt, 'customerName').slice(0, 100)
      + ' · ' + displayDate(text(appt, 'date')) + ' · ' + text(appt, 'startTime') + '–' + text(appt, 'endTime');
  }
  const recipients = isApptEvent
    ? (await groupRecipients(env, token, groupId)).filter(id => id !== uid)
    : await groupRecipients(env, token, groupId);
  await sendPush(env, recipients, key, title, message, groupId);
  return { ok: true };
}

let serviceToken;
function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}
async function scheduledToken(env) {
  const account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT || '{}');
  if (!account.client_email || !account.private_key || account.project_id !== env.FIREBASE_PROJECT_ID) throw new Error('Cần cấu hình FIREBASE_SERVICE_ACCOUNT đúng project cho cron.');
  if (serviceToken?.email === account.client_email && serviceToken.expiresAt > Date.now() + 60000) return serviceToken.value;
  const now = Math.floor(Date.now() / 1000);
  const encode = value => base64url(new TextEncoder().encode(JSON.stringify(value)));
  const unsigned = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({ iss: account.client_email,
    scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const pem = account.private_key.replace(/-----[^-]+-----/g, '').replace(/\s/g, '');
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), c => c.charCodeAt(0)),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + base64url(new Uint8Array(signature)) }) });
  const result = await response.json();
  if (!response.ok || !result.access_token) throw new Error('Không xác thực được tài khoản dịch vụ cho cron.');
  serviceToken = { email: account.client_email, value: result.access_token, expiresAt: Date.now() + result.expires_in * 1000 };
  return result.access_token;
}
export function datesForMorning(scheduledTime) {
  const today = new Date(scheduledTime + 7 * 3600000).toISOString().slice(0, 10);
  const ahead = new Date(Date.parse(today + 'T00:00:00Z') + 2 * 86400000).toISOString().slice(0, 10);
  return { today, ahead };
}
export async function sendMorningNotifications(env, token, scheduledTime) {
  const { ahead } = datesForMorning(scheduledTime);
  const appointments = await queryDocuments(env, token, 'appointments', equal('date', ahead));
  const activeAhead = appointments.filter(a => text(a.fields, 'status') === 'active');
  if (!activeAhead.length) return;

  const [groups, allMemberDocs, allUsers] = await Promise.all([
    queryDocuments(env, token, 'groups'),
    queryCollectionGroup(env, token, 'members'),
    queryDocuments(env, token, 'users')
  ]);
  const membersByGroup = new Map();
  for (const m of allMemberDocs) {
    if (!m.parentId) continue;
    if (!membersByGroup.has(m.parentId)) membersByGroup.set(m.parentId, []);
    membersByGroup.get(m.parentId).push(m);
  }
  const legacyByGroup = new Map();
  for (const u of allUsers) {
    const gid = text(u.fields, 'groupId');
    if (!gid) continue;
    if (!legacyByGroup.has(gid)) legacyByGroup.set(gid, []);
    legacyByGroup.get(gid).push(u);
  }

  const failures = [];
  for (const group of groups) {
    if (group.fields.active?.booleanValue === false) continue;
    const groupAppts = activeAhead
      .filter(a => text(a.fields, 'groupId') === group.id)
      .sort((a, b) => text(a.fields, 'startTime').localeCompare(text(b.fields, 'startTime')) || a.id.localeCompare(b.id));
    if (!groupAppts.length) continue;

    try {
      const recipients = recipientsFromDocs(
        membersByGroup.get(group.id) || [],
        legacyByGroup.get(group.id) || []
      );
      if (!recipients.length) continue;
      const groupName = text(group.fields, 'name', 'Nhóm').slice(0, 100);
      for (const a of groupAppts) {
        try {
          await sendPush(env, recipients, 'two-days:' + a.id + ':' + ahead, `[${groupName}] Nhắc lịch trước 2 ngày`,
            displayDate(ahead) + ' · ' + text(a.fields, 'startTime') + '–' + text(a.fields, 'endTime')
            + ' · Khách: ' + text(a.fields, 'customerName').slice(0, 100) + ' · ' + groupName, group.id);
        } catch { failures.push(group.id + ':two-days:' + a.id); }
      }
    } catch { failures.push(group.id + ':data'); }
  }
  if (failures.length) throw new Error('Một số thông báo chưa gửi được: ' + failures.join(', '));
}
export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil((async () => {
      if (!env.ONESIGNAL_APP_ID || !env.ONESIGNAL_REST_API_KEY) throw new Error('Chưa cấu hình OneSignal cho cron.');
      await sendMorningNotifications(env, await scheduledToken(env), controller.scheduledTime);
    })());
  },
  async fetch(request, env) {
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim());
    const origin = request.headers.get('Origin');
    const headers = { Vary: 'Origin', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
    if (!origin || !allowed.includes(origin)) return reply({ error: 'Origin không được phép.' }, 403, headers);
    headers['Access-Control-Allow-Origin'] = origin;
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    const path = new URL(request.url).pathname;
    if (request.method !== 'POST' || !['/notify-new', '/notify-cancelled', '/notify-joined', '/notify-left', '/notify-disbanded', '/leave-group', '/disband-group'].includes(path)) return reply({ error: 'Not found' }, 404, headers);
    if (!env.FIREBASE_PROJECT_ID || !env.FIREBASE_WEB_API_KEY || !env.ONESIGNAL_APP_ID || !env.ONESIGNAL_REST_API_KEY || !env.PUSH_RATE_LIMITER) return reply({ error: 'Worker chưa cấu hình đầy đủ.' }, 503, headers);
    try {
      const bearer = request.headers.get('Authorization') || '';
      if (!bearer.startsWith('Bearer ')) return reply({ error: 'Cần đăng nhập.' }, 401, headers);
      const token = bearer.slice(7);
      const lookup = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(env.FIREBASE_WEB_API_KEY), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: token })
      });
      const identity = await lookup.json();
      const account = identity.users?.[0];
      if (!lookup.ok || !account?.localId || account.disabled) return reply({ error: 'Phiên đăng nhập không hợp lệ.' }, 401, headers);
      const { success } = await env.PUSH_RATE_LIMITER.limit({ key: account.localId });
      if (!success) return reply({ error: 'Gửi quá nhiều thông báo. Vui lòng thử lại sau.' }, 429, headers);
      const raw = await request.text();
      if (raw.length > 1024) return reply({ error: 'Yêu cầu quá dài.' }, 413, headers);
      let body;
      try { body = JSON.parse(raw); } catch { return reply({ error: 'JSON không hợp lệ.' }, 400, headers); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return reply({ error: 'JSON không hợp lệ.' }, 400, headers);
      const result = (path === '/leave-group' || path === '/disband-group')
        ? await handleServerGroupAction(env, token, account.localId, path, body)
        : await notifyEvent(env, token, account.localId, path, body);
      return reply(result, result.status || 200, headers);
    } catch (error) {
      console.error('push_event_failed', { route: path, status: error.status || 502, message: error.message });
      return reply({ error: error.status ? error.message : 'Không thể gửi thông báo.' }, error.status || 502, headers);
    }
  }
};
