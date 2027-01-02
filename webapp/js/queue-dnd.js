/**
 * Touch + mouse pointer-events drag-to-reorder for queue lists.
 * Works on Android/iOS touchscreens, Chromebook trackpads, and desktop mice.
 */
export function enableQueueDragReorder(
  listEl,
  { onReorder = () => {}, onDragStateChange = () => {} } = {}
) {
  if (!listEl) return () => {};

  let drag = null;

  function clearDropIndicators() {
    for (const row of listEl.querySelectorAll('.track-row')) {
      row.classList.remove('drop-before', 'drop-after');
    }
  }

  function computeTargetIndex(clientY) {
    const rows = Array.from(listEl.querySelectorAll('.track-row'));
    let target = drag.fromIndex;
    let bestRow = null;
    let placeAfter = false;

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row === drag.row) continue;
      const rect = row.getBoundingClientRect();
      const mid = rect.top + rect.height / 2;
      if (clientY < mid) {
        bestRow = row;
        placeAfter = false;
        target = i > drag.fromIndex ? i - 1 : i;
        break;
      }
      bestRow = row;
      placeAfter = true;
      target = i < drag.fromIndex ? i + 1 : i;
    }

    clearDropIndicators();
    if (bestRow && target !== drag.fromIndex) {
      bestRow.classList.add(placeAfter ? 'drop-after' : 'drop-before');
    }
    return Math.max(0, Math.min(rows.length - 1, target));
  }

  function handlePointerMove(ev) {
    if (!drag || ev.pointerId !== drag.pointerId) return;
    ev.preventDefault();
    const dy = ev.clientY - drag.startY;
    drag.row.style.transform = `translateY(${dy}px)`;
    drag.targetIndex = computeTargetIndex(ev.clientY);
  }

  function finishDrag(commit) {
    if (!drag) return;
    const { row, fromIndex, targetIndex, pointerId, handle } = drag;
    drag = null;

    window.removeEventListener('pointermove', handlePointerMove);
    window.removeEventListener('pointerup', handlePointerUp);
    window.removeEventListener('pointercancel', handlePointerCancel);

    try {
      handle.releasePointerCapture?.(pointerId);
    } catch {
      // ignore if pointer capture already released
    }

    row.classList.remove('is-dragging');
    row.style.transform = '';
    clearDropIndicators();
    onDragStateChange(false);

    if (commit && targetIndex !== fromIndex) {
      onReorder(fromIndex, targetIndex);
    }
  }

  function handlePointerUp(ev) {
    if (!drag || ev.pointerId !== drag.pointerId) return;
    finishDrag(true);
  }

  function handlePointerCancel(ev) {
    if (!drag || ev.pointerId !== drag.pointerId) return;
    finishDrag(false);
  }

  function handlePointerDown(ev) {
    const handle = ev.target?.closest?.('.drag-handle');
    if (!handle || !listEl.contains(handle) || handle.disabled) return;
    const row = handle.closest('.track-row');
    if (!row) return;
    const fromIndex = Number(row.dataset.index);
    if (!Number.isInteger(fromIndex) || fromIndex < 0) return;

    ev.preventDefault();
    drag = {
      pointerId: ev.pointerId,
      handle,
      row,
      fromIndex,
      targetIndex: fromIndex,
      startY: ev.clientY,
    };

    row.classList.add('is-dragging');
    try {
      handle.setPointerCapture?.(ev.pointerId);
    } catch {
      // ignore synthetic pointer events without active capture
    }

    onDragStateChange(true);
    window.addEventListener('pointermove', handlePointerMove, { passive: false });
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
  }

  listEl.addEventListener('pointerdown', handlePointerDown);

  return () => {
    finishDrag(false);
    listEl.removeEventListener('pointerdown', handlePointerDown);
  };
}
