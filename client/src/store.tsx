import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, setCsrfToken, type Session } from './api';

// ---------- toasts ----------

export interface Toast { id: number; kind: 'ok' | 'error' | 'info'; text: string }

// ---------- store ----------

interface Store {
  session: Session | null;
  booting: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
  can: (perm: string) => boolean;
  theme: 'dark' | 'light';
  toggleTheme: () => void;
  toasts: Toast[];
  toast: (kind: Toast['kind'], text: string) => void;
  dismissToast: (id: number) => void;
  /** Bumped on every SSE event so list screens can refetch. */
  dataVersion: number;
  sseLive: boolean;
}

const StoreContext = createContext<Store | null>(null);

function initialTheme(): 'dark' | 'light' {
  try {
    const saved = localStorage.getItem('atlas-theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch { /* private mode */ }
  return 'dark';
}

let toastSeq = 1;

export function StoreProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [booting, setBooting] = useState(true);
  const [theme, setTheme] = useState<'dark' | 'light'>(initialTheme);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [dataVersion, setDataVersion] = useState(0);
  const [sseLive, setSseLive] = useState(false);
  const esRef = useRef<EventSource | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('atlas-theme', theme); } catch { /* ignore */ }
  }, [theme]);

  const applySession = useCallback((s: Session | null) => {
    setCsrfToken(s?.csrfToken ?? null);
    setSession(s);
  }, []);

  // Restore session on load.
  useEffect(() => {
    let dead = false;
    api.get<Session>('/api/auth/me')
      .then((s) => { if (!dead) applySession(s); })
      .catch(() => { if (!dead) applySession(null); })
      .finally(() => { if (!dead) setBooting(false); });
    return () => { dead = true; };
  }, [applySession]);

  const toast = useCallback((kind: Toast['kind'], text: string) => {
    const id = toastSeq++;
    setToasts((ts) => [...ts, { id, kind, text }]);
    window.setTimeout(() => setToasts((ts) => ts.filter((t) => t.id !== id)), 5200);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((ts) => ts.filter((t) => t.id !== id));
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const s = await api.post<Session>('/api/auth/login', { email, password });
    applySession(s);
  }, [applySession]);

  const logout = useCallback(async () => {
    try { await api.post('/api/auth/logout'); } catch { /* already gone */ }
    applySession(null);
  }, [applySession]);

  const refreshSession = useCallback(async () => {
    try {
      const s = await api.get<Session>('/api/auth/me');
      applySession(s);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) applySession(null);
    }
  }, [applySession]);

  // SSE stream: any org-scoped change bumps dataVersion so screens refetch.
  useEffect(() => {
    if (!session) return;
    const es = new EventSource('/api/stream', { withCredentials: true });
    esRef.current = es;
    es.onopen = () => setSseLive(true);
    es.onerror = () => setSseLive(false);
    const bump = () => setDataVersion((v) => v + 1);
    const events = [
      'incident.created', 'incident.updated', 'workorder.created', 'workorder.updated',
      'asset.updated', 'asset.deleted', 'alert.created',
      'receipt', 'adjustment', 'transfer', 'reserve', 'release', 'consume',
      'org.users_changed', 'region', 'site', 'building', 'warehouse',
    ];
    for (const ev of events) es.addEventListener(ev, bump);
    return () => {
      for (const ev of events) es.removeEventListener(ev, bump);
      es.close();
      esRef.current = null;
      setSseLive(false);
    };
  }, [session?.org.id, session?.user.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const can = useCallback((perm: string) => !!session?.permissions.includes(perm), [session]);

  const value = useMemo<Store>(() => ({
    session, booting, login, logout, refreshSession, can,
    theme, toggleTheme: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')),
    toasts, toast, dismissToast, dataVersion, sseLive,
  }), [session, booting, login, logout, refreshSession, can, theme, toasts, toast, dismissToast, dataVersion, sseLive]);

  return (
    <StoreContext.Provider value={value}>
      {children}
      <div className="toasts" aria-live="polite" aria-atomic="false">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
            {t.text}
            <button className="btn ghost sm" style={{ marginLeft: 8 }} aria-label="Dismiss"
              onClick={() => dismissToast(t.id)}>✕</button>
          </div>
        ))}
      </div>
    </StoreContext.Provider>
  );
}

export function useStore(): Store {
  const s = useContext(StoreContext);
  if (!s) throw new Error('useStore outside StoreProvider');
  return s;
}

// ---------- data fetching ----------

/** Fetches on mount and whenever `deps` or the global dataVersion changes. */
export function useApiData<T>(loader: () => Promise<T>, deps: unknown[]): { data: T | null; error: ApiError | null; loading: boolean; reload: () => void } {
  const { dataVersion } = useStore();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  useEffect(() => {
    let dead = false;
    setLoading(true);
    loaderRef.current()
      .then((d) => { if (!dead) { setData(d); setError(null); } })
      .catch((e: unknown) => { if (!dead) setError(e instanceof ApiError ? e : new ApiError(0, 'client_error', String(e))); })
      .finally(() => { if (!dead) setLoading(false); });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion, nonce, ...deps]);

  return { data, error, loading, reload: () => setNonce((n) => n + 1) };
}