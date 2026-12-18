import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { accountsApi, opsApi, ordersApi, setUnauthorizedHandler } from '../api/client';
import type { OpsData, Order, OrderCheck, Staff } from '../types';
import { computeMemoAudit } from '../utils/workflow';

export interface ToastItem {
  id: number;
  text: string;
  tone?: 'info' | 'ok' | 'warn' | 'err';
}

interface AppContextValue {
  ready: boolean;
  setupRequired: boolean;
  user: Staff | null;
  isAdmin: boolean;
  staff: Staff[];
  orders: Order[];
  ops: OpsData | null;
  checks: Record<string, OrderCheck>;
  dates: string[];
  homeDay: string;
  setHomeDay: (day: string) => Promise<void>;
  reload: (day?: string, chooseDay?: boolean) => Promise<void>;
  applySavedOrder: (saved: Order) => void;
  staffName: (id?: number) => string;
  memoList: ReturnType<typeof computeMemoAudit>;
  toasts: ToastItem[];
  showToast: (text: string, tone?: ToastItem['tone']) => void;
  setSessionUser: (u: Staff | null) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [setupRequired, setSetupRequired] = useState(false);
  const [user, setUser] = useState<Staff | null>(null);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [ops, setOps] = useState<OpsData | null>(null);
  const [checks, setChecks] = useState<Record<string, OrderCheck>>({});
  const [homeDay, setHomeDayState] = useState('');
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const versionRef = useRef(0);
  const toastIdRef = useRef(1);

  const showToast = useCallback((text: string, tone: ToastItem['tone'] = 'info') => {
    const id = toastIdRef.current++;
    setToasts((prev) => [...prev, { id, text, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3200);
  }, []);

  const reload = useCallback(async (day?: string, chooseDay = false) => {
    const ver = ++versionRef.current;
    const [me, st, ord, op, chk] = await Promise.all([
      accountsApi.me(),
      accountsApi.staff(),
      ordersApi.list(),
      opsApi.get(day || ''),
      ordersApi.checks(),
    ]);
    if (ver !== versionRef.current) return;
    const avail = [...new Set(op.unloading.map((x) => x.date))];
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
    const preferred = avail.find((x) => /^\d{4}-\d{2}-\d{2}$/.test(x) && x >= today);
    const chosen =
      chooseDay && day && avail.includes(day)
        ? day
        : day && avail.includes(day)
          ? day
          : preferred || avail.at(-1) || op.day;

    let finalOps = op;
    if (chosen !== op.day && /^\d{4}-\d{2}-\d{2}$/.test(chosen)) {
      finalOps = await opsApi.get(chosen);
      if (ver !== versionRef.current) return;
    }
    setUser(me);
    setStaff(st);
    setOrders(ord);
    setOps(finalOps);
    setChecks(chk);
    setHomeDayState(chosen);
  }, []);

  const setHomeDay = useCallback(
    async (day: string) => {
      setHomeDayState(day);
      if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
        const nextOps = await opsApi.get(day);
        setOps(nextOps);
      }
    },
    [],
  );

  const applySavedOrder = useCallback((saved: Order) => {
    setOrders((prev) => {
      const idx = prev.findIndex((x) => x.id === saved.id);
      if (idx === -1) return [saved, ...prev];
      const next = [...prev];
      next[idx] = saved;
      return next;
    });
    ordersApi.checks().then(setChecks).catch(() => {});
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
    });
    (async () => {
      try {
        const s = await accountsApi.setupStatus();
        if (s.required) {
          setSetupRequired(true);
          setReady(true);
          return;
        }
        await reload();
      } catch {
        setUser(null);
      } finally {
        setReady(true);
      }
    })();
  }, [reload]);

  const staffName = useCallback((id?: number) => staff.find((u) => u.id === id)?.name || '', [staff]);
  const dates = useMemo(() => (ops ? [...new Set(ops.unloading.map((x) => x.date))] : []), [ops]);
  const memoList = useMemo(() => computeMemoAudit(orders), [orders]);

  return (
    <AppContext.Provider
      value={{
        ready,
        setupRequired,
        user,
        isAdmin: user?.role === 'admin',
        staff,
        orders,
        ops,
        checks,
        dates,
        homeDay,
        setHomeDay,
        reload,
        applySavedOrder,
        staffName,
        memoList,
        toasts,
        showToast,
        setSessionUser: setUser,
      }}
    >
      {children}
      {createPortal(
        <div className="toast-root" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`toast-item ${t.tone || 'info'}`}>
              {t.text}
            </div>
          ))}
        </div>,
        document.body,
      )}
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
