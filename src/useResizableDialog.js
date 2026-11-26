import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { DIALOG_WIDTH_STEP, MAX_DIALOG_WIDTH, MIN_DIALOG_WIDTH, clampDialogWidth, loadDialogWidth, removeDialogWidth, saveDialogWidth } from './dialogSize.js';
import { defaultPreferenceStorage } from './preferences.js';

// The hook only writes to the dialog element and to the body class used during a drag;
// dialog state stays with the component that owns the dialog.
export function useResizableDialog({ kind, ref, minWidth = MIN_DIALOG_WIDTH, maxWidth = MAX_DIALOG_WIDTH, storage = defaultPreferenceStorage() }) {
  const dragRef = useRef(null);
  const handleRef = useRef(null);

  const syncHandleValue = useCallback((width) => {
    const value = width ?? ref.current?.getBoundingClientRect().width;
    if (Number.isFinite(value) && handleRef.current) handleRef.current.setAttribute('aria-valuenow', String(Math.round(value)));
  }, [ref]);

  const currentWidth = useCallback(() => {
    const node = ref.current;
    if (!node) return null;
    const inline = Number.parseFloat(node.style.width);
    return Number.isFinite(inline) ? inline : node.getBoundingClientRect().width;
  }, [ref]);

  const applyWidth = useCallback((width) => {
    const node = ref.current;
    if (!node) return null;
    const clamped = clampDialogWidth(width, { viewportWidth: window.innerWidth, min: minWidth, max: maxWidth });
    if (clamped === null) return null;
    node.style.width = `${clamped}px`;
    syncHandleValue(clamped);
    return clamped;
  }, [maxWidth, minWidth, ref, syncHandleValue]);

  const saveWidth = useCallback((width) => {
    const clamped = applyWidth(width);
    if (clamped === null) return false;
    return saveDialogWidth(kind, clamped, { storage, viewportWidth: window.innerWidth });
  }, [applyWidth, kind, storage]);

  const resetWidth = useCallback(() => {
    removeDialogWidth(kind, { storage });
    if (ref.current) ref.current.style.width = '';
    syncHandleValue(null);
  }, [kind, ref, storage, syncHandleValue]);

  // Restore a saved width without creating a preference just by opening the dialog.
  useLayoutEffect(() => {
    const width = loadDialogWidth(kind, { storage, viewportWidth: window.innerWidth });
    if (width !== null && ref.current) {
      ref.current.style.width = `${width}px`;
      syncHandleValue(width);
    }
  }, [kind, ref, storage, syncHandleValue]);

  useEffect(() => () => {
    document.body.classList.remove('dialog-resizing');
  }, []);

  const startDrag = useCallback((event) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: currentWidth() ?? minWidth, moved: false };
    document.body.classList.add('dialog-resizing');
  }, [currentWidth, minWidth]);

  const moveDrag = useCallback((event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const before = currentWidth();
    const next = applyWidth(drag.startWidth + (event.clientX - drag.startX));
    if (next !== null && next !== before) drag.moved = true;
  }, [applyWidth, currentWidth]);

  const finishDrag = useCallback((event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const moved = drag.moved;
    dragRef.current = null;
    document.body.classList.remove('dialog-resizing');
    if (moved) saveDialogWidth(kind, currentWidth(), { storage, viewportWidth: window.innerWidth });
    if (event.type === 'pointerup' && event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, [currentWidth, kind, storage]);

  const handleKeyDown = useCallback((event) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const delta = event.key === 'ArrowRight' ? DIALOG_WIDTH_STEP : -DIALOG_WIDTH_STEP;
      saveWidth((currentWidth() ?? minWidth) + delta);
    } else if (event.key === 'Home') {
      event.preventDefault();
      resetWidth();
    }
  }, [currentWidth, minWidth, resetWidth, saveWidth]);

  const handleProps = {
    role: 'separator',
    'aria-orientation': 'vertical',
    'aria-valuemin': minWidth,
    'aria-valuemax': maxWidth,
    'aria-valuenow': minWidth,
    'aria-label': 'Cambiar ancho del diálogo',
    title: 'Arrastrar para cambiar el ancho; doble clic para restablecer',
    tabIndex: 0,
    onPointerDown: startDrag,
    onPointerMove: moveDrag,
    onPointerUp: finishDrag,
    onLostPointerCapture: finishDrag,
    onKeyDown: handleKeyDown,
    onDoubleClick: resetWidth,
  };

  return { handleProps, handleRef };
}
