import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { analyticsApi } from '../api/client';
import { useApp } from '../context/AppContext';
import type { AnalyticsCustomerItem, AnalyticsCustomerPref, AnalyticsData } from '../types';

const PALETTE = ['#2563eb', '#0f766e', '#d97706', '#7c3aed', '#e11d48', '#0284c7', '#65a30d', '#475569'];

function fmtNum(v: number) {
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
}

function fmtMoney(v: number) {
  return v > 0
    ? '¥' + v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : '—';
}

function truncate(s: string, max: number) {
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

/* ===== 视图 1：客户喜好思维导图（SVG 树状分支图） ===== */
function CustomerMindMap({ customer }: { customer: AnalyticsCustomerPref }) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [zoom, setZoom] = useState(1);
  const [picked, setPicked] = useState<{ cat: string; item: AnalyticsCustomerItem } | null>(null);

  useEffect(() => {
    setCollapsed({});
    setPicked(null);
  }, [customer.name]);

  const layout = useMemo(() => {
    const itemH = 44;
    const catGap = 18;
    const xRoot = 24;
    const wRoot = 178;
    const xCat = 266;
    const wCat = 152;
    const xItem = 486;
    const wItem = 340;

    let y = 26;
    const catNodes: Array<{
      name: string;
      count: number;
      amount: number;
      color: string;
      x: number;
      y: number;
      w: number;
      h: number;
      collapsed: boolean;
      items: Array<{
        data: AnalyticsCustomerItem;
        x: number;
        y: number;
        w: number;
        h: number;
      }>;
    }> = [];

    customer.topCategories.forEach((cat, ci) => {
      const color = PALETTE[ci % PALETTE.length];
      const isCol = !!collapsed[cat.name];
      const visible = isCol ? [] : cat.items.slice(0, 8);
      const blockH = Math.max(46, visible.length * itemH);
      const startY = y;
      const itemNodes = visible.map((it, idx) => ({
        data: it,
        x: xItem,
        y: startY + idx * itemH + 4,
        w: wItem,
        h: 36,
      }));
      const cy = visible.length
        ? (itemNodes[0].y + itemNodes[itemNodes.length - 1].y + 36) / 2 - 20
        : startY + 3;
      catNodes.push({
        name: cat.name,
        count: cat.count,
        amount: cat.amount,
        color,
        x: xCat,
        y: cy,
        w: wCat,
        h: 40,
        collapsed: isCol,
        items: itemNodes,
      });
      y += blockH + catGap;
    });

    const totalH = Math.max(240, y + 18);
    const rootY = catNodes.length
      ? (catNodes[0].y + catNodes[catNodes.length - 1].y + 40) / 2 - 32
      : totalH / 2 - 32;

    return {
      width: 860,
      height: totalH,
      root: { x: xRoot, y: rootY, w: wRoot, h: 64 },
      catNodes,
    };
  }, [customer, collapsed]);

  const toggleCat = (name: string) =>
    setCollapsed((prev) => ({ ...prev, [name]: !prev[name] }));

  return (
    <div className="cg-canvas-wrap">
      <div className="cg-canvas-bar">
        <div className="cg-canvas-title">
          <strong>{customer.name} · 采购喜好思维导图</strong>
          <span className="s">
            {customer.orders} 单 · {customer.lines} 行 · 点击品类节点可折叠/展开分支，点击商品查看习惯
          </span>
        </div>
        <div className="oa-seg">
          <button type="button" className="oa-seg-btn" onClick={() => setZoom((z) => Math.max(0.7, +(z - 0.15).toFixed(2)))}>
            缩小
          </button>
          <button type="button" className="oa-seg-btn" onClick={() => setZoom(1)}>
            {Math.round(zoom * 100)}%
          </button>
          <button type="button" className="oa-seg-btn" onClick={() => setZoom((z) => Math.min(1.5, +(z + 0.15).toFixed(2)))}>
            放大
          </button>
        </div>
      </div>

      <div className="cg-svg-scroll">
        <svg
          width={Math.round(layout.width * zoom)}
          height={Math.round(layout.height * zoom)}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          className="cg-svg"
        >
          {/* 根节点 -> 品类连线 */}
          {layout.catNodes.map((cn) => {
            const sx = layout.root.x + layout.root.w;
            const sy = layout.root.y + layout.root.h / 2;
            const tx = cn.x;
            const ty = cn.y + cn.h / 2;
            const mx = (sx + tx) / 2;
            return (
              <path
                key={`e-root-${cn.name}`}
                d={`M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`}
                fill="none"
                stroke={cn.color}
                strokeOpacity={0.45}
                strokeWidth={Math.min(4.5, 1.5 + cn.count * 0.4)}
              />
            );
          })}

          {/* 品类 -> 商品连线 */}
          {layout.catNodes.map((cn) =>
            cn.items.map((it) => {
              const sx = cn.x + cn.w;
              const sy = cn.y + cn.h / 2;
              const tx = it.x;
              const ty = it.y + it.h / 2;
              const mx = (sx + tx) / 2;
              const active = picked?.item.key === it.data.key;
              return (
                <path
                  key={`e-item-${cn.name}-${it.data.key}`}
                  d={`M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`}
                  fill="none"
                  stroke={cn.color}
                  strokeOpacity={active ? 0.95 : 0.35}
                  strokeWidth={active ? 2.6 : 1.5}
                />
              );
            }),
          )}

          {/* 客户根节点 */}
          <g>
            <rect
              x={layout.root.x}
              y={layout.root.y}
              width={layout.root.w}
              height={layout.root.h}
              rx={14}
              fill="#1d4ed8"
              className="cg-node-shadow"
            />
            <text x={layout.root.x + 14} y={layout.root.y + 27} fill="#fff" fontSize={14} fontWeight={700}>
              {truncate(customer.name, 11)}
            </text>
            <text x={layout.root.x + 14} y={layout.root.y + 47} fill="rgba(255,255,255,0.85)" fontSize={11.5}>
              {customer.orders} 单 · {customer.topCategories.length} 类偏好
            </text>
          </g>

          {/* 品类分支节点 */}
          {layout.catNodes.map((cn) => (
            <g key={`n-cat-${cn.name}`} className="cg-node" onClick={() => toggleCat(cn.name)}>
              <rect
                x={cn.x}
                y={cn.y}
                width={cn.w}
                height={cn.h}
                rx={10}
                fill="#fff"
                stroke={cn.color}
                strokeWidth={1.6}
              />
              <circle cx={cn.x + 14} cy={cn.y + cn.h / 2} r={4.5} fill={cn.color} />
              <text x={cn.x + 25} y={cn.y + 18} fill="#0f172a" fontSize={12.5} fontWeight={600}>
                {truncate(cn.name, 7)}
              </text>
              <text x={cn.x + 25} y={cn.y + 32} fill="#64748b" fontSize={11}>
                {cn.count} 行 {cn.collapsed ? '· 已收起' : ''}
              </text>
            </g>
          ))}

          {/* 商品叶节点 */}
          {layout.catNodes.map((cn) =>
            cn.items.map((it) => {
              const active = picked?.item.key === it.data.key;
              const noteBadge = it.data.notes[0] ? ` · ${truncate(it.data.notes[0], 10)}` : '';
              return (
                <g
                  key={`n-item-${cn.name}-${it.data.key}`}
                  className="cg-node"
                  onClick={() => setPicked({ cat: cn.name, item: it.data })}
                >
                  <rect
                    x={it.x}
                    y={it.y}
                    width={it.w}
                    height={it.h}
                    rx={9}
                    fill={active ? '#eff6ff' : '#fff'}
                    stroke={active ? '#2563eb' : '#dbe3ef'}
                    strokeWidth={active ? 1.8 : 1}
                  />
                  <text x={it.x + 12} y={it.y + 22} fill="#0f172a" fontSize={12.5} fontWeight={600}>
                    {truncate(it.data.name, 12)}
                  </text>
                  <text x={it.x + it.w - 12} y={it.y + 22} textAnchor="end" fill="#475569" fontSize={11.5}>
                    {`${it.data.count}次 · ${fmtNum(it.data.totalQty)}${it.data.unit}${noteBadge}`}
                  </text>
                </g>
              );
            }),
          )}
        </svg>
      </div>

      {picked && (
        <div className="cg-picked-strip">
          <span className="st ok">{picked.cat}</span>
          <strong>{picked.item.name}</strong>
          {picked.item.spec && <span className="s">{picked.item.spec}</span>}
          <span>累计 {picked.item.count} 次 · {fmtNum(picked.item.totalQty)} {picked.item.unit}</span>
          <span>预估 {fmtMoney(picked.item.amount)}</span>
          {picked.item.notes.length > 0 && (
            <span className="cg-note-tag">常见要求：{picked.item.notes.join(' / ')}</span>
          )}
        </div>
      )}
    </div>
  );
}

/* ===== 视图 2：客户 ⇄ 品类 ⇄ 商品 交互关系链 ===== */
function RelationChainGraph({ data }: { data: AnalyticsData }) {
  const { graph } = data.preferences;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const activeId = hoveredId || selectedId;

  const layout = useMemo(() => {
    const colX = [24, 340, 626];
    const colW = [208, 176, 250];
    const rowGap = 12;
    const nodeH = 44;

    const placeCol = <T extends { id: string }>(items: T[], colIdx: number) => {
      const h = items.length * (nodeH + rowGap);
      return { items, h, x: colX[colIdx], w: colW[colIdx] };
    };

    const cols = [
      placeCol(graph.customers, 0),
      placeCol(graph.categories, 1),
      placeCol(graph.products, 2),
    ];
    const maxH = Math.max(320, ...cols.map((c) => c.h)) + 64;

    const pos = new Map<string, { x: number; y: number; w: number; h: number; kind: 'cust' | 'cat' | 'prod' }>();
    const kinds: Array<'cust' | 'cat' | 'prod'> = ['cust', 'cat', 'prod'];
    cols.forEach((col, ci) => {
      const topPad = Math.max(46, (maxH - col.h) / 2 + 12);
      col.items.forEach((it, idx) => {
        pos.set(it.id, {
          x: col.x,
          y: topPad + idx * (nodeH + rowGap),
          w: col.w,
          h: nodeH,
          kind: kinds[ci],
        });
      });
    });

    return { width: 900, height: maxH, pos };
  }, [graph]);

  const highlight = useMemo(() => {
    if (!activeId) return null;
    const nodes = new Set<string>([activeId]);
    const edgeIdx = new Set<number>();

    if (activeId.startsWith('cust:')) {
      const linkedProds = new Set<string>();
      const linkedCats = new Set<string>();
      graph.edges.forEach((e, idx) => {
        if (e.kind === 'cust-cat' && e.from === activeId) {
          linkedCats.add(e.to);
          nodes.add(e.to);
          edgeIdx.add(idx);
        }
        if (e.kind === 'cust-prod' && e.from === activeId) {
          linkedProds.add(e.to);
          nodes.add(e.to);
        }
      });
      graph.edges.forEach((e, idx) => {
        if (e.kind === 'cat-prod' && linkedCats.has(e.from) && linkedProds.has(e.to)) {
          edgeIdx.add(idx);
        }
      });
    } else if (activeId.startsWith('cat:')) {
      graph.edges.forEach((e, idx) => {
        if (e.kind === 'cust-cat' && e.to === activeId) {
          nodes.add(e.from);
          edgeIdx.add(idx);
        }
        if (e.kind === 'cat-prod' && e.from === activeId) {
          nodes.add(e.to);
          edgeIdx.add(idx);
        }
      });
    } else if (activeId.startsWith('prod:')) {
      const linkedCusts = new Set<string>();
      const linkedCats = new Set<string>();
      graph.edges.forEach((e, idx) => {
        if (e.kind === 'cat-prod' && e.to === activeId) {
          linkedCats.add(e.from);
          nodes.add(e.from);
          edgeIdx.add(idx);
        }
        if (e.kind === 'cust-prod' && e.to === activeId) {
          linkedCusts.add(e.from);
          nodes.add(e.from);
        }
      });
      graph.edges.forEach((e, idx) => {
        if (e.kind === 'cust-cat' && linkedCusts.has(e.from) && linkedCats.has(e.to)) {
          edgeIdx.add(idx);
        }
      });
    }
    return { nodes, edgeIdx };
  }, [activeId, graph]);

  const catColor = useMemo(() => {
    const m = new Map<string, string>();
    graph.categories.forEach((c, i) => m.set(c.id, PALETTE[i % PALETTE.length]));
    return m;
  }, [graph.categories]);

  const inspector = useMemo(() => {
    if (!activeId) return null;
    if (activeId.startsWith('cust:')) {
      const c = graph.customers.find((x) => x.id === activeId);
      const related = graph.edges
        .filter((e) => e.kind === 'cust-prod' && e.from === activeId)
        .map((e) => ({ prod: graph.products.find((p) => p.id === e.to), e }))
        .filter((x) => x.prod)
        .sort((a, b) => b.e.weight - a.e.weight);
      return c
        ? {
            kind: '客户画像',
            title: c.label,
            sub: `${c.orders} 单 · ${c.lines} 行 · 预估 ${fmtMoney(c.amount)}`,
            rows: related.map((r) => ({
              left: r.prod!.label,
              right: `${r.e.weight} 次 · ${fmtNum(r.e.qty || 0)} ${r.prod!.unit}`,
            })),
          }
        : null;
    }
    if (activeId.startsWith('cat:')) {
      const cat = graph.categories.find((x) => x.id === activeId);
      const custs = graph.edges
        .filter((e) => e.kind === 'cust-cat' && e.to === activeId)
        .map((e) => ({ cust: graph.customers.find((c) => c.id === e.from), e }))
        .filter((x) => x.cust)
        .sort((a, b) => b.e.weight - a.e.weight);
      return cat
        ? {
            kind: '品类关系',
            title: cat.label,
            sub: `${cat.skuCount} 款动销 · ${cat.count} 行 · 预估 ${fmtMoney(cat.amount)}`,
            rows: custs.map((r) => ({
              left: r.cust!.label,
              right: `${r.e.weight} 行`,
            })),
          }
        : null;
    }
    const p = graph.products.find((x) => x.id === activeId);
    const buyers = graph.edges
      .filter((e) => e.kind === 'cust-prod' && e.to === activeId)
      .map((e) => ({ cust: graph.customers.find((c) => c.id === e.from), e }))
      .filter((x) => x.cust)
      .sort((a, b) => b.e.weight - a.e.weight);
    return p
      ? {
          kind: '单品流向',
          title: p.label,
          sub: `${p.category} · ${p.orderCount} 单 · 共 ${fmtNum(p.totalQty)} ${p.unit}`,
          rows: buyers.map((r) => ({
            left: r.cust!.label,
            right: `${r.e.weight} 次 · ${fmtNum(r.e.qty || 0)} ${p.unit}`,
          })),
        }
      : null;
  }, [activeId, graph]);

  const drawEdges = graph.edges
    .map((e, idx) => ({ e, idx }))
    .filter(({ e }) => e.kind === 'cust-cat' || e.kind === 'cat-prod');

  return (
    <div className="cg-rel-grid">
      <div className="pn cg-canvas-wrap">
        <div className="cg-canvas-bar">
          <div className="cg-canvas-title">
            <strong>客户 ⇄ 品类 ⇄ 热销商品 关系链</strong>
            <span className="s">悬停或点击任意节点，高亮完整上下游采购链路</span>
          </div>
          {selectedId && (
            <button type="button" className="btn sm" onClick={() => setSelectedId(null)}>
              取消锁定
            </button>
          )}
        </div>

        <div className="cg-svg-scroll">
          <svg width={layout.width} height={layout.height} viewBox={`0 0 ${layout.width} ${layout.height}`} className="cg-svg">
            {/* 列头 */}
            <text x={24} y={24} fill="#64748b" fontSize={12} fontWeight={600}>客户（{graph.customers.length}）</text>
            <text x={340} y={24} fill="#64748b" fontSize={12} fontWeight={600}>偏好品类（{graph.categories.length}）</text>
            <text x={626} y={24} fill="#64748b" fontSize={12} fontWeight={600}>热销单品（{graph.products.length}）</text>

            {/* 连线 */}
            {drawEdges.map(({ e, idx }) => {
              const a = layout.pos.get(e.from);
              const b = layout.pos.get(e.to);
              if (!a || !b) return null;
              const sx = a.x + a.w;
              const sy = a.y + a.h / 2;
              const tx = b.x;
              const ty = b.y + b.h / 2;
              const mx = (sx + tx) / 2;
              const isLit = !highlight || highlight.edgeIdx.has(idx);
              const color = e.kind === 'cust-cat' ? catColor.get(e.to) || '#2563eb' : catColor.get(e.from) || '#2563eb';
              return (
                <path
                  key={`rel-e-${idx}`}
                  d={`M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`}
                  fill="none"
                  stroke={color}
                  strokeOpacity={isLit ? (highlight ? 0.85 : 0.32) : 0.06}
                  strokeWidth={Math.min(6, 1.4 + e.weight * 0.6)}
                  style={{ transition: 'stroke-opacity 160ms ease' }}
                />
              );
            })}

            {/* 客户节点 */}
            {graph.customers.map((c) => {
              const p = layout.pos.get(c.id)!;
              const dim = highlight && !highlight.nodes.has(c.id);
              const isSel = activeId === c.id;
              return (
                <g
                  key={c.id}
                  className="cg-node"
                  style={{ opacity: dim ? 0.25 : 1, transition: 'opacity 160ms ease' }}
                  onMouseEnter={() => setHoveredId(c.id)}
                  onMouseLeave={() => setHoveredId(null)}
                  onClick={() => setSelectedId(selectedId === c.id ? null : c.id)}
                >
                  <rect
                    x={p.x}
                    y={p.y}
                    width={p.w}
                    height={p.h}
                    rx={10}
                    fill={isSel ? '#eff6ff' : '#fff'}
                    stroke={isSel ? '#2563eb' : '#cbd5e1'}
                    strokeWidth={isSel ? 2 : 1}
                  />
                  <text x={p.x + 12} y={p.y + 19} fill="#0f172a" fontSize={12.5} fontWeight={600}>
                    {truncate(c.label, 12)}
                  </text>
                  <text x={p.x + 12} y={p.y + 34} fill="#64748b" fontSize={11}>
                    {c.orders} 单 · {c.lines} 行
                  </text>
                </g>
              );
            })}

            {/* 品类节点 */}
            {graph.categories.map((c) => {
              const p = layout.pos.get(c.id)!;
              const color = catColor.get(c.id) || '#2563eb';
              const dim = highlight && !highlight.nodes.has(c.id);
              const isSel = activeId === c.id;
              return (
                <g
                  key={c.id}
                  className="cg-node"
                  style={{ opacity: dim ? 0.25 : 1, transition: 'opacity 160ms ease' }}
                  onMouseEnter={() => setHoveredId(c.id)}
                  onMouseLeave={() => setHoveredId(null)}
                  onClick={() => setSelectedId(selectedId === c.id ? null : c.id)}
                >
                  <rect
                    x={p.x}
                    y={p.y}
                    width={p.w}
                    height={p.h}
                    rx={10}
                    fill={isSel ? `${color}18` : '#fff'}
                    stroke={color}
                    strokeWidth={isSel ? 2.2 : 1.3}
                  />
                  <circle cx={p.x + 14} cy={p.y + p.h / 2} r={4.5} fill={color} />
                  <text x={p.x + 25} y={p.y + 19} fill="#0f172a" fontSize={12.5} fontWeight={600}>
                    {truncate(c.label, 8)}
                  </text>
                  <text x={p.x + 25} y={p.y + 34} fill="#64748b" fontSize={11}>
                    {c.skuCount} 款 · {c.count} 行
                  </text>
                </g>
              );
            })}

            {/* 商品节点 */}
            {graph.products.map((prod) => {
              const p = layout.pos.get(prod.id)!;
              const dim = highlight && !highlight.nodes.has(prod.id);
              const isSel = activeId === prod.id;
              return (
                <g
                  key={prod.id}
                  className="cg-node"
                  style={{ opacity: dim ? 0.25 : 1, transition: 'opacity 160ms ease' }}
                  onMouseEnter={() => setHoveredId(prod.id)}
                  onMouseLeave={() => setHoveredId(null)}
                  onClick={() => setSelectedId(selectedId === prod.id ? null : prod.id)}
                >
                  <rect
                    x={p.x}
                    y={p.y}
                    width={p.w}
                    height={p.h}
                    rx={10}
                    fill={isSel ? '#eff6ff' : '#fff'}
                    stroke={isSel ? '#2563eb' : '#cbd5e1'}
                    strokeWidth={isSel ? 2 : 1}
                  />
                  <text x={p.x + 12} y={p.y + 19} fill="#0f172a" fontSize={12.5} fontWeight={600}>
                    {truncate(prod.label, 14)}
                  </text>
                  <text x={p.x + 12} y={p.y + 34} fill="#64748b" fontSize={11}>
                    {prod.orderCount} 单 · {fmtNum(prod.totalQty)} {prod.unit}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      {/* 右侧关联详情卡 */}
      <aside className="pn cg-inspector">
        {inspector ? (
          <>
            <div className="pn-hd">
              <div>
                <span className="st ok">{inspector.kind}</span>
                <h2 style={{ marginTop: 6 }}>{inspector.title}</h2>
                <div className="s" style={{ marginTop: 2 }}>{inspector.sub}</div>
              </div>
            </div>
            <div className="cg-inspector-list">
              {inspector.rows.length === 0 ? (
                <div className="s">暂无直接关联明细</div>
              ) : (
                inspector.rows.map((r) => (
                  <div key={r.left} className="cg-inspector-row">
                    <span>{r.left}</span>
                    <b>{r.right}</b>
                  </div>
                ))
              )}
            </div>
          </>
        ) : (
          <div className="cg-inspector-empty">
            <strong>点击或悬停左侧节点</strong>
            <p className="s">可查看单个客户的偏好清单、品类的核心买家，或某款热销单品被哪几家食堂常订。</p>
          </div>
        )}
      </aside>
    </div>
  );
}

export default function CustomerGraphPage() {
  const { showToast } = useApp();
  const navigate = useNavigate();
  const [mode, setMode] = useState<'mindmap' | 'relation'>('mindmap');
  const [scope, setScope] = useState<'active' | 'confirmed'>('active');
  const [query, setQuery] = useState('');
  const [selectedName, setSelectedName] = useState('');
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<AnalyticsData | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    analyticsApi
      .get(scope)
      .then((res) => {
        if (!alive) return;
        setData(res);
        setSelectedName((prev) =>
          res.preferences.customers.some((c) => c.name === prev)
            ? prev
            : res.preferences.customers[0]?.name || '',
        );
      })
      .catch((err) => {
        if (alive) showToast(err instanceof Error ? err.message : '加载客户图谱失败', 'err');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [scope, showToast]);

  const filteredCustomers = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.preferences.customers || []).filter((c) => !q || c.name.toLowerCase().includes(q));
  }, [data, query]);

  const activeCustomer = useMemo(
    () =>
      filteredCustomers.find((c) => c.name === selectedName) ||
      filteredCustomers[0] ||
      data?.preferences.customers[0] ||
      null,
    [filteredCustomers, selectedName, data],
  );

  return (
    <div className="an-page">
      <div className="ph">
        <h1>客户喜好图谱</h1>
        <span className="s">独立拆解单客偏好思维导图与「客户 ⇄ 品类 ⇄ 商品」关系链</span>
        <div className="ph-acts">
          <div className="oa-seg" role="tablist" aria-label="图谱模式">
            <button
              type="button"
              className={`oa-seg-btn ${mode === 'mindmap' ? 'active' : ''}`}
              onClick={() => setMode('mindmap')}
            >
              喜好思维导图
            </button>
            <button
              type="button"
              className={`oa-seg-btn ${mode === 'relation' ? 'active' : ''}`}
              onClick={() => setMode('relation')}
            >
              客户关系链
            </button>
          </div>
          <div className="oa-seg" role="tablist" aria-label="统计口径">
            <button
              type="button"
              className={`oa-seg-btn ${scope === 'active' ? 'active' : ''}`}
              onClick={() => setScope('active')}
            >
              含待审核
            </button>
            <button
              type="button"
              className={`oa-seg-btn ${scope === 'confirmed' ? 'active' : ''}`}
              onClick={() => setScope('confirmed')}
            >
              仅已确认
            </button>
          </div>
          <button type="button" className="btn" onClick={() => navigate('/sales-rank')}>
            ← 销量排行
          </button>
        </div>
      </div>

      {loading && !data ? (
        <section className="pn" style={{ padding: 48, textAlign: 'center', color: 'var(--s)' }}>
          正在生成客户喜好图谱…
        </section>
      ) : !data || data.preferences.customers.length === 0 ? (
        <section className="pn" style={{ padding: 48, textAlign: 'center', color: 'var(--s)' }}>
          当前口径下暂无客户订单数据，可切换「含待审核」查看。
        </section>
      ) : mode === 'mindmap' ? (
        <div className="cg-mind-grid">
          <aside className="pn cg-cust-side">
            <div className="pn-hd">
              <input
                className="in"
                style={{ width: '100%' }}
                placeholder="搜索客户…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div className="cg-cust-list">
              {filteredCustomers.map((c) => (
                <button
                  key={c.name}
                  type="button"
                  className={`cg-cust-btn ${activeCustomer?.name === c.name ? 'active' : ''}`}
                  onClick={() => setSelectedName(c.name)}
                >
                  <div className="cg-cust-name">{c.name}</div>
                  <div className="cg-cust-meta">
                    <span>{c.orders} 单 · {c.lines} 行</span>
                    <span>{c.topCategories.length} 类偏好</span>
                  </div>
                </button>
              ))}
            </div>
          </aside>

          <section className="pn" style={{ minWidth: 0 }}>
            {activeCustomer && <CustomerMindMap customer={activeCustomer} />}
          </section>
        </div>
      ) : (
        <RelationChainGraph data={data} />
      )}
    </div>
  );
}
