export function registerAppUpdates() {
  if (!('serviceWorker' in navigator)) return;
  const pageVersion = document.querySelector('meta[name="app-version"]')?.content;
  const dialog = document.getElementById('app-update-banner');
  const updateButton = document.getElementById('btn-update-app');
  const closeButton = document.getElementById('btn-close-update');
  let registration;
  let updateAvailable = false;
  let dismissed = false;
  let leftApp = false;
  let lastCheck = 0;
  let checking = false;
  let updating = false;
  let hadController = Boolean(navigator.serviceWorker.controller);
  const watchedWorkers = typeof WeakSet === 'function' ? new WeakSet() : null;

  try {
    if (typeof URL === 'function' && window.location?.href && window.history?.replaceState) {
      const currentUrl = new URL(window.location.href);
      if (currentUrl.searchParams.has('_v')) {
        currentUrl.searchParams.delete('_v');
        window.history.replaceState(null, '', currentUrl.toString());
      }
    }
  } catch (_) {}

  const reloadToLatest = () => {
    try {
      if (typeof URL === 'function' && window.location?.href && typeof window.location.replace === 'function') {
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.set('_v', String(Date.now()));
        window.location.replace(nextUrl.toString());
        return;
      }
    } catch (_) {}
    window.location.reload();
  };

  const setUpdatingState = () => {
    if (updateButton) {
      updateButton.disabled = true;
      updateButton.textContent = 'Đang cập nhật...';
    }
  };

  const activateWaitingAndReload = (waiting) => {
    let reloaded = false;
    let fallbackTimer;
    const doReload = () => {
      if (reloaded) return;
      reloaded = true;
      clearTimeout(fallbackTimer);
      reloadToLatest();
    };
    setUpdatingState();
    navigator.serviceWorker.addEventListener('controllerchange', doReload, { once: true });
    waiting.addEventListener?.('statechange', () => {
      if (waiting.state === 'activated') doReload();
    });
    try {
      waiting.postMessage({ type: 'APPLY_UPDATE' });
    } catch (_) {}
    fallbackTimer = setTimeout(doReload, 4000);
  };

  const applyActiveAndReload = (worker) => {
    if (!worker) {
      reloadToLatest();
      return;
    }
    let reloaded = false;
    let fallbackTimer;
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const doReload = () => {
      if (reloaded) return;
      reloaded = true;
      clearTimeout(fallbackTimer);
      channel?.port1?.close?.();
      reloadToLatest();
    };
    setUpdatingState();
    if (channel) {
      channel.port1.onmessage = doReload;
      try {
        worker.postMessage({ type: 'APPLY_UPDATE' }, [channel.port2]);
      } catch (_) {
        doReload();
        return;
      }
      if (!reloaded) {
        fallbackTimer = setTimeout(doReload, 2500);
      }
      return;
    }
    try {
      worker.postMessage({ type: 'APPLY_UPDATE' });
    } catch (_) {}
    doReload();
  };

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
    if (updating) return;
    updating = true;
    const waiting = registration?.waiting;
    if (waiting) {
      activateWaitingAndReload(waiting);
      return;
    }
    const installing = registration?.installing;
    if (installing) {
      setUpdatingState();
      let settled = false;
      let installTimer;
      const finishInstall = () => {
        if (settled) return;
        if (registration?.waiting) {
          settled = true;
          clearTimeout(installTimer);
          activateWaitingAndReload(registration.waiting);
          return;
        }
        if (installing.state === 'installed') {
          settled = true;
          clearTimeout(installTimer);
          activateWaitingAndReload(installing);
          return;
        }
        if (installing.state === 'activated') {
          settled = true;
          clearTimeout(installTimer);
          applyActiveAndReload(installing);
        }
      };
      installing.addEventListener?.('statechange', finishInstall);
      finishInstall();
      installTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reloadToLatest();
      }, 6000);
      return;
    }
    applyActiveAndReload(navigator.serviceWorker.controller || registration?.active);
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
    if (document.visibilityState === 'hidden') {
      leftApp = true;
      return;
    }
    leftApp = false;
    dismissed = false;
    if (registration?.waiting) updateAvailable = true;
    show();
    void check();
  };
  const onLeave = () => {
    leftApp = true;
  };
  const onFocus = () => {
    if (leftApp) {
      reopen();
      return;
    }
    void check();
  };

  const watchInstalling = (worker) => {
    if (!worker || watchedWorkers?.has(worker)) return;
    watchedWorkers?.add(worker);
    worker.addEventListener?.('statechange', () => {
      if (worker.state === 'installed' && navigator.serviceWorker.controller) {
        void detect(true);
      }
    });
  };

  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(async reg => {
    registration = reg;
    watchInstalling(reg.installing);
    reg.addEventListener?.('updatefound', () => {
      watchInstalling(reg.installing);
    });
    await check();
  }).catch(error => console.warn('Không thể đăng ký Service Worker:', error));
  document.addEventListener('visibilitychange', reopen);
  window.addEventListener('pageshow', reopen);
  window.addEventListener('pagehide', onLeave);
  window.addEventListener('blur', onLeave);
  window.addEventListener('focus', onFocus);
  window.addEventListener('online', check);
}
