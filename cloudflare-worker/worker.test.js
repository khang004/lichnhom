import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import worker, { datesForMorning, sendMorningNotifications } from './worker.js';

const str = stringValue => ({ stringValue });
const bool = booleanValue => ({ booleanValue });
const stamp = timestampValue => ({ timestampValue });
const fresh = () => stamp(new Date().toISOString());
const doc = (id, fields) => ({ document: { name: 'projects/test/databases/(default)/documents/' + id, fields } });
const env = {
  FIREBASE_PROJECT_ID: 'test', FIREBASE_WEB_API_KEY: 'web-key', ONESIGNAL_APP_ID: 'app',
  ONESIGNAL_REST_API_KEY: 'secret', ALLOWED_ORIGINS: 'https://app.example', APP_URL: 'https://app.example/',
  PUSH_RATE_LIMITER: { limit: async () => ({ success: true }) }
};
const user = { name: str('Khang'), active: bool(true), groupId: str('G1'), role: str('member'), groupJoinedAt: fresh() };
const appointment = { groupId: str('G1'), status: str('active'), createdBy: str('u1'), createdAt: fresh(),
  customerName: str('Khách A'), date: str('2026-12-16'), startTime: str('08:00'), endTime: str('09:00') };
function request(path, body = { appointmentId: 'a1' }, origin = 'https://app.example') {
  return new Request('https://worker.example' + path, { method: 'POST', headers: {
    Origin: origin, Authorization: 'Bearer firebase-token', 'Content-Type': 'application/json'
  }, body: JSON.stringify(body) });
}
function setup(t, options = {}) {
  const pushes = [];
  const commits = [];
  const commitAuths = [];
  const queryAuths = [];
  pushes.commits = commits;
  pushes.commitAuths = commitAuths;
  pushes.queryAuths = queryAuths;
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : {};
    if (String(url).includes('accounts:lookup')) return Response.json({ users: [{ localId: 'u1' }] });
    if (String(url).endsWith('/users/u1')) return Response.json({ fields: options.user || user });
    if (String(url).endsWith('/users/u2')) return Response.json({ fields: options.member || { ...user, name: str('Lan') } });
    if (String(url).endsWith('/groups/G1')) return Response.json({ fields: { name: str('Makeup'), active: bool(!options.disbanded), createdBy: str(options.createdBy || 'u1') } });
    if (String(url).endsWith('/groups/G2')) return Response.json({ fields: { name: str('Nhom Tiec'), active: bool(true), createdBy: str('u1') } });
    if (String(url).includes('/members?pageSize=')) {
      const gid = decodeURIComponent(String(url).split('/groups/')[1].split('/members')[0]);
      if (options.subcollectionMembers?.[gid]) {
        return Response.json({ documents: options.subcollectionMembers[gid] });
      }
      return Response.json({ documents: [] });
    }
    if (String(url).endsWith('/appointments/a1')) return Response.json({ fields: options.appointment || appointment });
    if (String(url).endsWith('/appointments/a2')) return Response.json({ fields: options.appointment2 || { ...appointment, groupId: str('G2') } });
    if (String(url).endsWith(':commit')) {
      const auth = init.headers?.Authorization || '';
      commits.push(body);
      commitAuths.push(auth);
      if (options.commitAuthHandler) {
        const res = options.commitAuthHandler(auth, body);
        if (res) return res;
      }
      if (options.commitFailure) {
        return Response.json({ error: { message: 'Commit failed' } }, { status: 500 });
      }
      return Response.json({ writeResults: (body.writes || []).map(() => ({})) });
    }
    if (String(url).endsWith(':runQuery')) {
      const collection = body.structuredQuery.from[0].collectionId;
      queryAuths.push({ collection, op: body.structuredQuery.where?.fieldFilter?.op || '', auth: init.headers?.Authorization || '' });
      if (collection === 'users') {
        if (body.structuredQuery.where?.fieldFilter?.op === 'ARRAY_CONTAINS') {
          return Response.json(options.multiUsers || []);
        }
        if (options.legacyUsers) {
          return Response.json(options.legacyUsers);
        }
        const group = body.structuredQuery.where.fieldFilter.value.stringValue;
        return Response.json([doc('users/' + group + '-member', { active: bool(true) }), doc('users/disabled', { active: bool(false) })]);
      }
      if (collection === 'groups') return Response.json(options.groups || [doc('groups/G1', { name: str('Makeup'), active: bool(true) })]);
      if (collection === 'appointments') {
        assert.deepEqual(body.structuredQuery.where.fieldFilter.value.arrayValue.values.map(v => v.stringValue), ['2026-12-14', '2026-12-16']);
        return Response.json(options.appointments || []);
      }
    }
    if (String(url).includes('api.onesignal.com')) {
      pushes.push(body);
      if (options.pushFailure) return Response.json({ errors: ['failure'] }, { status: 500 });
      if (options.noDevice) return Response.json({ id: '', errors: ['No subscriptions'] });
      if (options.partial) return Response.json({ id: 'push-id', errors: { invalid_aliases: { external_id: ['old-member'] } } });
      if (options.badKey) return Response.json({ errors: ['Unauthorized'] }, { status: 401 });
      return Response.json({ id: 'push-id' });
    }
    throw new Error('Unexpected fetch: ' + url);
  });
  return pushes;
}
test('6h VN uses the next UTC calendar day and handles year/leap boundaries', () => {
  assert.deepEqual(datesForMorning(Date.parse('2026-12-13T23:00:00Z')), { today: '2026-12-14', ahead: '2026-12-16' });
  assert.deepEqual(datesForMorning(Date.parse('2026-12-31T23:00:00Z')), { today: '2027-01-01', ahead: '2027-01-03' });
  assert.deepEqual(datesForMorning(Date.parse('2028-02-27T23:00:00Z')), { today: '2028-02-28', ahead: '2028-03-01' });
});
test('new appointment resolves actor and current active recipients from Firestore; retries have the same key', async t => {
  const pushes = setup(t);
  for (let i = 0; i < 2; i++) assert.equal((await worker.fetch(request('/notify-new', { appointmentId: 'a1', groupId: 'ATTACK', title: 'forged' }), env)).status, 200);
  assert.deepEqual(pushes[0].include_aliases.external_id, ['G1-member']);
  assert.match(pushes[0].contents.vi, /Khang vừa đặt lịch/);
  assert.equal(pushes[0].idempotency_key, pushes[1].idempotency_key);
  assert.match(pushes[0].idempotency_key, /^[a-f0-9-]{36}$/);
});
test('cancellation requires the actual cancelling actor and a cancelled document', async t => {
  const pushes = setup(t, { appointment: { ...appointment, status: str('cancelled'), cancelledBy: str('u1'), cancelledAt: fresh() } });
  assert.equal((await worker.fetch(request('/notify-cancelled'), env)).status, 200);
  assert.match(pushes[0].contents.vi, /Khang đã hủy lịch/);
});
test('cannot announce someone else cancelling or a different group appointment', async t => {
  const pushes = setup(t, { appointment: { ...appointment, groupId: str('G2'), cancelledBy: str('u2'), status: str('cancelled'), cancelledAt: fresh() } });
  assert.equal((await worker.fetch(request('/notify-cancelled'), env)).status, 403);
  assert.equal(pushes.length, 0);
});
test('joining uses the protected membership timestamp; profile changes cannot create a new event key', async t => {
  const pushes = setup(t);
  assert.equal((await worker.fetch(request('/notify-joined', {}), env)).status, 200);
  assert.equal((await worker.fetch(request('/notify-joined', {}), env)).status, 200);
  assert.equal(pushes[0].idempotency_key, pushes[1].idempotency_key);
  assert.match(pushes[0].contents.vi, /Khang vừa tham gia nhóm Makeup/);
});
test('self-join sends "Bạn đã tham gia nhóm" to self and member name to others', async t => {
  const pushes = setup(t, {
    subcollectionMembers: {
      G1: [{ name: 'projects/test/databases/(default)/documents/groups/G1/members/u1', fields: { active: bool(true) } }]
    }
  });
  assert.equal((await worker.fetch(request('/notify-joined', {}), env)).status, 200);
  assert.equal(pushes.length, 2);
  assert.deepEqual(pushes[0].include_aliases.external_id, ['G1-member']);
  assert.match(pushes[0].contents.vi, /Khang vừa tham gia nhóm Makeup/);
  assert.deepEqual(pushes[1].include_aliases.external_id, ['u1']);
  assert.match(pushes[1].contents.vi, /Bạn đã tham gia nhóm Makeup/);
});
test('ordinary members cannot announce another member joining', async t => {
  const pushes = setup(t);
  assert.equal((await worker.fetch(request('/notify-joined', { memberId: 'u2' }), env)).status, 403);
  assert.equal(pushes.length, 0);
});
test('leader can announce the new account they added to their own group', async t => {
  const pushes = setup(t, { user: { ...user, role: str('leader') } });
  assert.equal((await worker.fetch(request('/notify-joined', { memberId: 'u2' }), env)).status, 200);
  assert.match(pushes[0].contents.vi, /Lan vừa tham gia/);
});
test('stale membership cannot send pushes', async t => {
  const pushes = setup(t, { user: { ...user, groupJoinedAt: stamp('2000-01-01T00:00:00Z') } });
  assert.equal((await worker.fetch(request('/notify-joined', {}), env)).status, 403);
  assert.equal(pushes.length, 0);
});
test('a disbanded group cannot send pushes', async t => {
  const pushes = setup(t, { disbanded: true });
  assert.equal((await worker.fetch(request('/notify-new'), env)).status, 403);
  assert.equal(pushes.length, 0);
});
test('rate limiting and origin checks stop requests before sending', async t => {
  const pushes = setup(t);
  const blocked = { ...env, PUSH_RATE_LIMITER: { limit: async () => ({ success: false }) } };
  assert.equal((await worker.fetch(request('/notify-new'), blocked)).status, 429);
  assert.equal((await worker.fetch(request('/notify-new', {}, 'https://other.example'), env)).status, 403);
  assert.equal(pushes.length, 0);
});
test('a provider response without delivery targets is reported as failure', async t => {
  setup(t, { noDevice: true });
  assert.equal((await worker.fetch(request('/notify-new'), env)).status, 502);
});
test('the client sees the reason when no device is subscribed', async t => {
  setup(t, { noDevice: true });
  const response = await worker.fetch(request('/notify-new'), env);
  assert.match((await response.json()).error, /Chưa có thiết bị/);
});
test('partial recipient errors do not discard an accepted OneSignal notification', async t => {
  setup(t, { partial: true });
  assert.equal((await worker.fetch(request('/notify-new'), env)).status, 200);
});
test('a rejected OneSignal API key is identified without exposing its value', async t => {
  setup(t, { badKey: true });
  const response = await worker.fetch(request('/notify-new'), env);
  const message = (await response.json()).error;
  assert.match(message, /OneSignal từ chối API key/);
  assert.doesNotMatch(message, /secret/);
});
test('6h digest and two-day reminders are isolated per group; cancelled appointments excluded', async t => {
  const pushes = setup(t, {
    groups: [doc('groups/G1', { active: bool(true) }), doc('groups/G2', { active: bool(true) }), doc('groups/G3', { active: bool(false) })],
    appointments: [
      doc('appointments/today', { ...appointment, date: str('2026-12-14') }),
      doc('appointments/ahead', appointment),
      doc('appointments/cancelled', { ...appointment, status: str('cancelled') }),
      doc('appointments/other', { ...appointment, groupId: str('G2'), date: str('2026-12-14'), customerName: str('Khách B') })
    ]
  });
  const time = Date.parse('2026-12-13T23:00:00Z');
  await sendMorningNotifications(env, 'admin-token', time);
  assert.equal(pushes.length, 3);
  assert.match(pushes[0].contents.vi, /1 lịch hôm nay/);
  assert.match(pushes[1].headings.vi, /trước 2 ngày/);
  assert.deepEqual(pushes[1].include_aliases.external_id, ['G1-member']);
  assert.deepEqual(pushes[2].include_aliases.external_id, ['G2-member']);
  assert.doesNotMatch(pushes[2].contents.vi, /Khách A/);
  await sendMorningNotifications(env, 'admin-token', time);
  assert.deepEqual(pushes.slice(0, 3).map(p => p.idempotency_key), pushes.slice(3).map(p => p.idempotency_key));
  assert.notEqual(pushes[0].idempotency_key, pushes[1].idempotency_key);
});
test('daily digest is still sent when a group has no appointments', async t => {
  const pushes = setup(t);
  await sendMorningNotifications(env, 'admin-token', Date.parse('2026-12-13T23:00:00Z'));
  assert.equal(pushes.length, 1);
  assert.match(pushes[0].contents.vi, /chưa có lịch hôm nay/);
});
test('a failed push does not prevent attempting other groups or the two-day reminders', async t => {
  const pushes = setup(t, { pushFailure: true, appointments: [doc('appointments/ahead', appointment)],
    groups: [doc('groups/G1', {}), doc('groups/G2', {})] });
  await assert.rejects(sendMorningNotifications(env, 'admin-token', Date.parse('2026-12-13T23:00:00Z')), /chưa gửi được/);
  assert.equal(pushes.length, 3);
});
test('cron requires service account credentials and propagates setup failure', async () => {
  let pending;
  await worker.scheduled({ scheduledTime: Date.now() }, env, { waitUntil: p => { pending = p; } });
  await assert.rejects(pending, /FIREBASE_SERVICE_ACCOUNT/);
});

test('cron signs a valid service-account JWT and uses the access token for Firestore', async t => {
  const pushes = setup(t);
  const firestoreFetch = globalThis.fetch;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const account = { project_id: 'test', client_email: 'cron@test.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  let oauthCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      oauthCalls++;
      const params = new URLSearchParams(init.body);
      assert.equal(params.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
      const parts = params.get('assertion').split('.');
      const claims = JSON.parse(Buffer.from(parts[1], 'base64url'));
      assert.equal(claims.iss, account.client_email);
      assert.equal(claims.scope, 'https://www.googleapis.com/auth/datastore');
      assert.equal(claims.exp - claims.iat, 3600);
      assert.equal(verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), publicKey, Buffer.from(parts[2], 'base64url')), true);
      return Response.json({ access_token: 'cron-access-token', expires_in: 3600 });
    }
    if (String(url).includes('firestore.googleapis.com')) assert.equal(init.headers.Authorization, 'Bearer cron-access-token');
    return firestoreFetch(url, init);
  });
  const cronEnv = { ...env, FIREBASE_SERVICE_ACCOUNT: JSON.stringify(account) };
  for (let i = 0; i < 2; i++) {
    let pending;
    await worker.scheduled({ scheduledTime: Date.parse('2026-12-13T23:00:00Z') }, cronEnv, { waitUntil: p => { pending = p; } });
    await pending;
  }
  assert.equal(oauthCalls, 1);
  assert.equal(pushes.length, 2);
  assert.equal(pushes[0].idempotency_key, pushes[1].idempotency_key);
});
test('multi-group user sends and receives push notifications for secondary memberships with group prefix & URL', async t => {
  const multiUser = {
    name: str('Khang'), active: bool(true), groupId: str('G1'), role: str('leader'), groupJoinedAt: stamp('2000-01-01T00:00:00Z'),
    groupIds: { arrayValue: { values: [str('G1'), str('G2')] } },
    memberships: {
      mapValue: {
        fields: {
          G1: { mapValue: { fields: { role: str('leader'), joinedAt: stamp('2000-01-01T00:00:00Z') } } },
          G2: { mapValue: { fields: { role: str('member'), joinedAt: fresh() } } }
        }
      }
    }
  };
  const pushes = setup(t, {
    user: multiUser,
    subcollectionMembers: {
      G2: [
        { name: 'projects/test/databases/(default)/documents/groups/G2/members/u1', fields: { active: bool(true) } },
        { name: 'projects/test/databases/(default)/documents/groups/G2/members/u3', fields: { active: bool(true) } },
        { name: 'projects/test/databases/(default)/documents/groups/G2/members/lockedInG2', fields: { active: bool(false) } }
      ]
    }
  });
  const res = await worker.fetch(request('/notify-new', { appointmentId: 'a2' }), env);
  assert.equal(res.status, 200);
  assert.deepEqual(pushes[0].include_aliases.external_id, ['G2-member', 'u1', 'u3']);
  assert.match(pushes[0].headings.vi, /^\[Nhom Tiec\]/);
  assert.equal(pushes[0].url, 'https://app.example/?group=G2');
  // Member role in G2 cannot add/announce another member in G2 even though leader in G1
  const resJoinedOther = await worker.fetch(request('/notify-joined', { memberId: 'u2', groupId: 'G2' }), env);
  assert.equal(resJoinedOther.status, 403);
});

test('POST /leave-group commits Firestore detach before pushing and sends no push on commit failure', async t => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const account = {
    project_id: 'test',
    client_email: 'admin@test.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' })
  };
  const cronEnv = { ...env, FIREBASE_SERVICE_ACCOUNT: JSON.stringify(account) };

  const failPushes = setup(t, { commitFailure: true });
  const firestoreFetchFail = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'admin-token', expires_in: 3600 });
    }
    return firestoreFetchFail(url, init);
  });
  const failRes = await worker.fetch(request('/leave-group', { groupId: 'G1' }), cronEnv);
  assert.equal(failRes.status, 502);
  assert.equal(failPushes.length, 0);

  const okPushes = setup(t, { noDevice: true });
  const firestoreFetchOk = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'admin-token', expires_in: 3600 });
    }
    return firestoreFetchOk(url, init);
  });
  const okRes = await worker.fetch(request('/leave-group', { groupId: 'G1' }), cronEnv);
  const okBody = await okRes.json();
  assert.equal(okRes.status, 200);
  assert.equal(okBody.ok, true);
  assert.equal(okPushes.commits.length, 1);
  assert.ok(okPushes.commits[0].writes.some(w => w.delete?.endsWith('/groups/G1/members/u1')));
  assert.equal(okPushes.length, 1);
  assert.match(okPushes[0].contents.vi, /Khang vừa rời khỏi nhóm Makeup/);
});

test('POST /disband-group marks group inactive, detaches members with leader last, supports resume, and disables legacy notify routes', async t => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const account = {
    project_id: 'test',
    client_email: 'admin@test.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' })
  };
  const cronEnv = { ...env, FIREBASE_SERVICE_ACCOUNT: JSON.stringify(account) };
  const leaderUser = {
    ...user,
    role: str('leader'),
    groupIds: { arrayValue: { values: [str('G1')] } },
    memberships: { mapValue: { fields: { G1: { mapValue: { fields: { groupName: str('Makeup'), role: str('leader') } } } } } }
  };

  // Fresh disband
  const pushes = setup(t, {
    user: leaderUser,
    subcollectionMembers: {
      G1: [
        { name: 'projects/test/databases/(default)/documents/groups/G1/members/u1', fields: { active: bool(true) } },
        { name: 'projects/test/databases/(default)/documents/groups/G1/members/m2', fields: { active: bool(true) } }
      ]
    },
    multiUsers: [doc('users/u1', leaderUser)]
  });
  const firestoreFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'admin-token', expires_in: 3600 });
    }
    if (String(url).endsWith('/users/G1-member') || String(url).endsWith('/users/disabled') || String(url).endsWith('/users/m2')) {
      return Response.json({ fields: { ...user } });
    }
    return firestoreFetch(url, init);
  });

  const res = await worker.fetch(request('/disband-group', { groupId: 'G1' }), cronEnv);
  assert.equal(res.status, 200);
  assert.equal(pushes.commits.length, 3);
  assert.deepEqual(pushes.commitAuths, ['Bearer firebase-token', 'Bearer firebase-token', 'Bearer firebase-token']);
  // 1. Non-leader members detached first
  assert.equal(pushes.commits[0].writes.some(w => w.delete?.endsWith('/members/u1')), false);
  // 2. Group deactivated next while leader is still leaderOf(G1)
  assert.equal(pushes.commits[1].writes[0].update.name, 'projects/test/databases/(default)/documents/groups/G1');
  assert.equal(pushes.commits[1].writes[0].update.fields.active.booleanValue, false);
  // 3. Leader detached last (self-detach allowed because !groupActive(G1))
  assert.ok(pushes.commits[2].writes.some(w => w.delete?.endsWith('/groups/G1/members/u1')));
  assert.equal(pushes.length, 1);
  assert.match(pushes[0].contents.vi, /Khang đã giải tán nhóm Makeup/);

  // Resume interrupted disband (already inactive, createdBy === u1)
  const resumePushes = setup(t, { disbanded: true, createdBy: 'u1', user: leaderUser });
  const firestoreFetchResume = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'admin-token', expires_in: 3600 });
    }
    if (String(url).endsWith('/users/G1-member') || String(url).endsWith('/users/disabled')) {
      return Response.json({ fields: { ...user } });
    }
    return firestoreFetchResume(url, init);
  });
  const resumeRes = await worker.fetch(request('/disband-group', { groupId: 'G1' }), cronEnv);
  assert.equal(resumeRes.status, 200);
  assert.equal(resumePushes.commits.length, 2);
  assert.ok(resumePushes.commits[1].writes.some(w => w.delete?.endsWith('/groups/G1/members/u1')));
  assert.equal(resumePushes.commits.some(c => c.writes.some(w => w.update?.name?.endsWith('/groups/G1'))), false);

  // Legacy routes refuse sending pre-commit push
  setup(t);
  const legacyLeft = await worker.fetch(request('/notify-left', { groupId: 'G1' }), env);
  assert.equal(legacyLeft.status, 410);
  const legacyDisband = await worker.fetch(request('/notify-disbanded', { groupId: 'G1' }), env);
  assert.equal(legacyDisband.status, 410);
});

test('POST /disband-group succeeds with caller firebase-token when FIREBASE_SERVICE_ACCOUNT is read-only', async t => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const account = {
    project_id: 'test',
    client_email: 'admin@test.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' })
  };
  const readOnlyCronEnv = { ...env, FIREBASE_SERVICE_ACCOUNT: JSON.stringify(account) };
  const leaderUser = {
    ...user,
    role: str('leader'),
    groupIds: { arrayValue: { values: [str('G1')] } },
    memberships: { mapValue: { fields: { G1: { mapValue: { fields: { groupName: str('Makeup'), role: str('leader') } } } } } }
  };
  const pushes = setup(t, {
    user: leaderUser,
    multiUsers: [doc('users/u1', leaderUser)],
    commitAuthHandler: (auth) => {
      if (auth === 'Bearer admin-token') {
        return Response.json({ error: { status: 'PERMISSION_DENIED', message: 'Read-only service account' } }, { status: 403 });
      }
      return null;
    }
  });
  const firestoreFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'admin-token', expires_in: 3600 });
    }
    if (String(url).endsWith('/users/G1-member') || String(url).endsWith('/users/disabled')) {
      return Response.json({ fields: { ...user } });
    }
    return firestoreFetch(url, init);
  });

  const res = await worker.fetch(request('/disband-group', { groupId: 'G1' }), readOnlyCronEnv);
  assert.equal(res.status, 200);
  assert.deepEqual(pushes.commitAuths, ['Bearer firebase-token', 'Bearer firebase-token', 'Bearer firebase-token']);
  const arrayContainsQuery = pushes.queryAuths.find(q => q.collection === 'users' && q.op === 'ARRAY_CONTAINS');
  assert.equal(arrayContainsQuery?.auth, 'Bearer admin-token');
});

test('POST /leave-group and POST /disband-group succeed without FIREBASE_SERVICE_ACCOUNT', async t => {
  const leavePushes = setup(t);
  const leaveRes = await worker.fetch(request('/leave-group', { groupId: 'G1' }), env);
  assert.equal(leaveRes.status, 200);
  assert.deepEqual(leavePushes.commitAuths, ['Bearer firebase-token']);

  const leaderUser = {
    ...user,
    role: str('leader'),
    groupIds: { arrayValue: { values: [str('G1')] } },
    memberships: { mapValue: { fields: { G1: { mapValue: { fields: { groupName: str('Makeup'), role: str('leader') } } } } } }
  };
  const disbandPushes = setup(t, { user: leaderUser, legacyUsers: [] });
  const disbandRes = await worker.fetch(request('/disband-group', { groupId: 'G1' }), env);
  assert.equal(disbandRes.status, 200);
  assert.deepEqual(disbandPushes.commitAuths, ['Bearer firebase-token', 'Bearer firebase-token']);
  assert.equal(disbandPushes.commits.length, 2);
  assert.ok(disbandPushes.commits[0].writes.some(w => w.update?.name?.endsWith('/groups/G1') && w.update.fields.active.booleanValue === false));
  assert.ok(disbandPushes.commits[1].writes.some(w => w.delete?.endsWith('/groups/G1/members/u1')));
});

test('large group disband (> 148 others) commits member chunks before final leader detach and group deactivation', async t => {
  const leaderUser = {
    ...user,
    role: str('leader'),
    groupIds: { arrayValue: { values: [str('G1')] } },
    memberships: { mapValue: { fields: { G1: { mapValue: { fields: { groupName: str('Makeup'), role: str('leader') } } } } } }
  };
  const manyLegacy = Array.from({ length: 155 }, (_, i) => doc(`users/m-${i}`, { ...user, name: str(`Member ${i}`) }));
  const pushes = setup(t, { user: leaderUser, legacyUsers: manyLegacy });
  const res = await worker.fetch(request('/disband-group', { groupId: 'G1' }), env);
  assert.equal(res.status, 200);
  assert.equal(pushes.commits.length, 4);
  // First two commits are chunks of 150 and 5 non-leader members, without group deactivation
  assert.equal(pushes.commits[0].writes.filter(w => w.delete).length, 150);
  assert.equal(pushes.commits[1].writes.filter(w => w.delete).length, 5);
  assert.equal(pushes.commits[0].writes.some(w => w.update?.name?.endsWith('/groups/G1')), false);
  assert.equal(pushes.commits[1].writes.some(w => w.update?.name?.endsWith('/groups/G1')), false);
  // Commit 3 sets groups/G1 active: false; commit 4 detaches leader u1
  assert.ok(pushes.commits[2].writes.some(w => w.update?.name?.endsWith('/groups/G1') && w.update.fields.active.booleanValue === false));
  assert.ok(pushes.commits[3].writes.some(w => w.delete?.endsWith('/groups/G1/members/u1')));
});

test('resume on already-inactive group falls back to admin-token when firebase-token receives 403 for remaining others', async t => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const account = {
    project_id: 'test',
    client_email: 'admin@test.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' })
  };
  const cronEnv = { ...env, FIREBASE_SERVICE_ACCOUNT: JSON.stringify(account) };
  const leaderUser = {
    ...user,
    role: str('leader'),
    groupIds: { arrayValue: { values: [str('G1')] } },
    memberships: { mapValue: { fields: { G1: { mapValue: { fields: { groupName: str('Makeup'), role: str('leader') } } } } } }
  };
  const pushes = setup(t, {
    disbanded: true,
    createdBy: 'u1',
    user: leaderUser,
    commitAuthHandler: (auth, body) => {
      const touchesOther = (body.writes || []).some(w => w.delete?.endsWith('/members/G1-member'));
      if (auth === 'Bearer firebase-token' && touchesOther) {
        return Response.json({ error: { status: 'PERMISSION_DENIED', message: 'Group is inactive' } }, { status: 403 });
      }
      return null;
    }
  });
  const firestoreFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'admin-token', expires_in: 3600 });
    }
    if (String(url).endsWith('/users/G1-member') || String(url).endsWith('/users/disabled')) {
      return Response.json({ fields: { ...user } });
    }
    return firestoreFetch(url, init);
  });

  const res = await worker.fetch(request('/disband-group', { groupId: 'G1' }), cronEnv);
  assert.equal(res.status, 200);
  assert.deepEqual(pushes.commitAuths, ['Bearer firebase-token', 'Bearer admin-token', 'Bearer firebase-token']);
  assert.equal(pushes.commits.length, 3);
  assert.ok(pushes.commits[2].writes.some(w => w.delete?.endsWith('/groups/G1/members/u1')));
});

test('stale member doc whose user is no longer in group only emits delete write without user update', async t => {
  const leaderUser = {
    ...user,
    role: str('leader'),
    groupIds: { arrayValue: { values: [str('G1')] } },
    memberships: { mapValue: { fields: { G1: { mapValue: { fields: { groupName: str('Makeup'), role: str('leader') } } } } } }
  };
  const staleUser = { name: str('Already Left'), active: bool(true), groupId: str('G2'), groupIds: { arrayValue: { values: [str('G2')] } } };
  const pushes = setup(t, {
    user: leaderUser,
    legacyUsers: [],
    subcollectionMembers: {
      G1: [{ name: 'projects/test/databases/(default)/documents/groups/G1/members/stale-u', fields: { active: bool(true) } }]
    }
  });
  const firestoreFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    if (String(url).endsWith('/users/stale-u')) {
      return Response.json({ fields: staleUser });
    }
    return firestoreFetch(url, init);
  });

  const res = await worker.fetch(request('/disband-group', { groupId: 'G1' }), env);
  assert.equal(res.status, 200);
  const writes = pushes.commits[0].writes;
  assert.ok(writes.some(w => w.delete?.endsWith('/groups/G1/members/stale-u')));
  assert.equal(writes.some(w => w.update?.name?.endsWith('/users/stale-u')), false);
});
