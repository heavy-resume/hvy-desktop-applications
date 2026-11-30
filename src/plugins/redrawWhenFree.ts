/**
 * A block's redraw, held while someone is using it: while a field in it (text, number, a select) has focus, or the
 * pointer is pressed in it. A redraw then would replace the field being typed in, or the button being clicked, between
 * its press and its click (as a field's change on blur redraws, as the press on the button blurs it), and the click
 * would be lost. Held, it happens once the field is left, or after the click. Buttons and checkboxes don't hold it, so
 * what they do shows at once.
 */
export function redrawWhenFree(root: HTMLElement, draw: () => void): () => void {
  let pending = false;
  let pressed = false;
  const typing = () => {
    const active = document.activeElement;
    if (!active || !root.contains(active)) return false;
    if (active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement) return true;
    return active instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit'].includes(active.type);
  };
  const flush = () => {
    if (!pending || pressed || typing()) return;
    pending = false;
    draw();
  };
  root.addEventListener('pointerdown', () => {
    pressed = true;
    // Released anywhere: after the click it makes has been handled.
    document.addEventListener('pointerup', () => {
      pressed = false;
      setTimeout(flush, 0);
    }, { capture: true, once: true });
  }, true);
  root.addEventListener('focusout', () => setTimeout(flush, 0));
  return () => {
    if (pressed || typing()) pending = true;
    else {
      pending = false;
      draw();
    }
  };
}
