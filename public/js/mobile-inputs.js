export function initMobileInputs() {
  const viewport = window.visualViewport;
  const root = document.documentElement;
  let frame = 0;
  let focusTimer;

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
    const keyboardOpen = hasFocus && window.innerHeight - height > 120;
    root.classList.toggle('keyboard-open', Boolean(keyboardOpen));
    if (!hasFocus) return;

    const sheet = focused.closest('.modal-sheet');
    const bounds = sheet?.getBoundingClientRect();
    const visibleTop = Math.max(top, bounds?.top ?? top) + 16;
    const visibleBottom = Math.min(top + height, bounds?.bottom ?? top + height) - 20;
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
  const onFocus = (event) => {
    if (!editable(event.target)) return;
    schedule();
    clearTimeout(focusTimer);
    focusTimer = setTimeout(schedule, 250);
  };
  document.addEventListener('focusin', onFocus);
  document.addEventListener('focusout', schedule);
  window.addEventListener('resize', schedule);
  viewport?.addEventListener('resize', schedule);
  viewport?.addEventListener('scroll', schedule);
  schedule();
}
