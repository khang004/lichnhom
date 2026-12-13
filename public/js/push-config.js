// Điền thông tin OneSignal & Cloudflare Worker của bạn để bật Push Notification
// kể cả khi người dùng đã tắt hẳn app (xem hướng dẫn trong PUSH_SETUP.md).
export const PUSH_CONFIG = {
  oneSignalAppId: '0e70e8e9-ff73-4179-b58c-4e7129bce0ed',
  workerUrl: 'https://lichnhom-push.minhkhang102004.workers.dev'
};

export function isPushConfigured() {
  return Boolean(
    PUSH_CONFIG.oneSignalAppId &&
    !PUSH_CONFIG.oneSignalAppId.startsWith('YOUR_') &&
    PUSH_CONFIG.workerUrl &&
    !PUSH_CONFIG.workerUrl.startsWith('YOUR_')
  );
}
