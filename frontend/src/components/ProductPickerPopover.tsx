import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ordersApi } from '../api/client';
import type { Product } from '../types';

interface Props {
  open: boolean;
  anchorEl: HTMLElement | null;
  title: string;
  currentCode: string;
  initialQuery: string;
  initialChoices?: Product[];
  onPick: (product: Product) => void;
  onClose: () => void;
}

export function ProductPickerPopover({ open, anchorEl, title, currentCode, initialQuery, initialChoices, onPick, onClose }: Props) {
  const popRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const seqRef = useRef(0);
  const [query, setQuery] = useState(initialQuery);
  const [items, setItems] = useState<Product[]>(initialChoices || []);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [highlight, setHighlight] = useState(0);
  const [pos, setPos] = useState({ left: 16, top: 80, width: 430 });

  useEffect(() => {
    if (!open) return;
    setQuery(initialQuery);
    setErr('');
    setHighlight(0);
    if (initialChoices?.length && (!initialQuery.trim() || initialQuery.trim() === initialQuery.trim())) {
      setItems(initialChoices);
    } else {
      runSearch(initialQuery);
    }
    requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
      inputRef.current?.select();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, anchorEl, initialQuery]);

  const runSearch = async (q: string) => {
    const trimmed = q.trim();
    const ticket = ++seqRef.current;
    if (!trimmed && initialChoices?.length) {
      setItems(initialChoices);
      setLoading(false);
      return;
    }
    setLoading(true);
    setErr('');
    try {
      const res = await ordersApi.searchProducts(trimmed);
      if (ticket !== seqRef.current) return;
      setItems(Array.isArray(res) ? res : []);
      setHighlight(0);
    } catch (e) {
      if (ticket !== seqRef.current) return;
      setErr((e as Error).message || '查询失败');
    } finally {
      if (ticket === seqRef.current) setLoading(false);
    }
  };

  useLayoutEffect(() => {
    if (!open || !anchorEl) return;
    const updatePos = () => {
      const r = anchorEl.getBoundingClientRect();
      const w = Math.min(430, window.innerWidth - 24);
      const h = popRef.current?.offsetHeight || 350;
      const below = window.innerHeight - r.bottom - 12;
      const above = below < h && r.top > below;
      let left = r.left;
      if (left + w > window.innerWidth - 12) left = Math.max(12, window.innerWidth - w - 12);
      const top = above ? Math.max(12, r.top - h - 6) : Math.min(window.innerHeight - h - 12, r.bottom + 6);
      setPos({ left, top, width: w });
    };
    updatePos();
    window.addEventListener('resize', updatePos);
    window.addEventListener('scroll', updatePos, true);
    return () => {
      window.removeEventListener('resize', updatePos);
      window.removeEventListener('scroll', updatePos, true);
    };
  }, [open, anchorEl, items.length, loading]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (popRef.current?.contains(target) || anchorEl?.contains(target)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open, anchorEl, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      ref={popRef}
      className="picker-pop"
      role="dialog"
      aria-label="选择商品"
      style={{ left: pos.left, top: pos.top, width: pos.width }}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 10px', borderBottom: '1px solid var(--l-soft)', background: '#fafcff' }}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ color: 'var(--s)', flex: 'none' }}>
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-4-4" strokeLinecap="round" />
        </svg>
        <input
          ref={inputRef}
          type="search"
          value={query}
          placeholder="搜索品名、规格或编码…"
          aria-label="搜索商品"
          style={{ flex: 1, minWidth: 0, height: 28, border: 0, background: 'transparent', fontSize: 13, outline: 'none' }}
          onChange={(e) => {
            const val = e.target.value;
            setQuery(val);
            window.setTimeout(() => runSearch(val), 180);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && items.length) {
              e.preventDefault();
              setHighlight((h) => (h + 1) % items.length);
            } else if (e.key === 'ArrowUp' && items.length) {
              e.preventDefault();
              setHighlight((h) => (h - 1 + items.length) % items.length);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (items[highlight]) onPick(items[highlight]);
              else runSearch(query);
            }
          }}
        />
        {query && (
          <button
            type="button"
            className="btn sm"
            style={{ height: 24, border: 0, background: 'transparent', color: 'var(--s)' }}
            onClick={() => {
              setQuery('');
              runSearch('');
              inputRef.current?.focus();
            }}
          >
            清空
          </button>
        )}
        <button type="button" className="btn sm" style={{ height: 24, border: 0, background: 'transparent', color: 'var(--s)' }} onClick={onClose}>
          Esc
        </button>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 12px', borderBottom: '1px solid var(--l-soft)', fontSize: 11.5, color: 'var(--s)' }}>
        <span>为「{title}」选品</span>
        <span>共 {items.length} 项 · ↑↓ 回车</span>
      </div>
      <div style={{ maxHeight: 286, overflowY: 'auto', padding: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {loading ? (
          [0, 1, 2, 3].map((k) => (
            <div key={k} style={{ padding: '9px 10px', borderRadius: 8, background: '#f8fafd', display: 'grid', gap: 6 }}>
              <span className="skel-bar" style={{ width: `${55 + k * 8}%` }} />
              <span className="skel-bar" style={{ width: `${36 + k * 6}%`, height: 10 }} />
            </div>
          ))
        ) : err ? (
          <div style={{ padding: 20, textAlign: 'center', color: 'var(--am)', fontSize: 12.5 }}>{err}</div>
        ) : !items.length ? (
          <div style={{ padding: 20, textAlign: 'center', color: 'var(--s)', fontSize: 12.5 }}>没有匹配商品，请换个关键词</div>
        ) : (
          items.slice(0, 30).map((p, idx) => {
            const selected = Boolean(currentCode && p.code === currentCode);
            const price = p.fields?.参考单价 || (p.unit ? `按${p.unit}` : '');
            return (
              <button
                key={p.code}
                type="button"
                className={`picker-item ${selected ? 'selected' : ''} ${idx === highlight ? 'active' : ''}`}
                onMouseEnter={() => setHighlight(idx)}
                onClick={() => onPick(p)}
              >
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <strong style={{ fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</strong>
                    {p.spec && (
                      <span style={{ flex: 'none', padding: '1px 6px', borderRadius: 4, background: '#eef2f7', color: '#475569', fontSize: 11 }}>
                        {p.spec}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: '#64748b' }}>
                    <span>按{p.unit || '—'}计价</span>
                    <span>·</span>
                    <span style={{ fontFamily: 'ui-monospace,monospace', color: '#8595aa' }}>{p.code}</span>
                  </div>
                </div>
                <div style={{ flex: 'none', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>{price}</span>
                  {selected && (
                    <span style={{ width: 16, height: 16, borderRadius: 999, background: 'var(--g)', color: '#fff', fontSize: 11, display: 'inline-grid', placeItems: 'center' }}>
                      ✓
                    </span>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>,
    document.body,
  );
}
