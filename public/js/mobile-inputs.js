export function initMobileInputs() {
  const viewport = window.visualViewport;
  const root = document.documentElement;
  let frame = 0;
  let focusTimerEarly;
  let focusTimerLate;

  const editable = (element) => element?.matches('textarea, select, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="color"]):not([type="file"])');

  const update = () => {
    frame = 0;
    if (!window.matchMedia('(pointer: coarse)').matches || !viewport || Math.abs(viewport.scale - 1) > 0.05) {
      root.style.removeProperty('--input-viewport-height');
      root.style.removeProperty('--input-viewport-top');
      root.classList.remove('keyboard-open');
      return;
    }
    const height = Math.round(viewport.height);
    const top = Math.round(viewport.offsetTop);
    root.style.setProperty('--input-viewport-height', `${height}px`);
    root.style.setProperty('--input-viewport-top', `${top}px`);
    const focused = document.activeElement;
    const hasFocus = editable(focused);
    const fullHeight = Math.max(window.innerHeight || 0, root.clientHeight || 0);
    const keyboardOpen = hasFocus && fullHeight - height > 120;
    root.classList.toggle('keyboard-open', Boolean(keyboardOpen));
    if (!hasFocus) return;

    const sheet = focused.closest('.modal-sheet');
    const bounds = sheet?.getBoundingClientRect();
    const stickyFooter = sheet?.querySelector?.('.appt-lotus-actions, .modal-actions');
    const footerBlocked = stickyFooter && window.getComputedStyle?.(stickyFooter)?.position === 'sticky'
      ? Math.ceil(stickyFooter.getBoundingClientRect().height || 0)
      : 0;
    const visibleTop = Math.max(top, bounds?.top ?? top) + 16;
    const visibleBottom = Math.min(top + height, bounds?.bottom ?? top + height) - 20 - footerBlocked;
    const field = focused.getBoundingClientRect();
    const delta = field.bottom > visibleBottom ? field.bottom - visibleBottom
      : field.top < visibleTop ? field.top - visibleTop : 0;
    if (!delta) return;
    if (sheet) sheet.scrollTop += delta;
    else if (keyboardOpen) window.scrollBy({ top: delta, behavior: 'instant' });
  };

  const schedule = () => {
    if (!frame) frame = window.requestAnimationFrame(update);
  };
  const clearFocusTimers = () => {
    clearTimeout(focusTimerEarly);
    clearTimeout(focusTimerLate);
  };
  const onFocus = (event) => {
    if (!editable(event.target)) return;
    schedule();
    clearFocusTimers();
    focusTimerEarly = setTimeout(schedule, 150);
    focusTimerLate = setTimeout(schedule, 400);
  };
  const onFocusOut = () => {
    clearFocusTimers();
    schedule();
  };
  document.addEventListener('focusin', onFocus);
  document.addEventListener('focusout', onFocusOut);
  window.addEventListener('resize', schedule);
  viewport?.addEventListener('resize', schedule);
  viewport?.addEventListener('scroll', schedule);
  schedule();
}
