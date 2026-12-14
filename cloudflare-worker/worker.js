
function reply(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}
function firestoreUrl(env) {
  return 'https://firestore.googleapis.com/v1/projects/' + env.FIREBASE_PROJECT_ID + '/databases/(default)/documents';
}
async function documentData(env, token, path) {
  const response = await fetch(firestoreUrl(env) + '/' + path, { headers: { Authorization: 'Bearer ' + token } });
  if (!response.ok) throw Object.assign(new Error('Không có quyền đọc dữ liệu.'), { status: response.status === 404 ? 404 : 403 });
  return (await response.json()).fields || {};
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
function equal(fieldPath, value) {
  return { fieldFilter: { field: { fieldPath }, op: 'EQUAL', value: { stringValue: value } } };
}
async function groupRecipients(env, token, groupId) {
  const members = await queryDocuments(env, token, 'users', equal('groupId', groupId));
  return members.filter(member => member.fields.active?.booleanValue !== false).map(member => member.id).sort();
}
async function idempotencyKey(value) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  digest[6] = (digest[6] & 15) | 64;
  digest[8] = (digest[8] & 63) | 128;
  const hex = Array.from(digest.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
}
async function sendPush(env, recipients, eventKey, title, message) {
  if (!recipients.length) return;
  if (recipients.length > 20000) throw new Error('Nhóm vượt giới hạn gửi thông báo.');
  const push = await fetch('https://api.onesignal.com/notifications', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Key ' + env.ONESIGNAL_REST_API_KEY },
    body: JSON.stringify({ app_id: env.ONESIGNAL_APP_ID, target_channel: 'push',
      idempotency_key: await idempotencyKey(env.FIREBASE_PROJECT_ID + ':' + eventKey),
      include_aliases: { external_id: recipients },
      headings: { en: title, vi: title }, contents: { en: message.slice(0, 500), vi: message.slice(0, 500) },
      url: env.APP_URL || undefined })
  });
  if (!push.ok) throw Object.assign(new Error(push.status === 401 || push.status === 403
    ? 'OneSignal từ chối API key. Cần kiểm tra REST API key thuộc đúng ứng dụng.'
    : 'OneSignal từ chối yêu cầu gửi thông báo (HTTP ' + push.status + ').'), { status: 502 });
  const result = await push.json();
  if (!result.id) throw Object.assign(new Error('Chưa có thiết bị nhận push hợp lệ trong nhóm. Hãy đăng nhập và bật thông báo trên website chính thức.'), { status: 502 });

  if (result.errors) console.warn('push_partial_recipients', { eventKey });
}
function text(fields, key, fallback = '') { return fields[key]?.stringValue || fallback; }
function displayDate(date) { return date.split('-').reverse().join('/'); }
function recent(timestamp) {
  const age = Date.now() - Date.parse(timestamp || '');
  return Number.isFinite(age) && age >= -60000 && age <= 10 * 60000;
}
async function notifyEvent(env, token, uid, path, body) {
  const user = await documentData(env, token, 'users/' + encodeURIComponent(uid));
  const groupId = text(user, 'groupId');
  if (user.active?.booleanValue === false || !groupId) return { error: 'Không có quyền gửi thông báo.', status: 403 };
  const group = await documentData(env, token, 'groups/' + encodeURIComponent(groupId));
  if (group.active?.booleanValue === false) return { error: 'Nhóm đã giải tán.', status: 403 };
  let key, title, message;
  const actor = text(user, 'name', 'Thành viên').slice(0, 100);
  if (path === '/notify-joined') {
    const targetUid = body.memberId || uid;
    if (typeof targetUid !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(targetUid)) return { error: 'Mã thành viên không hợp lệ.', status: 400 };
    if (targetUid !== uid && text(user, 'role') !== 'leader') return { error: 'Không có quyền gửi thông báo.', status: 403 };
    const member = targetUid === uid ? user : await documentData(env, token, 'users/' + targetUid);
    const joinedAt = member.groupJoinedAt?.timestampValue;
    if (member.active?.booleanValue === false || text(member, 'groupId') !== groupId || !recent(joinedAt)) return { error: 'Không có lượt tham gia nhóm mới hợp lệ.', status: 403 };
    key = 'joined:' + groupId + ':' + targetUid + ':' + joinedAt;
    title = 'Thành viên mới';
    message = text(member, 'name', 'Thành viên').slice(0, 100) + ' vừa tham gia nhóm ' + text(group, 'name', groupId) + '.';
  } else if (path === '/notify-left') {
    if (text(user, 'role') === 'leader') return { error: 'Trưởng nhóm không thể rời nhóm.', status: 403 };
    const recipients = (await groupRecipients(env, token, groupId)).filter(id => id !== uid);
    const leftKey = 'left:' + groupId + ':' + uid + ':' + (user.groupJoinedAt?.timestampValue || Math.floor(Date.now() / 60000));
    title = 'Thành viên rời nhóm';
    message = actor + ' vừa rời khỏi nhóm ' + text(group, 'name', groupId) + '.';
    await sendPush(env, recipients, leftKey, title, message);
    return { ok: true };
  } else if (path === '/notify-disbanded') {
    if (text(user, 'role') !== 'leader') return { error: 'Chỉ trưởng nhóm mới có thể giải tán nhóm.', status: 403 };
    const recipients = (await groupRecipients(env, token, groupId)).filter(id => id !== uid);
    const disbandKey = 'disbanded:' + groupId + ':' + Math.floor(Date.now() / 60000);
    title = 'Nhóm đã giải tán';
    message = actor + ' đã giải tán nhóm ' + text(group, 'name', groupId) + '.';
    await sendPush(env, recipients, disbandKey, title, message);
    return { ok: true };
  } else {
    if (typeof body.appointmentId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.appointmentId)) return { error: 'Mã lịch không hợp lệ.', status: 400 };
    const appt = await documentData(env, token, 'appointments/' + body.appointmentId);
    const cancelled = path === '/notify-cancelled';
    const actorField = cancelled ? 'cancelledBy' : 'createdBy';
    const timestamp = appt[cancelled ? 'cancelledAt' : 'createdAt']?.timestampValue;
    if (text(appt, 'groupId') !== groupId || text(appt, actorField) !== uid
      || text(appt, 'status') !== (cancelled ? 'cancelled' : 'active') || !recent(timestamp)) return { error: 'Không có quyền gửi thông báo.', status: 403 };

    key = cancelled ? 'cancelled:' + body.appointmentId : body.appointmentId;
    title = cancelled ? 'Lịch đã hủy' : 'Có lịch đặt mới';
    message = actor + (cancelled ? ' đã hủy lịch' : ' vừa đặt lịch') + ' cho ' + text(appt, 'customerName').slice(0, 100)
      + ' · ' + displayDate(text(appt, 'date')) + ' · ' + text(appt, 'startTime') + '–' + text(appt, 'endTime');
  }
  await sendPush(env, await groupRecipients(env, token, groupId), key, title, message);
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
  const { today, ahead } = datesForMorning(scheduledTime);
  const appointments = await queryDocuments(env, token, 'appointments', {
    fieldFilter: { field: { fieldPath: 'date' }, op: 'IN', value: { arrayValue: { values: [{ stringValue: today }, { stringValue: ahead }] } } }
  });
  const groups = await queryDocuments(env, token, 'groups');
  const failures = [];
  for (const group of groups) {
    if (group.fields.active?.booleanValue === false) continue;
    try {
      const recipients = await groupRecipients(env, token, group.id);
      if (!recipients.length) continue;
      const active = appointments.filter(a => text(a.fields, 'groupId') === group.id && text(a.fields, 'status') === 'active')
        .sort((a, b) => text(a.fields, 'startTime').localeCompare(text(b.fields, 'startTime')) || a.id.localeCompare(b.id));
      const current = active.filter(a => text(a.fields, 'date') === today);
      const groupName = text(group.fields, 'name', 'Nhóm').slice(0, 100);
      const summary = current.length ? groupName + ' có ' + current.length + ' lịch hôm nay. '
        + current.slice(0, 3).map(a => text(a.fields, 'startTime') + ' · ' + text(a.fields, 'customerName').slice(0, 60)).join('; ')
        : groupName + ' chưa có lịch hôm nay.';

      try {
        await sendPush(env, recipients, 'morning:' + group.id + ':' + today, 'Lịch hôm nay · ' + displayDate(today), summary);
      } catch { failures.push(group.id + ':morning'); }
      for (const a of active.filter(a => text(a.fields, 'date') === ahead)) {
        try {
          await sendPush(env, recipients, 'two-days:' + a.id + ':' + ahead, 'Nhắc lịch trước 2 ngày',
            displayDate(ahead) + ' · ' + text(a.fields, 'startTime') + '–' + text(a.fields, 'endTime')
            + ' · Khách: ' + text(a.fields, 'customerName').slice(0, 100) + ' · ' + groupName);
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
    if (request.method !== 'POST' || !['/notify-new', '/notify-cancelled', '/notify-joined', '/notify-left', '/notify-disbanded'].includes(path)) return reply({ error: 'Not found' }, 404, headers);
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
      const result = await notifyEvent(env, token, account.localId, path, body);
      return reply(result, result.status || 200, headers);
    } catch (error) {
      console.error('push_event_failed', { route: path, status: error.status || 502, message: error.message });
      return reply({ error: error.status ? error.message : 'Không thể gửi thông báo.' }, error.status || 502, headers);
    }
  }
};
