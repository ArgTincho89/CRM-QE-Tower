import { forwardRef, useCallback, useRef } from 'react';
import { useResizableDialog } from './useResizableDialog.js';

// Keeps the native dialog API intact and appends a keyboard-accessible resize separator.
export const ResizableDialog = forwardRef(function ResizableDialog({ kind, className, children, ...props }, forwardedRef) {
  const internalRef = useRef(null);
  const { handleProps, handleRef } = useResizableDialog({ kind, ref: internalRef });

  const mergedRef = useCallback((node) => {
    internalRef.current = node;
    if (typeof forwardedRef === 'function') forwardedRef(node);
    else if (forwardedRef) forwardedRef.current = node;
  }, [forwardedRef]);

  return <dialog ref={mergedRef} className={`${className || ''} resizable-dialog`.trim()} {...props}>
    {children}
    <div ref={handleRef} className="dialog-resize-handle" {...handleProps} />
  </dialog>;
});

export default ResizableDialog;
