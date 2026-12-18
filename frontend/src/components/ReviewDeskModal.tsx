import { conversion } from '../utils/packConversion';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ordersApi } from '../api/client';
import { useApp } from '../context/AppContext';
import type { Order, OrderLine, Product, ReconcileResult } from '../types';
import { normalizeDeliveryDate } from '../utils/workflow';
import { Modal } from './Modal';
import { ProductPickerPopover } from './ProductPickerPopover';

interface Entry {
  i: number;
  line: OrderLine;
  base: OrderLine;
  valid: boolean;
  choices: Product[];
  product: Product | null;
  reason: string;
  ai?: boolean;
  edited?: boolean;
  added?: boolean;
}

export interface PaperContext {
  image: Blob;
  crossed: string[];
  groups: Array<{ date: string; lines: OrderLine[] }>;
  current: { date: string; lines: OrderLine[] };
  dayStates?: Array<'queued' | 'matching' | 'ready' | 'saved'>;
  prematched?: Array<{ index: number; choices: Product[]; pick: number; reason: string; level: string; ai?: boolean }> | null;
  onReviewDone?: (data: Array<{ index: number; choices: Product[]; pick: number; reason: string; level: string; ai?: boolean }>) => void;
  switchTo: (g: { date: string; lines: OrderLine[] }) => void;
}

interface Props {
  source: Order;
  paper?: PaperContext | null;
  focusIndex?: number;
  onClose: () => void;
  onSaved: (saved: Order) => void;
}

const rawTitle = (l: OrderLine) => String(l.raw || l.name || '').split('|').slice(0, 3).join(' ').trim();
const isMissing = (l: OrderLine) => !l.code || !(Number(l.qty) > 0) || !l.unit.trim();
const fmt2 = (n: number) => Number(n.toFixed(2)).toString();

export function ReviewDeskModal({ source, paper, focusIndex = -1, onClose, onSaved }: Props) {
  const { showToast } = useApp();
  const [order, setOrder] = useState<Order>(() => structuredClone(source));
  const [entries, setEntries] = useState<Entry[]>(() =>
    source.lines.map((line, i) => ({
      i,
      line: structuredClone(line),
      base: structuredClone(line),
      valid: line.resolved,
      choices: [],
      product: null,
      reason: '',
    })),
  );
  const [audit, setAudit] = useState<ReconcileResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState('');
  const [onlyPending, setOnlyPending] = useState(false);
  const [editorIdx, setEditorIdx] = useState(-1);
  const [saving, setSaving] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [imgUrl, setImgUrl] = useState('');

  // Draft values inside expanded inline editor
  const [draftLine, setDraftLine] = useState<OrderLine | null>(null);
  const [draftProduct, setDraftProduct] = useState<Product | null>(null);
  const [draftFactor, setDraftFactor] = useState('');
  const [draftPrice, setDraftPrice] = useState('');
  const [draftWhy, setDraftWhy] = useState('');
  const [draftUseSub, setDraftUseSub] = useState(false);

  // Floating product picker popover state
  const [picker, setPicker] = useState<{
    open: boolean;
    idx: number;
    anchor: HTMLElement | null;
    inEditor: boolean;
  }>({ open: false, idx: -1, anchor: null, inEditor: false });

  const sunny = Boolean(order.original?.length);
  const locked = order.status === '已确认';
  const seqRef = useRef(0);

  useEffect(() => {
    if (!paper?.image) return;
    const u = URL.createObjectURL(paper.image);
    setImgUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [paper?.image]);

  const runReconcile = async (nextOrder: Order, nextEntries: Entry[]) => {
    const ticket = ++seqRef.current;
    setLoading(true);
    setLoadErr('');
    try {
      const res = await ordersApi.reconcile({ ...nextOrder, lines: nextEntries.map((e) => e.line) });
      if (ticket !== seqRef.current) return;
      setAudit(res);
      if (focusIndex >= 0 && focusIndex < nextEntries.length && !locked) {
        openEditor(focusIndex, nextEntries, res);
      }
    } catch (e) {
      if (ticket === seqRef.current) setLoadErr((e as Error).message || '对账失败');
    } finally {
      if (ticket === seqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    const nextOrder = structuredClone(source);
    const baseEntries: Entry[] = source.lines.map((line, i) => ({
      i,
      line: structuredClone(line),
      base: structuredClone(line),
      valid: line.resolved,
      choices: [],
      product: null,
      reason: '',
    }));
    setOrder(nextOrder);
    setEntries(baseEntries);
    setAudit(null);
    setLoadErr('');
    setOnlyPending(false);
    setEditorIdx(-1);
    setPicker({ open: false, idx: -1, anchor: null, inEditor: false });

    (async () => {
      if (Boolean(nextOrder.original?.length)) {
        await runReconcile(nextOrder, baseEntries);
        return;
      }
      const ticket = ++seqRef.current;
      const applyReview = (data: Array<{ index: number; choices: Product[]; pick: number; reason: string; level: string; ai?: boolean }>) => {
        const next = baseEntries.map((e) => ({ ...e }));
        for (const r of data) {
          const e = next[r.index];
          if (!e) continue;
          const p = r.choices[r.pick] || r.choices[0] || null;
          e.reason = r.reason;
          e.choices = r.choices;
          e.product = p;
          e.ai = r.ai;
          if (p) {
            const line = { ...e.line, name: p.name, spec: p.spec, code: p.code, unit: e.line.unit || p.unit };
            e.line = line;
            e.valid = !isMissing(line);
          }
        }
        setEntries(next);
        if (focusIndex >= 0 && focusIndex < next.length && nextOrder.status !== '已确认') {
          openEditor(focusIndex, next, null);
        }
      };

      if (paper?.prematched) {
        applyReview(paper.prematched);
        setLoading(false);
        return;
      }

      setLoading(true);
      try {
        const pending = nextOrder.lines.some((l) => !l.resolved);
        const safeOrder = nextOrder.id ? nextOrder : { ...nextOrder, id: 'tmp-' + crypto.randomUUID().slice(0, 12) };
        const data = pending ? await ordersApi.review(safeOrder) : [];
        if (ticket !== seqRef.current) return;
        paper?.onReviewDone?.(data);
        applyReview(data);
      } catch (e) {
        if (ticket === seqRef.current) setLoadErr((e as Error).message || '匹配失败，可手动选品');
      } finally {
        if (ticket === seqRef.current) setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.id]);

  const isProblem = (e: Entry) => (sunny ? Boolean(audit?.rows[e.i]?.blocked.length) : !e.valid);

  const openEditor = (idx: number, list = entries, currentAudit = audit) => {
    const e = list[idx];
    if (!e) return;
    if (editorIdx === idx) {
      setEditorIdx(-1);
      return;
    }
    const a = currentAudit?.rows[idx];
    setEditorIdx(idx);
    setDraftLine({ ...e.line });
    setDraftProduct(e.product);
    setDraftPrice(a?.price || '');
    setDraftFactor(e.line.charge?.factor || '');
    setDraftWhy(e.line.charge?.why || '');
    setDraftUseSub(Boolean(e.line.charge?.useSubtotal));
  };

  const updateLiveDraft = (patch: Partial<OrderLine>, prod?: Product | null) => {
    if (!draftLine || editorIdx < 0) return;
    const nextLine: OrderLine = { ...draftLine, ...patch };
    const nextProd = prod !== undefined ? prod : draftProduct;
    setDraftLine(nextLine);
    if (prod !== undefined) setDraftProduct(prod);
    setEntries((prev) =>
      prev.map((e, i) =>
        i === editorIdx
          ? {
              ...e,
              line: {
                ...nextLine,
                qty: Number(nextLine.qty) || 0,
                resolved: !isMissing(nextLine),
                charge: sunny ? { price: draftPrice, factor: draftFactor, why: draftWhy, useSubtotal: draftUseSub } : null,
              },
              product: nextProd,
              valid: !isMissing(nextLine),
              edited: true,
              added: false,
            }
          : e,
      ),
    );
  };

  const applyPick = (p: Product) => {
    const idx = picker.idx;
    if (picker.inEditor && draftLine) {
      updateLiveDraft({ name: p.name, spec: p.spec, code: p.code, unit: p.unit || draftLine.unit }, p);
      if (sunny && order.original[idx]) {
        const r = order.original[idx];
        setDraftPrice(p.unit === r.单位 ? r.单价 || '' : '');
        setDraftFactor('');
        setDraftWhy('');
        setDraftUseSub(false);
      }
      setPicker({ open: false, idx: -1, anchor: null, inEditor: false });
      showToast(`已选商品：${p.name}${p.unit ? `（${p.unit}）` : ''}`, 'ok');
      return;
    }

    // Quick pick directly from collapsed row -> also syncs unit immediately!
    const next = entries.map((e, i) => {
      if (i !== idx) return e;
      const line: OrderLine = { ...e.line, name: p.name, spec: p.spec, code: p.code, unit: p.unit || e.line.unit, resolved: true };
      const clean = !isMissing(line);
      return {
        ...e,
        line,
        product: p,
        edited: true,
        valid: clean,
        reason: clean ? '' : e.reason || '请补齐数量和单位',
      };
    });
    setEntries(next);
    setPicker({ open: false, idx: -1, anchor: null, inEditor: false });
    showToast(`已选商品：${p.name}${p.unit ? `（${p.unit}）` : ''}`, 'ok');
  };

  const pendingList = useMemo(() => entries.filter(isProblem), [entries, audit]);
  const missingCount = useMemo(() => entries.filter((e) => isMissing(e.line)).length, [entries]);
  const visibleEntries = useMemo(() => entries.filter((e) => !onlyPending || isProblem(e)), [entries, onlyPending, audit]);

  const closeEditor = async () => {
    const idx = editorIdx;
    setEditorIdx(-1);
    if (sunny && idx >= 0 && draftLine) {
      const next = entries.map((e, i) =>
        i === idx
          ? {
              ...e,
              line: {
                ...e.line,
                charge: { price: draftPrice, factor: draftFactor, why: draftWhy, useSubtotal: draftUseSub },
              },
            }
          : e,
      );
      setEntries(next);
      await runReconcile(order, next);
    }
  };

  const saveOrder = async (confirm: boolean) => {
    const normalizedDate = normalizeDeliveryDate(order.date);
    if (normalizedDate !== order.date) {
      setOrder((prev) => ({ ...prev, date: normalizedDate }));
    }
    if (confirm && (!order.customer.trim() || !normalizedDate.trim())) {
      showToast('请填写客户和计划送达日期', 'warn');
      return;
    }
    setSaving(true);
    try {
      const payload: Order = {
        ...order,
        date: normalizedDate,
        id: order.id || 'ord-' + crypto.randomUUID().slice(0, 12),
        status: confirm ? '已确认' : '待审核',
        lines: entries.map((e) => {
          const resolved = !sunny && confirm ? !isMissing(e.line) : !isProblem(e);
          return {
            ...e.line,
            resolved,
            doubt: sunny || resolved || isMissing(e.line) ? '' : String(e.reason || '推荐商品待核对').slice(0, 200),
          };
        }),
      };
      const saved = await ordersApi.save(payload);
      onSaved(saved);
      showToast(confirm ? '整单已确认' : '已保存，待审核', 'ok');
    } catch (e) {
      showToast((e as Error).message, 'err');
    } finally {
      setSaving(false);
    }
  };

  const pickerEntry = picker.idx >= 0 ? entries[picker.idx] : null;
  const hasApprovedOverride = entries.some((e) => Boolean(e.line.charge?.why?.trim()));
  const incons = Boolean(sunny && audit && (!audit.consistent || (Number(audit.diff) !== 0 && !hasApprovedOverride)));

  return (
    <Modal
      open
      title={sunny ? '阳光订单对账' : '整单核对'}
      size="xl"
      onClose={onClose}
      footer={
        locked ? (
          <button type="button" className="btn" onClick={onClose}>关闭</button>
        ) : (
          <>
            <button type="button" className="btn" onClick={onClose}>取消</button>
            <button type="button" className="btn" disabled={loading || saving} onClick={() => saveOrder(false)}>
              保存待审核
            </button>
            <button
              type="button"
              className="btn pri"
              disabled={loading || saving || (sunny ? pendingList.length > 0 || incons : missingCount > 0)}
              onClick={() => saveOrder(true)}
            >
              {sunny
                ? pendingList.length
                  ? `处理剩余 ${pendingList.length} 项`
                  : `确认整单 ${entries.length} 项`
                : missingCount
                  ? `待补全 ${missingCount} 项`
                  : `确认整单 ${entries.length} 项`}
            </button>
          </>
        )
      }
    >
      <div style={{ display: 'grid', gap: 12 }}>
        {paper && paper.groups.length > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--s)' }}>按识别日期分单</span>
            <div className="oa-seg" role="tablist" aria-label="识别日期切换" style={{ flexWrap: 'wrap' }}>
              {paper.groups.map((g, i) => {
                const active = g === paper.current;
                const st = paper.dayStates?.[i];
                return (
                  <button
                    key={i}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`oa-seg-btn ${active ? 'active' : ''}`}
                    onClick={() => paper.switchTo(g)}
                  >
                    <span>{g.date || '日期待定'}</span>
                    <span className="oa-seg-cnt">{g.lines.length}</span>
                    {st === 'matching' && (
                      <span className="oa-pulse-dot" style={{ width: 7, height: 7 }} title="后台 AI 匹配中…" />
                    )}
                    {st === 'ready' && !active && (
                      <span style={{ color: 'var(--ok)', fontSize: 12, fontWeight: 700 }} title="已预匹配完成，点击秒开">✓</span>
                    )}
                    {st === 'saved' && (
                      <span style={{ color: 'var(--ok)', fontSize: 11, fontWeight: 600 }}>已存</span>
                    )}
                  </button>
                );
              })}
            </div>
            {paper.dayStates?.some((s) => s === 'matching' || s === 'queued') && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--gh)', fontWeight: 500 }}>
                <span className="oa-pulse-dot" style={{ width: 7, height: 7 }} />
                其余日期后台预匹配中…
              </span>
            )}
          </div>
        )}
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
            客户
            <input className="in" style={{ width: 170 }} disabled={locked} value={order.customer} placeholder="输入客户或学校" onChange={(e) => setOrder({ ...order, customer: e.target.value })} />
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
            计划送达
            <input
              className="in"
              style={{ width: 172 }}
              disabled={locked}
              value={order.date}
              placeholder="如 12-18 或 2026-12-18 06:30"
              onChange={(e) => setOrder({ ...order, date: e.target.value })}
              onBlur={() => {
                const fixed = normalizeDeliveryDate(order.date);
                if (fixed !== order.date) setOrder((prev) => ({ ...prev, date: fixed }));
              }}
            />
          </label>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            <button
              type="button"
              className={`btn sm ${onlyPending ? 'pri' : ''}`}
              disabled={!pendingList.length || editorIdx >= 0}
              onClick={() => { setOnlyPending((v) => !v); setEditorIdx(-1); }}
            >
              {onlyPending ? '显示全部' : `只看提示 ${pendingList.length}`}
            </button>
            {paper && !locked && (
              <button
                type="button"
                className="btn sm"
                disabled={loading || editorIdx >= 0}
                onClick={() => {
                  const line: OrderLine = { raw: '手工补录', code: '', name: '', spec: '', qty: 1, unit: '', note: '', resolved: false };
                  const next = [...entries, { i: entries.length, line, base: { ...line }, valid: false, choices: [], product: null, reason: '', added: true }];
                  setEntries(next);
                  openEditor(next.length - 1, next, audit);
                }}
              >
                + 补录商品
              </button>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <span className="st">共 {entries.length} 项</span>
          <span className="st ok">已匹配 {entries.filter((e) => e.line.code).length} 项</span>
          <span className={`st ${pendingList.length ? 'w' : 'ok'}`}>
            {pendingList.length ? `请留意 ${pendingList.length} 项` : '全部已核对'}
          </span>
          {sunny && audit && (
            <>
              <span className="st">平台总价 ¥{audit.expected}</span>
              <span className="st">内部合计 ¥{audit.total}</span>
              <span className={`st ${incons ? 'w' : 'ok'}`}>差额 ¥{audit.diff}</span>
            </>
          )}
        </div>

        {loadErr && <div style={{ color: 'var(--am)', fontSize: 13 }}>{loadErr}</div>}

        <div className={`oa-review-split ${paper ? 'with-paper' : ''}`}>
          {paper && (
            <aside className="pn oa-review-paper">
              <div className="pn-hd" style={{ padding: '8px 12px' }}>
                <strong style={{ marginRight: 'auto', fontSize: 13 }}>订单原图</strong>
                <button type="button" className="btn sm" onClick={() => setZoom((z) => Math.max(1, z - 0.5))}>缩小</button>
                <button type="button" className="btn sm" onClick={() => setZoom((z) => Math.min(3, z + 0.5))}>放大</button>
                <button type="button" className="btn sm" onClick={() => setZoom(1)}>还原</button>
              </div>
              <div style={{ height: 390, overflow: 'auto', background: '#eef3f9', padding: 8 }}>
                {imgUrl && <img src={imgUrl} alt="订单原图" style={{ width: `${zoom * 100}%`, height: zoom === 1 ? '100%' : 'auto', objectFit: 'contain', display: 'block' }} />}
              </div>
            </aside>
          )}

          <div key={source.id} className="pn" style={{ animation: 'oa-route-in 180ms var(--ease-out) backwards' }}>
            {loading ? (
              <div>
                <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--l)', background: 'linear-gradient(90deg, #f8fbff 0%, #eff5ff 100%)', display: 'grid', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--gh)', fontSize: 13.5, fontWeight: 600 }}>
                    <span className="oa-pulse-dot" />
                    <span>{sunny ? `正在逐行对账（共 ${entries.length} 项）…` : `正在为 ${entries.length} 项明细智能匹配商品、规格与参考单价…`}</span>
                  </div>
                  <div className="oa-pulse-track">
                    <div className="oa-pulse-bar" />
                  </div>
                </div>
                <div className="pn-sc">
                  <table>
                    <thead><tr><th>序</th><th>识别原文</th><th>已选商品</th><th className="num">数量</th><th className="num">核对提示</th></tr></thead>
                    <tbody>
                      {entries.map((e, idx) => (
                        <tr key={idx}>
                          <td>{idx + 1}</td>
                          <td>{rawTitle(e.base) || '—'}</td>
                          <td><span className="skel-bar" style={{ width: `${60 + (idx % 3) * 12}%` }} /></td>
                          <td className="num">{e.line.qty}{e.line.unit}</td>
                          <td className="num"><span className="skel-bar" style={{ width: 64 }} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <div className="pn-sc" style={{ maxHeight: 480 }}>
                <table style={{ tableLayout: 'fixed', width: '100%' }}>
                  <thead>
                    <tr>
                      <th style={{ width: 54 }}>序</th>
                      <th style={{ width: '32%' }}>{sunny ? '平台商品' : '识别原文'}</th>
                      <th style={{ width: '28%' }}>已选商品（点击选品）</th>
                      <th className="num" style={{ width: 84 }}>数量</th>
                      <th className="num" style={{ width: 108 }}>{sunny ? '核算单价' : '参考单价'}</th>
                      <th className="num" style={{ width: 144 }}>核对提示</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleEntries.map((e) => {
                      const prob = isProblem(e);
                      const a = audit?.rows[e.i];
                      const hint = sunny
                        ? (a?.blocked[0] === '待人工复核' ? a.flags[0] : a?.blocked[0]) || '相符'
                        : isMissing(e.line)
                          ? '待补全'
                          : e.product && e.product.unit !== e.line.unit
                            ? `${e.line.unit} / ${e.product.unit}`
                            : e.reason?.startsWith('品名与单位一致')
                              ? '已匹配'
                              : e.reason || '已匹配';
                      const isEditing = editorIdx === e.i;

                      const refPrice = sunny
                        ? a?.price && (a.price !== '0' || !a.blocked.length)
                          ? `¥${a.price}/${e.line.unit}`
                          : '—'
                        : e.product?.fields?.参考单价 || '—';

                      return (
                        <FragmentRow
                          key={e.i}
                          entry={e}
                          prob={prob}
                          hint={hint}
                          refPrice={refPrice}
                          isEditing={isEditing}
                          locked={locked}
                          sunny={sunny}
                          onRowClick={() => !locked && openEditor(e.i)}
                          onQuickPick={(anchor) => setPicker({ open: true, idx: e.i, anchor, inEditor: false })}
                        />
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      {editorIdx >= 0 && entries[editorIdx] && draftLine && (
        <Modal
          open
          size="md"
          title={`编辑明细 · ${rawTitle(entries[editorIdx].base) || '手工补录商品'}`}
          onClose={() => void closeEditor()}
          footer={
            <>
              {paper && !entries[editorIdx].added && entries.length > 1 && (
                <button
                  type="button"
                  className="btn danger"
                  style={{ marginRight: 'auto' }}
                  onClick={() => {
                    const target = entries[editorIdx];
                    if (!window.confirm(`从本单移除「${rawTitle(target.base)}」？`)) return;
                    const next = entries.filter((x) => x.i !== target.i).map((x, idx) => ({ ...x, i: idx }));
                    setEntries(next);
                    setEditorIdx(-1);
                  }}
                >
                  移除误识别行
                </button>
              )}
              <button type="button" className="btn pri" onClick={() => void closeEditor()}>
                {sunny ? '应用并重新对账' : '完成'}
              </button>
            </>
          }
        >
          <div style={{ display: 'grid', gap: 18 }}>
            {sunny && order.original[editorIdx] && (() => {
              const rowAudit = audit?.rows[editorIdx];
              const origRow = order.original[editorIdx];
              const flags = rowAudit?.flags || [];
              const blocked = rowAudit?.blocked || [];
              const platUnit = origRow.单位 || '';
              const catUnit = draftProduct?.unit || rowAudit?.unit || draftLine.unit || platUnit;
              const origQty = Number(origRow.采购数量) || 0;
              const platPrice = Number(origRow.单价) || 0;
              const platSub = Number(origRow.品种小计) || +(platPrice * origQty).toFixed(2);
              const refPrice = draftProduct ? (draftProduct.price_cents == null ? null : draftProduct.price_cents / 100) : rowAudit?.ref != null ? Number(rowAudit.ref) : null;
              const {factor, different: unitDiff} = conversion(platUnit, origRow.净含量 || '', catUnit, draftProduct?.spec || draftLine.spec || '', origQty);
              const convQty = factor != null ? +(origQty * factor).toFixed(8) : draftLine.qty;
              const platPriceInCat = factor ? +(platPrice / factor).toFixed(12) : platPrice;
              const summary = `${origQty}${platUnit}（${origRow.净含量 || platUnit}） → ${convQty}${catUnit}（${draftLine.spec || catUnit}）`;
              const refPriceInPlat = refPrice != null && factor != null ? +(refPrice * factor).toFixed(4) : refPrice;
              const catSub = refPrice != null ? +(refPrice * convQty).toFixed(2) : null;
              const subDelta = catSub != null ? +(platSub - catSub).toFixed(2) : null;
              const priceDiff =
                unitDiff ||
                flags.includes('档案价不同') ||
                (refPriceInPlat != null && Math.abs(platPrice - refPriceInPlat) >= 0.005) ||
                blocked.some((b) => b.includes('单位') || b.includes('单价'));
              const subDiff = flags.includes('小计差异') || flags.includes('原表尾差') || blocked.includes('小计未对平');
              const calcSub = +(platPrice * origQty).toFixed(2);
              const tinyTail = Math.abs(calcSub - platSub) > 0 && Math.abs(calcSub - platSub) <= 0.025;

              const choosePlatform = () => {
                const nextUnit = catUnit || platUnit;
                const nextQty = factor != null ? convQty : origQty;
                const nextPrice = String(platPriceInCat);
                updateLiveDraft({ unit: nextUnit, qty: nextQty });
                setDraftFactor(unitDiff && factor != null ? String(factor) : '');
                setDraftPrice(nextPrice);
                setDraftUseSub(tinyTail);
                setDraftWhy(unitDiff ? '确认换算，按平台价结算' : '以阳光平台价为准');
                showToast(`已切换为「以阳光平台为准」：小计 ¥${fmt2(platSub)}`, 'ok');
              };

              const chooseCatalog = () => {
                if (refPrice == null) return;
                const nextUnit = catUnit || platUnit;
                const nextQty = factor != null ? convQty : origQty;
                updateLiveDraft({ unit: nextUnit, qty: nextQty });
                setDraftFactor(unitDiff && factor != null ? String(factor) : '');
                setDraftPrice(fmt2(refPrice));
                setDraftUseSub(false);
                setDraftWhy('以商品档案价为准');
                showToast(`已切换为「以商品档案价为准」：小计 ¥${catSub != null ? fmt2(catSub) : '—'}`, 'ok');
              };

              const chooseCalculated = () => {
                const nextUnit = catUnit || platUnit;
                const nextQty = factor != null ? convQty : origQty;
                updateLiveDraft({ unit: nextUnit, qty: nextQty });
                setDraftFactor(unitDiff && factor != null ? String(factor) : '');
                setDraftPrice(String(platPriceInCat));
                setDraftUseSub(false);
                setDraftWhy('按单价×数量结算');
                showToast(`已切换为「按单价×数量结算」：小计 ¥${fmt2(calcSub)}`, 'ok');
              };

              const activeChoice =
                draftWhy === '以商品档案价为准'
                  ? 'catalog'
                  : draftWhy === '以阳光平台价为准' || draftWhy === '确认换算，按平台价结算'
                    ? 'platform'
                    : draftWhy === '按单价×数量结算'
                      ? 'calc'
                      : '';

              return (
                <div style={{ display: 'grid', gap: 12 }}>
                  <div className="oa-review-kpis">
                    <div style={{ padding: '12px 14px', borderRadius: 12, background: '#f8fafc', border: '1px solid var(--l)' }}>
                      <div style={{ fontSize: 12, color: 'var(--s)', marginBottom: 4 }}>阳光平台价</div>
                      <strong style={{ fontSize: 19, color: 'var(--ink)' }}>
                        ¥{origRow.单价 || '—'}
                        <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--s)' }}> / {platUnit}</span>
                      </strong>
                      <div style={{ fontSize: 11.5, color: 'var(--s)', marginTop: 4 }}>
                        {origQty}{platUnit} · 小计 <b style={{ color: 'var(--ink)' }}>¥{fmt2(platSub)}</b>
                      </div>
                    </div>

                    <div
                      style={{
                        padding: '12px 14px',
                        borderRadius: 12,
                        background: priceDiff ? 'var(--a-bg)' : 'var(--ok-bg)',
                        border: `1px solid ${priceDiff ? 'rgba(194,94,0,0.24)' : 'rgba(5,150,105,0.22)'}`,
                      }}
                    >
                      <div style={{ fontSize: 12, color: 'var(--s)', marginBottom: 4 }}>
                        商品档案价 {priceDiff ? '· 有差异' : '· 一致'}
                      </div>
                      <strong style={{ fontSize: 19, color: priceDiff ? 'var(--am)' : 'var(--ok)' }}>
                        {refPrice != null ? `¥${fmt2(refPrice)}` : '未设参考价'}
                        {catUnit && <span style={{ fontSize: 12, fontWeight: 500 }}> / {catUnit}</span>}
                      </strong>
                      <div style={{ fontSize: 11.5, color: priceDiff ? 'var(--am)' : 'var(--ok)', marginTop: 4 }}>
                        {refPriceInPlat != null && unitDiff
                          ? `折合 ¥${fmt2(refPriceInPlat)}/${platUnit} · 小计 ¥${catSub != null ? fmt2(catSub) : '—'}`
                          : catSub != null
                            ? `${convQty}${catUnit} · 小计 ¥${fmt2(catSub)}`
                            : '请核对档案价'}
                      </div>
                    </div>

                    <div
                      style={{
                        padding: '12px 14px',
                        borderRadius: 12,
                        background: (subDelta && Math.abs(subDelta) >= 0.01) || subDiff ? 'var(--a-bg)' : '#f8fafc',
                        border: `1px solid ${(subDelta && Math.abs(subDelta) >= 0.01) || subDiff ? 'rgba(194,94,0,0.24)' : 'var(--l)'}`,
                      }}
                    >
                      <div style={{ fontSize: 12, color: 'var(--s)', marginBottom: 4 }}>差价对比（平台 − 档案）</div>
                      <strong style={{ fontSize: 19, color: subDelta && Math.abs(subDelta) >= 0.01 ? 'var(--am)' : 'var(--ok)' }}>
                        {subDelta != null
                          ? subDelta === 0
                            ? '¥0（一致）'
                            : `${subDelta > 0 ? '+' : ''}¥${fmt2(subDelta)}`
                          : '—'}
                      </strong>
                      <div style={{ fontSize: 11.5, color: 'var(--s)', marginTop: 4 }}>
                        {unitDiff && factor != null
                          ? `${summary}`
                          : tinyTail
                            ? `单价×数量 = ¥${fmt2(calcSub)}（差 ¥${fmt2(Math.abs(calcSub - platSub))}）`
                            : '同单位直接对比'}
                      </div>
                    </div>
                  </div>

                  {(priceDiff || subDiff || tinyTail) && (
                    <div
                      style={{
                        padding: '12px 14px',
                        borderRadius: 12,
                        background: '#f5f9ff',
                        border: '1px solid rgba(37,99,235,0.18)',
                        display: 'grid',
                        gap: 10,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                        <strong style={{ fontSize: 13, color: 'var(--ink)' }}>{unitDiff ? (factor ? '请确认规格替换及结算价' : '无法可靠换算，请核对规格并手动填写') : '请选择本行结算依据'}</strong>
                        {unitDiff && factor != null && (
                          <span className="st w">建议 {summary} · 按平台价每{catUnit} ¥{platPriceInCat}</span>
                        )}
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                        <button
                          type="button"
                          className={`btn sm ${activeChoice === 'platform' ? 'pri' : ''}`}
                          disabled={factor == null}
                          onClick={choosePlatform}
                        >
                          {unitDiff ? '确认换算并按平台价' : '以阳光平台为准'}（¥{fmt2(platSub)}）
                        </button>
                        {refPrice != null && catSub != null && (
                          <button
                            type="button"
                            className={`btn sm ${activeChoice === 'catalog' ? 'pri' : ''}`}
                            disabled={factor == null}
                            onClick={chooseCatalog}
                          >
                            以商品档案价为准（¥{fmt2(catSub)}）
                          </button>
                        )}
                        {tinyTail && (
                          <button
                            type="button"
                            className={`btn sm ${activeChoice === 'calc' ? 'pri' : ''}`}
                            disabled={factor == null}
                            onClick={chooseCalculated}
                          >
                            按单价×数量结算（¥{fmt2(calcSub)}）
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            <div style={{ display: 'grid', gap: 14 }}>
              <div style={{ display: 'grid', gap: 6 }}>
                <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>匹配商品档案（更换后自动同步单位）</span>
                <button
                  type="button"
                  className="btn"
                  style={{ width: '100%', height: 42, justifyContent: 'space-between', borderStyle: draftLine.code ? 'solid' : 'dashed' }}
                  onClick={(ev) => setPicker({ open: true, idx: editorIdx, anchor: ev.currentTarget, inEditor: true })}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: 600 }}>
                    {draftLine.code ? `${draftLine.name}${draftLine.spec ? ' · ' + draftLine.spec : ''}` : '+ 点击搜索并选择商品'}
                  </span>
                  <span style={{ color: 'var(--s)' }}>更换 ▾</span>
                </button>
              </div>

              <div className="oa-form-grid-2">
                <label style={{ display: 'grid', gap: 6, fontSize: 13, fontWeight: 500 }}>
                  <span>数量</span>
                  <input
                    type="number"
                    className="in"
                    style={{ width: '100%' }}
                    value={draftLine.qty}
                    onChange={(ev) => updateLiveDraft({ qty: Number(ev.target.value) })}
                  />
                </label>
                <label style={{ display: 'grid', gap: 6, fontSize: 13, fontWeight: 500 }}>
                  <span>单位</span>
                  <input
                    className="in"
                    style={{ width: '100%' }}
                    value={draftLine.unit}
                    onChange={(ev) => updateLiveDraft({ unit: ev.target.value })}
                  />
                </label>
              </div>

              <label style={{ display: 'grid', gap: 6, fontSize: 13, fontWeight: 500 }}>
                <span>加工或交付备注</span>
                <input
                  className="in"
                  style={{ width: '100%' }}
                  placeholder="切配要求、包装说明等"
                  value={draftLine.note}
                  onChange={(ev) => updateLiveDraft({ note: ev.target.value })}
                />
              </label>
            </div>

            {sunny && (
              <div style={{ padding: 16, borderRadius: 12, background: '#f8fafc', border: '1px solid var(--l)', display: 'grid', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <strong style={{ fontSize: 13.5 }}>对账核准参数</strong>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 500, color: 'var(--gh)', cursor: 'pointer' }}>
                    <input type="checkbox" checked={draftUseSub} onChange={(ev) => setDraftUseSub(ev.target.checked)} />
                    直接按平台小计 ¥{order.original[editorIdx]?.品种小计} 核准
                  </label>
                </div>
                <div className="oa-review-params-3">
                  <label style={{ display: 'grid', gap: 5, fontSize: 12.5, color: 'var(--s)' }}>
                    <span>内部单价（元）</span>
                    <input className="in" style={{ width: '100%' }} value={draftPrice} onChange={(ev) => setDraftPrice(ev.target.value)} />
                  </label>
                  <label style={{ display: 'grid', gap: 5, fontSize: 12.5, color: 'var(--s)' }}>
                    <span>单位折合率</span>
                    <input className="in" style={{ width: '100%' }} placeholder="如 1 或 0.5" value={draftFactor} onChange={(ev) => setDraftFactor(ev.target.value)} />
                  </label>
                  <label style={{ display: 'grid', gap: 5, fontSize: 12.5, color: 'var(--s)' }}>
                    <span>核准说明</span>
                    <input className="in" style={{ width: '100%' }} placeholder="如：按平台最新价确认" value={draftWhy} onChange={(ev) => setDraftWhy(ev.target.value)} />
                  </label>
                </div>
              </div>
            )}
          </div>
        </Modal>
      )}

      <ProductPickerPopover
        open={picker.open}
        anchorEl={picker.anchor}
        title={pickerEntry ? rawTitle(pickerEntry.base) : ''}
        currentCode={picker.inEditor ? draftLine?.code || '' : pickerEntry?.line.code || ''}
        initialQuery={(pickerEntry?.base.name || '').replace(/[?？()（）\[\]【】共总计]/g, '').trim()}
        initialChoices={pickerEntry?.choices}
        onPick={applyPick}
        onClose={() => setPicker({ open: false, idx: -1, anchor: null, inEditor: false })}
      />
    </Modal>
  );
}

function FragmentRow({
  entry,
  prob,
  hint,
  refPrice,
  isEditing,
  locked,
  sunny,
  onRowClick,
  onQuickPick,
}: {
  entry: Entry;
  prob: boolean;
  hint: string;
  refPrice: string;
  isEditing: boolean;
  locked: boolean;
  sunny: boolean;
  onRowClick: () => void;
  onQuickPick: (el: HTMLElement) => void;
}) {
  const { line: l, base } = entry;
  return (
    <tr style={{ cursor: locked ? 'default' : 'pointer', background: isEditing ? '#f1f6fe' : undefined }} onClick={onRowClick}>
      <td style={{ whiteSpace: 'nowrap', color: 'var(--s)' }}>{entry.i + 1}</td>
      <td>
        <div style={{ fontWeight: 500 }}>{rawTitle(base)}</div>
        {l.note && <div style={{ fontSize: 11.5, color: 'var(--s)' }}>{l.note}</div>}
      </td>
      <td style={{ overflow: 'hidden' }}>
        {locked || sunny ? (
          <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={l.name || '点击核对'}>
            {l.name || '点击核对'}
          </div>
        ) : (
          <button
            type="button"
            className="btn sm"
            title={l.code ? `${l.name}${l.spec && !l.name.includes(l.spec) ? ' · ' + l.spec : ''}` : '选择商品'}
            style={{
              maxWidth: '100%',
              overflow: 'hidden',
              border: l.code ? '1px solid transparent' : '1px dashed #9dc0f5',
              background: l.code ? 'transparent' : '#f0f7ff',
              color: l.code ? 'var(--ink)' : 'var(--gh)',
              paddingInline: 8,
            }}
            onClick={(ev) => {
              ev.stopPropagation();
              onQuickPick(ev.currentTarget);
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
              {l.code ? `${l.name}${l.spec && !l.name.includes(l.spec) ? ' · ' + l.spec : ''}` : '+ 选择商品'}
            </span>
            <span style={{ flex: 'none' }}>▾</span>
          </button>
        )}
      </td>
      <td className="num" style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{l.qty}{l.unit}</td>
      <td className="num" style={{ color: 'var(--s)', whiteSpace: 'nowrap' }}>{refPrice}</td>
      <td className="num" style={{ overflow: 'hidden' }}>
        <span className={`st ${prob ? 'w' : 'ok'}`} title={hint} style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {hint}
        </span>
      </td>
    </tr>
  );
}
