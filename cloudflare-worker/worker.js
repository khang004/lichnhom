/**
 * Cloudflare Worker miễn phí để gửi Push Notification qua OneSignal
 * (hoạt động kể cả khi người dùng đã tắt hẳn app trên Android & iOS).
 *
 * Biến môi trường cần cài trong Cloudflare Worker Settings -> Variables and Secrets:
 * - ONESIGNAL_APP_ID: App ID lấy từ OneSignal
 * - ONESIGNAL_REST_API_KEY: REST API Key lấy từ OneSignal (chọn Encrypt / Secret)
 * - FIREBASE_PROJECT_ID: makeup-43b9a (tuỳ chọn, dùng cho Cron nhắc lịch trước 2 ngày)
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

async function sendOneSignalPush(env, { groupId, title, message, url }) {
  const res = await fetch('https://api.onesignal.com/notifications', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      Authorization: `Key ${env.ONESIGNAL_REST_API_KEY}`
    },
    body: JSON.stringify({
      app_id: env.ONESIGNAL_APP_ID,
      target_channel: 'push',
      filters: [{ field: 'tag', key: 'groupId', relation: '=', value: groupId }],
      headings: { vi: title, en: title },
      contents: { vi: message, en: message },
      url: url || undefined
    })
  });
  return res.json();
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/notify-new') {
      try {
        const body = await request.json();
        if (!body.groupId || !body.title || !body.message) {
          return new Response(JSON.stringify({ error: 'Missing fields' }), {
            status: 400,
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
          });
        }
        const result = await sendOneSignalPush(env, body);
        return new Response(JSON.stringify({ ok: true, result }), {
          status: 200,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' }
        });
      }
    }

    return new Response('Lich Nhom Push Worker is running', { status: 200, headers: CORS_HEADERS });
  }
};
