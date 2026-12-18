import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { opsApi } from '../api/client';
import { Modal } from '../components/Modal';
import { useApp } from '../context/AppContext';
import type { PorkCut } from '../types';
import { CARCASS_JIN, analyzePork, fmtNum, fmtYuan, halfStep, purchaseOptions } from '../utils/porkMath';

export default function PorkPage() {
  const { ops, reload, showToast } = useApp();
  const navigate = useNavigate();

  const [cuts, setCuts] = useState<PorkCut[]>([]);
  const [chosenHeads, setHeads] = useState(0);
  const [whole, setWhole] = useState(11.8);
  const [workers, setWorkers] = useState<string>('');
  const [manual, setManual] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [warnSaveOpen, setWarnSaveOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!ops) return;
    const nextCuts = ops.pork.map((c) => ({ ...c }));
    const isManual = Boolean(ops.saved && ops.manual && !ops.legacy);
    setCuts(nextCuts);
    setWhole(ops.whole || 11.8);
    setWorkers(ops.workers != null ? String(ops.workers) : '');
    setManual(isManual);
    if (isManual) setHeads(halfStep(ops.heads));
  }, [ops]);

  const heads = manual ? chosenHeads : Math.min(analyzePork(cuts, 0, whole).full, 100000);
  const analysis = useMemo(() => analyzePork(cuts, heads, whole), [cuts, heads, whole]);
  if (!ops) return null;

  const perKg = ops.kgPerProcessor || 300;
  const options = purchaseOptions(cuts, whole, heads);
  const current = options.find(item => item.plan.heads === analysis.heads)!;
  const lowest = options.find(item => item.lowest);
  const quote = (value: number | null) => value === null ? '待询价' : fmtYuan(value);
  const procWeight = (analysis.heads * CARCASS_JIN) / 2;
  const neededWorkers = Math.ceil(procWeight / perKg);
  const buyDate = (() => {
    const d = new Date(ops.day + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  })();

  const activeCount = analysis.rows.filter((x) => x.need > 0 || (x.cut.stock || 0) > 0 || (x.cut.arrival || 0) > 0).length;
  const visibleRows = analysis.rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => showAll || !activeCount || row.need > 0 || (row.cut.stock || 0) > 0 || (row.cut.arrival || 0) > 0);
  const maxBar = Math.max(...visibleRows.map(({ row }) => Math.max(row.need, row.out + (row.cut.stock || 0) + (row.cut.arrival || 0))), 10);

  const usedPct = analysis.totalOut > 0 ? Math.round(analysis.utilRate * 100) : 0;
  const wastePct = analysis.totalOut > 0 ? Math.max(0, 100 - usedPct) : 0;

  const persist = async () => {
    setSaving(true);
    try {
      await opsApi.savePork({
        day: ops.day,
        workers: workers.trim() === '' ? null : Math.max(0, Math.round(Number(workers))),
        whole,
        manual,
        heads: halfStep(heads),
        pork: cuts.map((c) => ({ name: c.name, rate: c.rate, stock: c.stock || 0, arrival: c.arrival || 0, price: c.price, factor: c.factor })),
      });
      await reload(ops.day, true);
      setWarnSaveOpen(false);
      showToast('已保存当天采购方案', 'ok');
    } catch (e) {
      showToast((e as Error).message, 'err');
    } finally {
      setSaving(false);
    }
  };

  const exportCsv = () => {
    const rows = [
      ['项目', '数量', '单价', '说明'],
      ['采购估算', '含部位补购', '默认报价为模拟值', quote(current.total)],
      ...analysis.rows.filter(row => row.short > 0).map(row => [row.cut.name, fmtNum(row.short) + ' 斤', row.cut.price > 0 ? row.cut.price + ' 元/斤' : '待询价', '待补购']),
      ['猪白条', `${fmtNum(analysis.heads)} 头（${fmtNum(analysis.heads * 2)} 片 / ${fmtNum(analysis.heads * CARCASS_JIN)} 斤）`, `${whole} 元/斤`, fmtYuan(analysis.base)],
      ['订单总需求', `${fmtNum(analysis.totalNeed)} 斤`, '—', `切出 ${fmtNum(analysis.totalOut)} 斤 · 多出 ${fmtNum(analysis.totalSurplus)} 斤`],
      ['采购 / 配送日', buyDate, '配送日', ops.day],
      ['加工人数', workers ? `${workers} 人` : `建议 ${neededWorkers} 人`, '风险评估', analysis.risk.badge],
    ];
    const csv = '\ufeff' + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.download = `白条采购-${ops.day}.csv`;
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const halvesCount = Math.min(Math.round(analysis.heads * 2), 10);

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="ph">
        <h1>白条测算</h1>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginRight: 'auto', fontSize: 13.5, color: 'var(--s)' }}>
          <span>配送日期</span>
          <input type="date" className="in" value={ops.day} onChange={(e) => e.target.value && reload(e.target.value, true)} />
        </label>
        <button type="button" className="btn sm" onClick={() => setSourcesOpen(true)}>订单明细</button>
        <button type="button" className="btn sm" onClick={() => navigate('/cuts')}>分割标准</button>
        <button type="button" className="btn sm" onClick={exportCsv}>导出</button>
        <button
          type="button"
          className="btn sm pri"
          disabled={saving}
          onClick={() => (analysis.risk.level === 'high' ? setWarnSaveOpen(true) : persist())}
        >
          保存方案
        </button>
      </div>

      <section className="pn">
        <div className="pn-hd" style={{ gap: 16 }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontWeight: 500 }}>采购头数</span>
            <button type="button" className="btn sm" onClick={() => { setManual(true); setHeads(halfStep(heads - 0.5)); }}>
              −0.5
            </button>
            <input
              type="number"
              className="in"
              style={{ width: 78, textAlign: 'right' }}
              min={0}
              max={100000}
              step={0.5}
              value={heads}
              onChange={(e) => {
                setManual(true);
                setHeads(halfStep(Number(e.target.value)));
              }}
            />
            <button type="button" className="btn sm" onClick={() => { setManual(true); setHeads(halfStep(heads + 0.5)); }}>
              +0.5
            </button>
          </div>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span>单价(元/斤)</span>
            <input
              type="number"
              className="in"
              style={{ width: 82, textAlign: 'right' }}
              min={0.01}
              step={0.01}
              value={whole}
              onChange={(e) => setWhole(Number(e.target.value) || 0)}
            />
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span>加工人数</span>
            <input
              type="number"
              className="in"
              style={{ width: 88, textAlign: 'right' }}
              min={0}
              step={1}
              value={workers}
              placeholder={`建议 ${neededWorkers}`}
              onChange={(e) => setWorkers(e.target.value)}
            />
          </label>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            {analysis.full > 0 && Math.abs(analysis.full - analysis.heads) > 1e-6 && (
              <button type="button" className="btn sm" onClick={() => { setManual(true); setHeads(analysis.full); }}>
                白条优先 {fmtNum(analysis.full)} 头
              </button>
            )}
            {manual && (
              <button type="button" className="btn sm" onClick={() => { setManual(false); setHeads(analysis.full); }}>
                自动
              </button>
            )}
          </div>
        </div>

        <div style={{ padding: 16, display: 'grid', gap: 14 }}>
          {analysis.totalGap > 0 && <div className="pn-sc">
            <table>
              <thead><tr><th>采购方案</th><th className="num">白条金额</th><th className="num">另购部位 / 金额</th><th className="num">预计富余</th><th className="num">加工人数</th><th className="num">采购估算</th><th>选择</th></tr></thead>
              <tbody>{options.map(({plan,extraCost,total,lowest: minimum}) => {
                const active = plan.heads === analysis.heads;
                return <tr key={plan.heads}>
                  <td>{!plan.heads ? '全部按部位买' : fmtNum(plan.heads) + ' 头白条' + (plan.totalShort ? ' + 补购' : '')}</td>
                  <td className="num">{plan.heads && whole <= 0 ? '待询价' : fmtYuan(plan.base)}</td>
                  <td className="num">{fmtNum(plan.totalShort)} 斤 / {quote(extraCost)}</td>
                  <td className="num">{fmtNum(plan.totalSurplus)} 斤</td>
                  <td className="num">{Math.ceil(plan.heads * CARCASS_JIN / 2 / perKg)} 人</td>
                  <td className="num">{minimum && <span className="st ok">支出最低</span>} <strong>{quote(total)}</strong></td>
                  <td><button className={active ? 'btn sm pri' : 'btn sm'} aria-pressed={active}
                    onClick={() => {setManual(true); setHeads(plan.heads);}}>{active ? '当前方案' : '选用'}</button></td>
                </tr>;
              })}</tbody>
            </table>
            {options.some(o => o.plan.heads === analysis.full && o.plan.totalShort > 0) &&
              <p>部分部位出成率为零或采购头数已达上限，剩余缺口需单独补购。</p>}
            {lowest && <p className="purchase-summary">
              按半头测算，覆盖 {Math.round(analysis.full * 2) + 1} 种组合。
              {lowest.plan.heads ? `买 ${fmtNum(lowest.plan.heads)} 头白条` : '按部位单买'}
              {lowest.plan.heads > 0 && lowest.plan.totalShort > 0 ? `，另购 ${fmtNum(lowest.plan.totalShort)} 斤` : ''}
              ，预计支出 <strong>{quote(lowest.total)}</strong>
              {current.total != null && lowest.total != null && current.total - lowest.total >= 0.005 &&
                `，比当前方案少支出 ${quote(current.total - lowest.total)}`}。
            </p>}
            <p className="s">按部位均可补购估算，默认报价为模拟值，未计加工费和余货价值。请核实货源，保存方案不会下单。</p>
            {analysis.totalShort > 0 && <strong>待补购　{analysis.rows.filter(row => row.short > 0).map(row => row.cut.name + ' ' + fmtNum(row.short) + ' 斤').join('、')}</strong>}
          </div>}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', gap: 12 }}>
            <div style={{ padding: 12, borderRadius: 10, border: '1px solid var(--l)', background: '#fcfdff' }}>
              <div style={{ fontSize: 12, color: 'var(--s)' }}>买白条</div>
              <div style={{ fontSize: 24, fontWeight: 700 }}>{fmtNum(analysis.heads)} <small style={{ fontSize: 13, fontWeight: 500 }}>头</small></div>
              <div style={{ display: 'flex', gap: 4, alignItems: 'center', minHeight: 16, marginTop: 4 }}>
                {Array.from({ length: halvesCount }).map((_, idx) => (
                  <span key={idx} style={{ width: 10, height: 14, borderRadius: '3px 6px 6px 3px', background: 'var(--g)' }} />
                ))}
                {Math.round(analysis.heads * 2) > 10 && <span style={{ fontSize: 11, color: 'var(--gh)' }}>+{Math.round(analysis.heads * 2) - 10}片</span>}
                {analysis.heads === 0 && <span style={{ fontSize: 12, color: 'var(--s)' }}>0 片</span>}
              </div>
            </div>

            <div style={{ padding: 12, borderRadius: 10, border: '1px solid var(--l)', background: '#fcfdff' }}>
              <div style={{ fontSize: 12, color: 'var(--s)' }}>含补购估算</div>
              <div style={{ fontSize: 24, fontWeight: 700 }}>{quote(current.total)}</div>
              <div style={{ fontSize: 12, color: 'var(--s)', marginTop: 4 }}>{whole} 元/斤 · {fmtNum(analysis.heads * CARCASS_JIN)} 斤</div>
            </div>

            <div style={{ padding: 12, borderRadius: 10, border: '1px solid var(--l)', background: '#fcfdff' }}>
              <div style={{ fontSize: 12, color: 'var(--s)' }}>订单要 / 切出</div>
              <div style={{ fontSize: 24, fontWeight: 700 }}>
                {fmtNum(analysis.totalNeed)} <small style={{ fontSize: 13, fontWeight: 500 }}>/ {fmtNum(analysis.totalOut)} 斤</small>
              </div>
              <div style={{ fontSize: 12, color: 'var(--s)', marginTop: 4 }}>{buyDate} 采购 · 建议 {neededWorkers} 人</div>
            </div>
          </div>

          <div
            style={{
              padding: 14,
              borderRadius: 10,
              border: '1px solid',
              borderColor: analysis.risk.level === 'high' ? '#fecaca' : analysis.risk.level === 'medium' ? '#fde68a' : analysis.risk.level === 'low' ? '#bbf7d0' : 'var(--l)',
              background: analysis.risk.level === 'high' ? '#fff5f5' : analysis.risk.level === 'medium' ? '#fffbeb' : analysis.risk.level === 'low' ? '#f0fdf4' : '#f8fafc',
              display: 'grid',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className={`st ${analysis.risk.level === 'high' ? 'hot' : analysis.risk.level === 'low' ? 'ok' : 'w'}`}>
                {analysis.risk.badge}
              </span>
              <strong>{analysis.risk.title}</strong>
            </div>
            <div style={{ display: 'flex', height: 24, borderRadius: 8, overflow: 'hidden', background: '#e2e8f0', fontSize: 12, fontWeight: 600 }}>
              <div style={{ width: `${usedPct}%`, background: '#15803d', color: '#fff', display: 'grid', placeItems: 'center', overflow: 'hidden' }}>
                {usedPct >= 14 ? `有用 ${usedPct}%` : ''}
              </div>
              <div style={{ width: `${wastePct}%`, background: '#f87171', color: '#fff', display: 'grid', placeItems: 'center', overflow: 'hidden' }}>
                {wastePct >= 14 ? `多出 ${wastePct}% (${fmtNum(analysis.totalSurplus)}斤)` : ''}
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="pn">
        <div className="pn-hd">
          <h2 style={{ marginRight: 'auto' }}>{showAll || !activeCount ? '全部 13 个部位分布' : `今日需求部位（${activeCount} 项）`}</h2>
          {activeCount > 0 && activeCount < cuts.length && (
            <button type="button" className="btn sm" onClick={() => setShowAll((v) => !v)}>
              {showAll ? `只看有需求 (${activeCount})` : '展开全部 13 部位'}
            </button>
          )}
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              setWhole(ops.standard.whole);
              setCuts((prev) =>
                prev.map((c, idx) => ({
                  ...c,
                  rate: ops.standard.pork[idx].rate,
                  factor: ops.standard.pork[idx].factor,
                  price: ops.standard.pork[idx].price,
                })),
              );
              setManual(false);
              showToast('已套用最新分割标准', 'ok');
            }}
          >
            套用最新标准
          </button>
        </div>

        <div>
          {visibleRows.map(({ row, index }) => {
            const coverVal = Math.min(row.need, row.out + (row.cut.stock || 0) + (row.cut.arrival || 0));
            const coverPct = Math.min(100, (coverVal / maxBar) * 100);
            const extraPct = Math.min(100 - coverPct, (row.extra / maxBar) * 100);
            const needPct = Math.min(100, (row.need / maxBar) * 100);
            const spike = analysis.bottleneck?.cut.name === row.cut.name && analysis.risk.level === 'high';
            return (
              <div
                key={row.cut.name}
                className="oa-pork-row"
                style={{
                  background: spike ? '#fff8f8' : 'transparent',
                }}
              >
                <div>
                  <b>{row.cut.name}</b> <small style={{ color: 'var(--s)' }}>{row.cut.rate}%</small>
                </div>
                <div style={{ display: 'grid', gap: 4 }}>
                  <div style={{ position: 'relative', height: 14, borderRadius: 999, background: '#eef2f7', overflow: 'hidden', display: 'flex' }}>
                    <div style={{ width: `${coverPct}%`, background: row.short > 1e-6 ? '#f59e0b' : 'var(--g)' }} />
                    {row.extra > 1e-6 && <div style={{ width: `${extraPct}%`, background: '#fca5a5' }} />}
                    {row.need > 0 && <div style={{ position: 'absolute', left: `${needPct}%`, top: 0, bottom: 0, width: 2, background: '#1c283a' }} />}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--s)' }}>
                    <span>需 {fmtNum(row.need)} 斤</span>
                    <span>切 {fmtNum(row.out)} 斤</span>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--s)' }}>
                    库存
                    <input
                      type="number"
                      className="in"
                      style={{ width: 76, textAlign: 'right' }}
                      min={0}
                      step={0.01}
                      value={row.cut.stock || 0}
                      onChange={(e) => {
                        const v = Math.max(0, Number(e.target.value) || 0);
                        setCuts((prev) => prev.map((c, i) => (i === index ? { ...c, stock: v } : c)));
                      }}
                    />
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--s)' }}>
                    到货
                    <input
                      type="number"
                      className="in"
                      style={{ width: 76, textAlign: 'right' }}
                      min={0}
                      step={0.01}
                      value={row.cut.arrival || 0}
                      onChange={(e) => {
                        const v = Math.max(0, Number(e.target.value) || 0);
                        setCuts((prev) => prev.map((c, i) => (i === index ? { ...c, arrival: v } : c)));
                      }}
                    />
                  </label>
                </div>
                <div style={{ textAlign: 'right' }}>
                  {row.short > 1e-6 ? (
                    <span className="st w">缺 {fmtNum(row.short)}</span>
                  ) : row.extra > 1e-6 ? (
                    <span className="st">多 {fmtNum(row.extra)}</span>
                  ) : row.need > 0 ? (
                    <span className="st ok">刚好</span>
                  ) : (
                    <span className="st">—</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <Modal open={sourcesOpen} title={`需求来源 · ${ops.day}`} onClose={() => setSourcesOpen(false)}>
        <div className="pn-sc">
          <table>
            <thead>
              <tr><th>客户</th><th>商品</th><th>原数量</th><th>部位与重量</th></tr>
            </thead>
            <tbody>
              {[...ops.issues, ...ops.sources].length ? (
                [...ops.issues, ...ops.sources].map((x, idx) => (
                  <tr key={idx}>
                    <td>{x.customer}</td>
                    <td>{x.name}</td>
                    <td>{x.qty} {x.unit}</td>
                    <td>{x.cut ? `${x.cut} · ${'jin' in x && typeof x.jin === 'number' && x.jin ? fmtNum(x.jin) + ' 斤' : '重量待核对'}` : '部位待核对'}</td>
                  </tr>
                ))
              ) : (
                <tr><td colSpan={4} style={{ textAlign: 'center', color: 'var(--s)' }}>当天没有相关的已确认明细</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </Modal>

      <Modal
        open={warnSaveOpen}
        title="浪费预警 · 确认保存？"
        size="sm"
        onClose={() => setWarnSaveOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setWarnSaveOpen(false)}>取消</button>
            <button type="button" className="btn pri" disabled={saving} onClick={persist}>仍要保存</button>
          </>
        }
      >
        <p style={{ marginBottom: 8 }}>{analysis.risk.title}</p>
        <p style={{ fontSize: 13, color: 'var(--s)' }}>确定按 {fmtNum(analysis.heads)} 头白条保存 {ops.day} 的采购方案吗？</p>
      </Modal>
    </div>
  );
}
