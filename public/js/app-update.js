export function registerAppUpdates() {
  if (!('serviceWorker' in navigator)) return;
  const pageVersion = document.querySelector('meta[name="app-version"]')?.content;
  const dialog = document.getElementById('app-update-banner');
  const updateButton = document.getElementById('btn-update-app');
  const closeButton = document.getElementById('btn-close-update');
  let registration;
  let updateAvailable = false;
  let dismissed = false;
  let lastCheck = 0;
  let checking = false;
  let hadController = Boolean(navigator.serviceWorker.controller);

  const show = () => {
    if (!updateAvailable || dismissed || document.visibilityState === 'hidden' || !dialog || dialog.open) return;
    dialog.showModal();
    document.documentElement.classList.add('update-dialog-open');
    closeButton?.focus({ preventScroll: true });
  };
  const dismiss = () => {
    dismissed = true;
    dialog?.close();
    document.documentElement.classList.remove('update-dialog-open');
  };
  closeButton?.addEventListener('click', dismiss);
  dialog?.addEventListener('cancel', event => {
    event.preventDefault();
    dismiss();
  });
  dialog?.addEventListener('close', () => document.documentElement.classList.remove('update-dialog-open'));
  updateButton?.addEventListener('click', () => {
    const waiting = registration?.waiting;
    if (waiting) {
      let reloaded = false;
      const doReload = () => {
        if (reloaded) return;
        reloaded = true;
        window.location.reload();
      };
      if (updateButton) {
        updateButton.disabled = true;
        updateButton.textContent = 'Đang cập nhật...';
      }
      navigator.serviceWorker.addEventListener('controllerchange', doReload, { once: true });
      try {
        waiting.postMessage({ type: 'SKIP_WAITING' });
      } catch (_) {}
      setTimeout(doReload, 2500);
      return;
    }
    window.location.reload();
  });

  const readWorkerVersion = worker => new Promise(resolve => {
    if (!worker || !pageVersion) { resolve(null); return; }
    const channel = new MessageChannel();
    let timer;
    const finish = version => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(version);
    };
    channel.port1.onmessage = event => finish(event.data?.version || null);
    timer = setTimeout(() => finish(null), 3000);
    try {
      worker.postMessage({ type: 'GET_APP_VERSION' }, [channel.port2]);
    } catch (_) {
      finish(null);
    }
  });

  const detect = async (fallback = false) => {
    const waiting = registration?.waiting;
    const targetWorker = waiting || navigator.serviceWorker.controller || registration?.active;
    const version = await readWorkerVersion(targetWorker);
    if (version) updateAvailable = version !== pageVersion;
    else if (waiting || fallback) updateAvailable = true;
    show();
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    const wasControlled = hadController;
    hadController = true;
    void detect(wasControlled);
  });

  const check = async () => {
    if (!registration || checking || document.visibilityState === 'hidden') return;
    checking = true;
    try {
      await detect();
      if (Date.now() - lastCheck >= 60000) {
        lastCheck = Date.now();
        await registration.update();
        await detect();
      }
    } catch (error) {
      console.warn('Không kiểm tra được bản cập nhật:', error);
    } finally {
      checking = false;
    }
  };
  const reopen = () => {
    if (document.visibilityState === 'hidden') return;
    dismissed = false;
    show();
    void check();
  };

  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(async reg => {
    registration = reg;
    reg.addEventListener?.('updatefound', () => {
      const installing = reg.installing;
      if (!installing) return;
      installing.addEventListener?.('statechange', () => {
        if (installing.state === 'installed' && navigator.serviceWorker.controller) {
          void detect(true);
        }
      });
    });
    await check();
  }).catch(error => console.warn('Không thể đăng ký Service Worker:', error));
  document.addEventListener('visibilitychange', reopen);
  window.addEventListener('pageshow', reopen);
  window.addEventListener('focus', check);
  window.addEventListener('online', check);
}
