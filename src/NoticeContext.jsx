import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

const NoticeContext = createContext(() => {});

/**
 * Global toast host. Mutations call `showNotice(message, tone)` through `useNotice`; the provider
 * owns the single timer so a newer notice replaces the previous one everywhere in the app.
 */
export function NoticeProvider({ children }) {
  const [notice, setNotice] = useState(null);
  const timerRef = useRef(null);

  const showNotice = useCallback((message, tone = 'success') => {
    if (!message) return;
    if (timerRef.current) window.clearTimeout(timerRef.current);
    const id = `${Date.now()}-${Math.random()}`;
    setNotice({ id, message, tone });
    // Errors (e.g. a blocked delete naming its relations) stay longer so they can be read.
    timerRef.current = window.setTimeout(() => {
      setNotice((current) => (current?.id === id ? null : current));
    }, tone === 'error' ? 6000 : 2600);
  }, []);

  useEffect(() => () => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
  }, []);

  const value = useMemo(() => showNotice, [showNotice]);
  return <NoticeContext.Provider value={value}>
    {children}
    {notice && <div className={`toast${notice.tone === 'error' ? ' toast-error' : notice.tone === 'destructive-success' ? ' toast-destructive-success' : ''}`} role="status" aria-live={notice.tone === 'error' ? 'assertive' : 'polite'}>
      <span aria-hidden="true">{notice.tone === 'error' ? '!' : notice.tone === 'destructive-success' ? '−' : '✓'}</span>{notice.message}
    </div>}
  </NoticeContext.Provider>;
}

export function useNotice() {
  return useContext(NoticeContext);
}
