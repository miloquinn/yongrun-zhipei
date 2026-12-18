import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { analyticsApi } from '../api/client';
import { Modal } from '../components/Modal';
import { useApp } from '../context/AppContext';
import type { AnalyticsData, AnalyticsTopProduct } from '../types';

type SortKey = 'orderCount' | 'amount' | 'totalQty';

const CAT_COLORS = ['#2563eb', '#0f766e', '#d97706', '#7c3aed', '#e11d48', '#0284c7', '#65a30d', '#475569'];

function fmtMoney(v: number) {
  return v > 0
    ? '¥' + v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : '—';
}

function fmtNum(v: number) {
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
}

export default function SalesAnalyticsPage() {
  const { showToast } = useApp();
  const navigate = useNavigate();
  const [scope, setScope] = useState<'active' | 'confirmed'>('active');
  const [sortBy, setSortBy] = useState<SortKey>('orderCount');
  const [catFilter, setCatFilter] = useState('');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [detailProd, setDetailProd] = useState<AnalyticsTopProduct | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    analyticsApi
      .get(scope)
      .then((res) => {
        if (alive) setData(res);
      })
      .catch((err) => {
        if (alive) showToast(err instanceof Error ? err.message : '加载销量统计失败', 'err');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [scope, showToast]);

  const ranked = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return [...data.sales.topProducts]
      .filter((p) => (!catFilter || p.category === catFilter) && (!q || (p.name + p.code + p.category).toLowerCase().includes(q)))
      .sort((a, b) => b[sortBy] - a[sortBy] || b.orderCount - a.orderCount || a.name.localeCompare(b.name));
  }, [data, sortBy, catFilter, query]);

  const maxMetric = useMemo(() => {
    if (!ranked.length) return 1;
    return Math.max(1, ...ranked.map((p) => p[sortBy] || 0));
  }, [ranked, sortBy]);

  const catColorMap = useMemo(() => {
    const map = new Map<string, string>();
    (data?.sales.categories || []).forEach((c, idx) => map.set(c.name, CAT_COLORS[idx % CAT_COLORS.length]));
    return map;
  }, [data]);

  const maxDailyLines = useMemo(() => {
    if (!data?.sales.daily.length) return 1;
    return Math.max(1, ...data.sales.daily.map((d) => d.lines));
  }, [data]);

  const totalCatLines = useMemo(
    () => (data?.sales.categories || []).reduce((acc, c) => acc + c.lineCount, 0) || 1,
    [data],
  );

  return (
    <div className="an-page">
      <div className="ph">
        <h1>销量排行</h1>
        <span className="s">统计热销单品、品类结构与近期走势，辅助备货与选品</span>
        <div className="ph-acts">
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
          <button type="button" className="btn" onClick={() => navigate('/customer-graph')}>
            查看客户喜好图谱 →
          </button>
        </div>
      </div>

      {/* 核心指标 */}
      <div className="an-kpi-grid">
        <div className="an-kpi">
          <span>动销商品</span>
          <strong>{data?.summary.skus ?? '—'}</strong>
          <small>覆盖 {data?.sales.categories.length ?? 0} 个品类</small>
        </div>
        <div className="an-kpi">
          <span>统计单量</span>
          <strong>{data?.summary.orders ?? '—'}</strong>
          <small>已确认 {data?.summary.confirmed ?? 0} 单</small>
        </div>
        <div className="an-kpi">
          <span>下单品项行</span>
          <strong>{data?.summary.totalLines ?? '—'}</strong>
          <small>涉及 {data?.summary.customers ?? 0} 位客户</small>
        </div>
        <div className="an-kpi">
          <span>预估流水</span>
          <strong>{data ? fmtMoney(data.summary.totalAmount) : '—'}</strong>
          <small>按核准价或档案参考价估算</small>
        </div>
      </div>

      {loading && !data ? (
        <section className="pn" style={{ padding: 48, textAlign: 'center', color: 'var(--s)' }}>
          正在汇总销量排行…
        </section>
      ) : !data || data.sales.topProducts.length === 0 ? (
        <section className="pn" style={{ padding: 48, textAlign: 'center', color: 'var(--s)' }}>
          当前口径下暂无订单明细数据，可切换「含待审核」或先录入订单。
        </section>
      ) : (
        <>
          {/* TOP 3 领奖台 */}
          {ranked.length > 0 && (
            <div className="an-podium">
              {ranked.slice(0, 3).map((p, i) => (
                <button
                  key={p.key}
                  type="button"
                  className={`an-podium-card rank-${i + 1}`}
                  onClick={() => setDetailProd(p)}
                >
                  <div className="an-podium-top">
                    <span className={`an-medal m-${i + 1}`}>TOP {i + 1}</span>
                    <span className="an-cat-pill" style={{ color: catColorMap.get(p.category), borderColor: `${catColorMap.get(p.category)}33` }}>
                      {p.category}
                    </span>
                  </div>
                  <div className="an-podium-name">{p.name}</div>
                  {p.spec && <div className="an-podium-spec">{p.spec}</div>}
                  <div className="an-podium-stats">
                    <div>
                      <span>下单</span>
                      <b>{p.orderCount} 单</b>
                    </div>
                    <div>
                      <span>累计量</span>
                      <b>{fmtNum(p.totalQty)} {p.unit}</b>
                    </div>
                    <div>
                      <span>客户</span>
                      <b>{p.customerCount} 家</b>
                    </div>
                    <div>
                      <span>预估额</span>
                      <b>{fmtMoney(p.amount)}</b>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}

          {/* 热销商品排行主表 */}
          <section className="pn">
            <div className="pn-hd">
              <h2>热销商品排行榜</h2>
              <div className="oa-seg" role="tablist" aria-label="排序维度">
                {(
                  [
                    ['orderCount', '按下单次数'],
                    ['amount', '按预估金额'],
                    ['totalQty', '按采购数量'],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    className={`oa-seg-btn ${sortBy === k ? 'active' : ''}`}
                    onClick={() => setSortBy(k)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <select
                className="in"
                style={{ width: 136 }}
                aria-label="筛选品类"
                value={catFilter}
                onChange={(e) => setCatFilter(e.target.value)}
              >
                <option value="">全部品类</option>
                {data.sales.categories.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name} ({c.skuCount})
                  </option>
                ))}
              </select>
              <input
                className="in"
                style={{ width: 190 }}
                placeholder="搜商品名或编码…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            <div className="pn-sc">
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 58 }}>排名</th>
                    <th>商品 / 规格</th>
                    <th style={{ width: 112 }}>品类</th>
                    <th style={{ width: 220 }}>热度占比</th>
                    <th className="num" style={{ width: 86 }}>下单数</th>
                    <th className="num" style={{ width: 112 }}>累计数量</th>
                    <th className="num" style={{ width: 110 }}>预估金额</th>
                    <th className="num" style={{ width: 92 }}>采购客户</th>
                  </tr>
                </thead>
                <tbody>
                  {ranked.map((p, idx) => {
                    const pct = Math.max(4, Math.round(((p[sortBy] || 0) / maxMetric) * 100));
                    const color = catColorMap.get(p.category) || '#2563eb';
                    return (
                      <tr key={p.key} className="an-click-row" onClick={() => setDetailProd(p)}>
                        <td>
                          <span className={`an-rank-num ${idx < 3 ? `top-${idx + 1}` : ''}`}>{idx + 1}</span>
                        </td>
                        <td>
                          <div style={{ fontWeight: 600 }}>{p.name}</div>
                          <div className="s">{[p.spec, p.code].filter(Boolean).join(' · ') || '—'}</div>
                        </td>
                        <td>
                          <span className="an-cat-pill" style={{ color, borderColor: `${color}33`, background: `${color}0d` }}>
                            {p.category}
                          </span>
                        </td>
                        <td>
                          <div className="an-bar-track">
                            <i className="an-bar-fill" style={{ width: `${pct}%`, background: color }} />
                          </div>
                        </td>
                        <td className="num" style={{ fontWeight: 600 }}>{p.orderCount} 单</td>
                        <td className="num">{fmtNum(p.totalQty)} {p.unit}</td>
                        <td className="num" style={{ fontWeight: 600, color: 'var(--gh)' }}>{fmtMoney(p.amount)}</td>
                        <td className="num">
                          <span className="st">{p.customerCount} 家</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* 品类结构 + 近期走势 */}
          <div className="an-split">
            <section className="pn">
              <div className="pn-hd">
                <h2>品类销量分布</h2>
                <span className="s">按品项行占比</span>
              </div>
              <div className="an-cat-list">
                {data.sales.categories.map((c) => {
                  const pct = Math.round((c.lineCount / totalCatLines) * 100);
                  const color = catColorMap.get(c.name) || '#2563eb';
                  return (
                    <button
                      key={c.name}
                      type="button"
                      className={`an-cat-row ${catFilter === c.name ? 'active' : ''}`}
                      onClick={() => setCatFilter(catFilter === c.name ? '' : c.name)}
                    >
                      <div className="an-cat-row-head">
                        <span className="an-dot" style={{ background: color }} />
                        <b>{c.name}</b>
                        <span className="s">{c.skuCount} 款 · {c.lineCount} 行</span>
                        <span className="an-cat-pct">{pct}%</span>
                      </div>
                      <div className="an-bar-track">
                        <i className="an-bar-fill" style={{ width: `${Math.max(4, pct)}%`, background: color }} />
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="pn">
              <div className="pn-hd">
                <h2>近期配送日趋势与渠道</h2>
                <span className="s">最近 {data.sales.daily.length} 个有单日</span>
              </div>
              <div className="an-trend-wrap">
                {data.sales.daily.length === 0 ? (
                  <div className="s" style={{ padding: 20 }}>暂无带有效日期的订单</div>
                ) : (
                  <div className="an-trend-bars">
                    {data.sales.daily.map((d) => {
                      const h = Math.max(12, Math.round((d.lines / maxDailyLines) * 120));
                      return (
                        <div key={d.day} className="an-trend-col" title={`${d.day}：${d.orders} 单 / ${d.lines} 行`}>
                          <span className="an-trend-val">{d.lines}</span>
                          <div className="an-trend-bar-box">
                            <i style={{ height: `${h}px` }} />
                          </div>
                          <span className="an-trend-day">{d.day.slice(5)}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="an-source-row">
                  {data.sales.sources.map((s) => (
                    <div key={s.name} className="an-source-chip">
                      <span>{s.name}</span>
                      <b>{s.orders} 单 · {s.lines} 行</b>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>
        </>
      )}

      <Modal
        open={!!detailProd}
        onClose={() => setDetailProd(null)}
        title={detailProd ? `采购客户明细 · ${detailProd.name}` : ''}
      >
        {detailProd && (
          <div style={{ display: 'grid', gap: 14 }}>
            <div className="an-modal-meta">
              <span>品类：{detailProd.category}</span>
              <span>规格：{detailProd.spec || '—'}</span>
              <span>累计：{fmtNum(detailProd.totalQty)} {detailProd.unit}</span>
              <span>预估额：{fmtMoney(detailProd.amount)}</span>
            </div>
            <div className="pn-sc">
              <table>
                <thead>
                  <tr>
                    <th>客户名称</th>
                    <th className="num">下单次数</th>
                    <th className="num">累计采购量</th>
                    <th className="num">预估金额</th>
                  </tr>
                </thead>
                <tbody>
                  {detailProd.customers.map((c) => (
                    <tr key={c.name}>
                      <td style={{ fontWeight: 600 }}>{c.name}</td>
                      <td className="num">{c.count} 次</td>
                      <td className="num">{fmtNum(c.qty)} {detailProd.unit}</td>
                      <td className="num">{fmtMoney(c.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
