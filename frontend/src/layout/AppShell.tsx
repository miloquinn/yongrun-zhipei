import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { accountsApi } from '../api/client';
import { ChatWidget } from '../components/ChatWidget';
import { Modal } from '../components/Modal';
import { PageSkeleton } from '../components/Skeleton';
import { useApp } from '../context/AppContext';
import { shipState } from '../utils/workflow';

export const PAGE_LABELS: Record<string, string> = {
  home: '总览',
  orders: '订单',
  import: '阳光导入',
  scan: '识别手写单',
  voice: '语音下单',
  new: '新建订单',
  menu: '菜单转订单',
  pig: '白条测算',
  cuts: '分割标准',
  demand: '备货与库存',
  pick: '仓库分拣',
  ship: '物流配送',
  track: '调货跟进',
  service: '售后处理',
  memo: '备注核查',
  unl: '卸货排班',
  products: '商品档案',
  customers: '客户档案',
  recommend: '选品推荐',
  staff: '员工管理',
  'sales-rank': '销量排行',
  'customer-graph': '客户喜好图谱',
  ai: 'AI 助手',
};

function NavIcon({ name }: { name: string }) {
  const props = {
    width: 16,
    height: 16,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.85,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };
  switch (name) {
    case 'home':
      return <svg {...props}><rect x="3" y="3" width="7" height="9" rx="1.5" /><rect x="14" y="3" width="7" height="5" rx="1.5" /><rect x="14" y="12" width="7" height="9" rx="1.5" /><rect x="3" y="16" width="7" height="5" rx="1.5" /></svg>;
    case 'orders':
      return <svg {...props}><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" /><rect x="9" y="3" width="6" height="4" rx="1" /><path d="M9 12h6M9 16h4" /></svg>;
    case 'import':
      return <svg {...props}><path d="M12 3v12m0 0-4-4m4 4 4-4" /><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></svg>;
    case 'scan':
      return <svg {...props}><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" /><path d="M7 12h10" /></svg>;
    case 'voice':
      return <svg {...props}><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10a7 7 0 0 0 14 0" /><line x1="12" y1="19" x2="12" y2="22" /></svg>;
    case 'new':
      return <svg {...props}><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M12 8v8M8 12h8" /></svg>;
    case 'menu':
      return <svg {...props}><path d="M4 6h16M4 12h16M4 18h10" /></svg>;
    case 'pig':
      return <svg {...props}><path d="M3 13a8 8 0 0 1 16 0v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3Z" /><path d="M7 18v3M15 18v3M19 12h2" /></svg>;
    case 'demand':
      return <svg {...props}><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" /><path d="M12 12l8-4.5M12 12v9M12 12 4 7.5" /></svg>;
    case 'pick':
      return <svg {...props}><path d="M9 11l3 3L22 4" /><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" /></svg>;
    case 'ship':
      return <svg {...props}><path d="M1 3h15v13H1zM16 8h4l3 3v5h-7V8z" /><circle cx="5.5" cy="18.5" r="2.5" /><circle cx="18.5" cy="18.5" r="2.5" /></svg>;
    case 'track':
      return <svg {...props}><path d="M17 2l4 4-4 4" /><path d="M3 11V9a4 4 0 0 1 4-4h14" /><path d="M7 22l-4-4 4-4" /><path d="M21 13v2a4 4 0 0 1-4 4H3" /></svg>;
    case 'service':
      return <svg {...props}><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>;
    case 'memo':
      return <svg {...props}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M8 13h8M8 17h5" /></svg>;
    case 'unl':
      return <svg {...props}><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></svg>;
    case 'products':
      return <svg {...props}><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" /><circle cx="7" cy="7" r="1.2" fill="currentColor" /></svg>;
    case 'customers':
      return <svg {...props}><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></svg>;
    case 'recommend':
      return <svg {...props}><path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z" /></svg>;
    case 'cuts':
      return <svg {...props}><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12" /></svg>;
    case 'staff':
      return <svg {...props}><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z" /><path d="M4 20a8 8 0 0 1 16 0" /></svg>;
    case 'sales-rank':
      return <svg {...props}><path d="M18 20V10M12 20V4M6 20v-6" /><path d="M3 20h18" /></svg>;
    case 'customer-graph':
      return <svg {...props}><circle cx="5" cy="12" r="2.5" /><circle cx="19" cy="6" r="2.5" /><circle cx="19" cy="18" r="2.5" /><path d="M7.3 11 16.7 7M7.3 13 16.7 17" /></svg>;
    case 'ai':
      return <svg {...props}><path d="m12 3 2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2L12 3Z" /></svg>;
    default:
      return <svg {...props}><circle cx="12" cy="12" r="4" /></svg>;
  }
}

export function AppShell() {
  const { user, isAdmin, orders, reload, showToast, setSessionUser } = useApp();
  const navigate = useNavigate();
  const location = useLocation();
  const currentKey = (location.pathname.replace(/^\/+/, '').split('/')[0] || 'home') as string;
  const searchRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState('');
  const [appsOpen, setAppsOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [acctOpen, setAcctOpen] = useState(false);
  const [pwdOpen, setPwdOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [sideCollapsed, setSideCollapsed] = useState(() => localStorage.getItem('oa_side_collapsed') === '1');
  const [aiSideCollapsed, setAiSideCollapsed] = useState(() => {
    const saved = localStorage.getItem('oa_ai_side_collapsed');
    if (saved !== null) return saved === '1';
    return typeof window !== 'undefined' && window.innerWidth <= 768;
  });
  const [sideWidth, setSideWidth] = useState(() => {
    const saved = Number(localStorage.getItem('oa_side_width'));
    return Number.isFinite(saved) && saved >= 172 && saved <= 360 ? saved : 224;
  });
  const [resizingSide, setResizingSide] = useState(false);
  const [oldPwd, setOldPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');

  const activeSideCollapsed = currentKey === 'ai' ? aiSideCollapsed : sideCollapsed;

  const toggleActiveSide = () => {
    if (currentKey === 'ai') {
      setAiSideCollapsed((v) => {
        const next = !v;
        localStorage.setItem('oa_ai_side_collapsed', next ? '1' : '0');
        return next;
      });
      return;
    }
    setSideCollapsed((v) => {
      const next = !v;
      localStorage.setItem('oa_side_collapsed', next ? '1' : '0');
      return next;
    });
  };

  const startResizeSide = (e: React.PointerEvent) => {
    if (sideCollapsed) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = sideWidth;
    setResizingSide(true);
    let latest = startW;

    const onMove = (ev: PointerEvent) => {
      latest = Math.max(172, Math.min(360, Math.round(startW + (ev.clientX - startX))));
      setSideWidth(latest);
    };
    const onUp = () => {
      setResizingSide(false);
      localStorage.setItem('oa_side_width', String(latest));
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleActiveSide();
      } else if (e.key === 'Escape') {
        setAppsOpen(false);
        setAcctOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [currentKey]);

  const modules = useMemo(
    () => [
      {
        id: 'workbench',
        label: '工作台',
        defaultPage: 'home',
        groups: [
          { title: '概览', items: ['home'] },
          { title: '接单中心', items: ['orders', ...(isAdmin ? ['import'] : []), 'scan', 'voice', 'new', 'menu'] },
          ...(isAdmin ? [{ title: '采购与白条', items: ['pig', 'demand'] }] : []),
        ],
      },
      {
        id: 'fulfil',
        label: '分拣与履约',
        defaultPage: 'pick',
        groups: [{ title: '分拣与履约', items: ['pick', 'ship', 'track', 'service'] }],
      },
      {
        id: 'analytics',
        label: '统计分析',
        defaultPage: 'sales-rank',
        groups: [{ title: '数据洞察', items: ['sales-rank', 'customer-graph'] }],
      },
      {
        id: 'ai',
        label: 'AI 助手',
        defaultPage: 'ai',
        groups: [{ title: '智能问答', items: ['ai'] }],
      },
      {
        id: 'settings',
        label: '档案与配置',
        defaultPage: 'products',
        groups: [
          {
            title: '档案与配置',
            items: ['products', 'customers', 'recommend', 'memo', 'unl', ...(isAdmin ? ['cuts', 'staff'] : [])],
          },
        ],
      },
    ],
    [isAdmin],
  );

  const allGroups = useMemo(() => modules.flatMap((m) => m.groups), [modules]);

  const activeModule = useMemo(
    () => modules.find((m) => m.groups.some((g) => g.items.includes(currentKey))) || modules[0],
    [modules, currentKey],
  );

  const badges = useMemo(() => {
    const confirmed = orders.filter((o) => o.status === '已确认');
    return {
      orders: orders.filter((o) => o.status === '待审核').length,
      pick: confirmed.filter((o) => ['待排班', '待再配送', '待备货'].includes(shipState(o))).length,
      ship: confirmed.filter((o) => ['配送中', '待发车', '待验收', '异常待跟进'].includes(shipState(o))).length,
      service: confirmed.filter((o) => o.flow && o.flow.state !== '已结案').length,
    } as Record<string, number>;
  }, [orders]);

  const searchHits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return { pages: [], orders: [] };
    return {
      pages: allGroups
        .flatMap((g) => g.items)
        .filter((k) => PAGE_LABELS[k]?.toLowerCase().includes(q)),
      orders: orders.filter((o) => (o.customer + (o.serial || '') + o.id).toLowerCase().includes(q)).slice(0, 6),
    };
  }, [query, allGroups, orders]);

  const go = (pg: string, search = '') => {
    setAppsOpen(false);
    setMobileMenuOpen(false);
    setAcctOpen(false);
    setQuery('');
    navigate(pg === 'home' ? '/home' : `/${pg}${search}`);
  };

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await reload();
      showToast('数据已同步至最新', 'ok');
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="oa-shell" onClick={() => { setAppsOpen(false); setAcctOpen(false); }}>
      <header className="oa-topbar" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className={`oa-icon-btn ${currentKey === 'ai' ? '' : 'oa-desktop-side-btn'}`}
          title={activeSideCollapsed ? '展开侧边栏 (⌘B)' : '收起侧边栏 (⌘B)'}
          aria-label={activeSideCollapsed ? '展开侧边栏' : '收起侧边栏'}
          onClick={toggleActiveSide}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M9 4v16" />
            {activeSideCollapsed ? <path d="m13 10 2.5 2-2.5 2" /> : <path d="m15.5 10-2.5 2 2.5 2" />}
          </svg>
        </button>

        <button type="button" className="oa-logo" onClick={() => go('home')}>
          <img src="/order-logo.png" alt="" />
          <span>订单助手</span>
        </button>

        <span className="oa-top-sep" />

        <nav className="oa-top-tabs" aria-label="一级功能模块">
          {modules.map((m) => {
            const on = activeModule.id === m.id;
            const tabBadge =
              m.id === 'workbench'
                ? badges.orders || 0
                : m.id === 'fulfil'
                  ? (badges.pick || 0) + (badges.ship || 0) + (badges.service || 0)
                  : 0;
            return (
              <button
                key={m.id}
                type="button"
                className={`oa-top-tab ${on ? 'active' : ''}`}
                aria-current={on ? 'page' : undefined}
                onClick={() => go(m.defaultPage)}
              >
                <span>{m.label}</span>
                {tabBadge > 0 && <span className="oa-top-tab-cnt">{tabBadge}</span>}
              </button>
            );
          })}
        </nav>

        <div className="oa-search">
          <svg className="oa-search-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-4-4" strokeLinecap="round" />
          </svg>
          <input
            ref={searchRef}
            value={query}
            placeholder="搜索功能、客户或订单号…"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                if (searchHits.pages[0]) go(searchHits.pages[0]);
                else if (searchHits.orders[0]) go('orders', `?id=${encodeURIComponent(searchHits.orders[0].id)}`);
              }
            }}
          />
          {!query && <span className="oa-kbd">⌘K</span>}
          {query.trim() && (
            <div className="oa-pop search-pop" style={{ left: 0, top: 44 }}>
              {searchHits.pages.map((k) => (
                <button key={k} type="button" className="oa-nav-item" onClick={() => go(k)}>
                  <NavIcon name={k} />
                  <span>{PAGE_LABELS[k]}</span>
                </button>
              ))}
              {searchHits.orders.map((o) => (
                <button key={o.id} type="button" className="oa-nav-item" onClick={() => go('orders', `?id=${encodeURIComponent(o.id)}`)}>
                  <NavIcon name="orders" />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {o.customer} · {o.serial || o.id.slice(0, 8)}
                  </span>
                </button>
              ))}
              {!searchHits.pages.length && !searchHits.orders.length && (
                <div style={{ padding: 12, color: 'var(--s)', fontSize: 13, textAlign: 'center' }}>无匹配结果</div>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          className={`oa-icon-btn oa-desktop-only ${appsOpen ? 'active' : ''}`}
          title="全部功能"
          aria-label="全部功能"
          onClick={() => { setAcctOpen(false); setAppsOpen((v) => !v); }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="7" height="7" rx="1.5" />
            <rect x="14" y="3" width="7" height="7" rx="1.5" />
            <rect x="3" y="14" width="7" height="7" rx="1.5" />
            <rect x="14" y="14" width="7" height="7" rx="1.5" />
          </svg>
        </button>

        <button
          type="button"
          className={`oa-icon-btn ${refreshing ? 'spinning' : ''}`}
          title="刷新工作台数据"
          aria-label="刷新数据"
          onClick={handleRefresh}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <path d="M21 3v6h-6" />
          </svg>
        </button>

        <button type="button" className="oa-who" onClick={() => { setAppsOpen(false); setAcctOpen((v) => !v); }}>
          <span className="oa-who-av">{user?.name?.[0] || '我'}</span>
          <span>{user?.name}</span>
          <small>{isAdmin ? '管理员' : '员工'}</small>
        </button>

        {appsOpen && (
          <div className="oa-pop apps-pop apps-pop-right">
            {allGroups.map((g) => (
              <div key={g.title}>
                <h3 style={{ fontSize: 11.5, fontWeight: 600, color: '#8b95a5', marginBottom: 6, paddingLeft: 10 }}>{g.title}</h3>
                {g.items.map((k) => (
                  <button key={k} type="button" className={`oa-nav-item ${currentKey === k ? 'active' : ''}`} onClick={() => go(k)}>
                    <NavIcon name={k} />
                    <span>{PAGE_LABELS[k]}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}

        {acctOpen && (
          <div className="oa-pop">
            <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--l-soft)', marginBottom: 6 }}>
              <div style={{ fontWeight: 700, fontSize: 14 }}>{user?.name}</div>
              <div style={{ fontSize: 12, color: 'var(--s)', marginTop: 2 }}>@{user?.username} · {isAdmin ? '管理员' : '员工'}</div>
            </div>
            <button type="button" className="oa-nav-item" onClick={() => { setAcctOpen(false); setPwdOpen(true); }}>
              修改密码
            </button>
            <button type="button" className="oa-nav-item" onClick={() => { setAcctOpen(false); void handleRefresh(); }}>
              刷新数据
            </button>
            <button
              type="button"
              className="oa-nav-item"
              style={{ color: 'var(--danger)' }}
              onClick={async () => {
                await accountsApi.logout();
                setSessionUser(null);
              }}
            >
              退出登录
            </button>
          </div>
        )}
      </header>

      <div
        className={`oa-body ${currentKey === 'ai' ? 'oa-body-full' : sideCollapsed ? 'collapsed' : ''} ${resizingSide ? 'resizing' : ''}`}
        style={
          currentKey === 'ai'
            ? undefined
            : ({ '--side-w': `${sideWidth}px` } as React.CSSProperties)
        }
      >
        {currentKey !== 'ai' && (
          <nav className={`oa-side ${sideCollapsed ? 'collapsed' : ''}`} aria-label="业务导航">
            <div style={{ display: 'flex', flexDirection: 'column', gap: sideCollapsed ? 8 : 16, flex: 1 }}>
              {activeModule.groups.map((g) => (
                <div key={g.title} className="oa-side-group">
                  {!sideCollapsed && <h3>{g.title}</h3>}
                  {g.items.map((k) => {
                    const cnt = badges[k] || 0;
                    return (
                      <button
                        key={k}
                        type="button"
                        title={sideCollapsed ? PAGE_LABELS[k] : undefined}
                        className={`oa-nav-item ${currentKey === k ? 'active' : ''}`}
                        onClick={() => go(k)}
                      >
                        <NavIcon name={k} />
                        {!sideCollapsed && <span>{PAGE_LABELS[k]}</span>}
                        {cnt > 0 && (
                          sideCollapsed ? (
                            <span className={`oa-badge-dot ${k === 'service' ? 'hot' : ''}`} />
                          ) : (
                            <span className={`oa-badge ${k === 'service' ? 'hot' : k === 'orders' ? '' : 'info'}`}>{cnt}</span>
                          )
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>

            {!sideCollapsed && (
              <div
                className={`oa-side-resizer ${resizingSide ? 'active' : ''}`}
                title="左右拖动调整侧边栏宽度（双击恢复默认）"
                onPointerDown={startResizeSide}
                onDoubleClick={() => {
                  setSideWidth(224);
                  localStorage.setItem('oa_side_width', '224');
                }}
              />
            )}
          </nav>
        )}

        <main className={`oa-main ${currentKey === 'ai' ? 'oa-main-ai' : ''}`}>
          <div key={location.pathname} className="oa-route-view">
            <Suspense fallback={<PageSkeleton />}>
              <Outlet context={{ aiSideCollapsed }} />
            </Suspense>
          </div>
        </main>
      </div>

      {currentKey !== 'ai' && <ChatWidget onOpenOrder={(id) => go('orders', `?id=${encodeURIComponent(id)}`)} />}

      <nav className="oa-mobile-nav" aria-label="移动端主导航">
        {[
          { key: 'home', label: '总览', icon: 'home', active: currentKey === 'home', badge: 0 },
          { key: 'orders', label: '订单', icon: 'orders', active: currentKey === 'orders', badge: badges.orders || 0 },
          { key: 'voice', label: '语音', icon: 'voice', active: currentKey === 'voice', badge: 0 },
          {
            key: 'pick',
            label: '履约',
            icon: 'pick',
            active: ['pick', 'ship', 'track', 'service'].includes(currentKey),
            badge: (badges.pick || 0) + (badges.ship || 0) + (badges.service || 0),
          },
        ].map((item) => (
          <button
            key={item.key}
            type="button"
            className={`oa-mobile-tab ${item.active && !mobileMenuOpen ? 'active' : ''}`}
            aria-current={item.active && !mobileMenuOpen ? 'page' : undefined}
            onClick={() => go(item.key)}
          >
            <span className="oa-mobile-tab-ico">
              <NavIcon name={item.icon} />
              {item.badge > 0 && <span className="oa-mobile-tab-badge">{item.badge > 99 ? '99+' : item.badge}</span>}
            </span>
            <span className="oa-mobile-tab-lbl">{item.label}</span>
          </button>
        ))}
        <button
          type="button"
          className={`oa-mobile-tab ${
            mobileMenuOpen || !['home', 'orders', 'voice', 'pick', 'ship', 'track', 'service'].includes(currentKey) ? 'active' : ''
          }`}
          onClick={() => setMobileMenuOpen((v) => !v)}
        >
          <span className="oa-mobile-tab-ico">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="7" height="7" rx="1.5" />
              <rect x="14" y="3" width="7" height="7" rx="1.5" />
              <rect x="3" y="14" width="7" height="7" rx="1.5" />
              <rect x="14" y="14" width="7" height="7" rx="1.5" />
            </svg>
          </span>
          <span className="oa-mobile-tab-lbl">全部</span>
        </button>
      </nav>

      <Modal open={mobileMenuOpen} title="全部功能" size="sm" onClose={() => setMobileMenuOpen(false)}>
        <div className="oa-mobile-menu">
          {allGroups.map((g) => (
            <div key={g.title} className="oa-mobile-menu-group">
              <h3>{g.title}</h3>
              <div className="oa-mobile-grid">
                {g.items.map((k) => {
                  const cnt = badges[k] || 0;
                  return (
                    <button
                      key={k}
                      type="button"
                      className={`oa-mobile-grid-item ${currentKey === k ? 'active' : ''}`}
                      onClick={() => go(k)}
                    >
                      <span className="oa-mobile-grid-ico">
                        <NavIcon name={k} />
                        {cnt > 0 && <span className="oa-mobile-grid-cnt">{cnt > 99 ? '99+' : cnt}</span>}
                      </span>
                      <span>{PAGE_LABELS[k]}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </Modal>

      <Modal
        open={pwdOpen}
        title="修改密码"
        size="sm"
        onClose={() => setPwdOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setPwdOpen(false)}>取消</button>
            <button
              type="button"
              className="btn pri"
              onClick={async () => {
                await accountsApi.password({ old: oldPwd, password: newPwd });
                setPwdOpen(false);
                setOldPwd('');
                setNewPwd('');
                showToast('密码已更新，请重新登录', 'ok');
                setSessionUser(null);
              }}
            >
              确认修改
            </button>
          </>
        }
      >
        <div style={{ display: 'grid', gap: 14 }}>
          <label style={{ display: 'grid', gap: 6, fontSize: 13 }}>
            <span>原密码</span>
            <input type="password" className="in" value={oldPwd} onChange={(e) => setOldPwd(e.target.value)} />
          </label>
          <label style={{ display: 'grid', gap: 6, fontSize: 13 }}>
            <span>新密码（至少 6 位）</span>
            <input type="password" className="in" value={newPwd} onChange={(e) => setNewPwd(e.target.value)} />
          </label>
        </div>
      </Modal>
    </div>
  );
}
