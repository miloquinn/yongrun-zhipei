import { Fragment, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { accountsApi, ordersApi } from '../api/client';
import { Modal } from '../components/Modal';
import { OrderProgress } from '../components/OrderProgress';
import { ReviewDeskModal } from '../components/ReviewDeskModal';
import { useApp } from '../context/AppContext';
import type { Order, OrderCheck } from '../types';
import { orderProblems, reviewGroup, workflowInfo } from '../utils/workflow';

const TABS = ['全部', '待审核', '集中核价', '单独处理', '可确认', '已确认', '草稿'] as const;
const ORIGINAL_COLS = [
  '流水号', '食堂', '配送商', '用餐对象', '配送日期', '配送时间', '订单总价', '品类',
  '品种', '品种代码', '品种类型', '规格等级', '指标说明', '品牌', '单位', '保质期',
  '净含量', '订单备注', '详情备注', '采购数量', '单价', '品种小计', '发货状态', '订单状态',
] as const;

export default function OrdersPage() {
  const { isAdmin, staff, orders, checks, reload, applySavedOrder, staffName, showToast } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  const filter = searchParams.get('filter') || '全部';
  const selectedId = searchParams.get('id') || '';

  const [q, setQ] = useState('');
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  useEffect(() => setCheckedIds(new Set()), [filter, q]);
  const [deskOrder, setDeskOrder] = useState<Order | null>(null);
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignee, setAssignee] = useState<number>(staff[0]?.id || 1);
  const [detailMode, setDetailMode] = useState<'summary' | 'full'>('summary');
  const [expandedRow, setExpandedRow] = useState<number | null>(null);

  useEffect(() => {
    setDetailMode('summary');
    setExpandedRow(null);
  }, [selectedId]);

  useEffect(() => {
    if (staff.length && !staff.some((u) => u.id === assignee)) setAssignee(staff[0].id);
  }, [staff, assignee]);

  const rows = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return orders
      .filter((o) => {
        if (filter === '阳光已核') return o.status === '已确认' && o.original?.length && o.receipts;
        if (filter === '需处理') return o.status === '待审核' && orderProblems(o, checks).blocked;
        if (['集中核价','单独处理','可确认'].includes(filter)) return reviewGroup(o, checks) === filter;
        if (filter !== '全部') return o.status === filter;
        return true;
      })
      .filter((o) => !kw || [o.customer, o.serial, o.id, ...o.lines.map((l) => l.name)].some((v) => String(v || '').toLowerCase().includes(kw)))
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [orders, checks, filter, q]);

  const selectedOrder = useMemo(() => orders.find((o) => o.id === selectedId) || null, [orders, selectedId]);

  const setFilter = (f: string) => {
    const next = new URLSearchParams(searchParams);
    if (f === '全部') next.delete('filter');
    else next.set('filter', f);
    setSearchParams(next);
  };

  const selectOrder = (id: string) => {
    const next = new URLSearchParams(searchParams);
    if (id) next.set('id', id);
    else next.delete('id');
    setSearchParams(next);
  };

  const [preview, setPreview] = useState<{order: Order; check: OrderCheck}[]>([]);
  const [excluded, setExcluded] = useState(new Set<string>());
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState<string[]>([]);
  const pending = rows.filter(order => order.status === '待审核' && (!checkedIds.size || checkedIds.has(order.id)));
  const priced = pending.filter(order => reviewGroup(order, checks) === '集中核价');
  const ready = pending.filter(order => reviewGroup(order, checks) === '可确认');
  const selected = preview.filter(item => !excluded.has(item.order.id));
  const batchConfirm = async (target: {order: Order; check: OrderCheck}[]) => {
    if (busy || !target.length) return;
    setBusy(true);
    const errors: string[] = [];
    let ok = 0;
    for (const {order: o, check} of target) {
      try {
        if (check.priceReview) await ordersApi.approvePrices(o, check.priceReview);
        else await ordersApi.save({ ...o, status: '已确认', lines: o.lines.map((l) => ({ ...l, resolved: true, doubt: '' })) });
        ok++;
      } catch (error) {
        errors.push(`${o.customer} · ${o.serial || o.id} · ${(error as Error).message}`);
      }
    }
    setFailures(errors);
    setPreview([]);
    setCheckedIds(new Set());
    try {
      await reload();
      showToast(`已确认 ${ok} 单` + (errors.length ? `，${errors.length} 单未确认` : ''), errors.length ? 'warn' : 'ok');
    } finally {
      setBusy(false);
    }
  };

  const tabCounts = useMemo(() => {
    const map: Record<string, number> = { 全部: orders.length, 待审核: 0, 集中核价: 0, 单独处理: 0, 可确认: 0, 核对中: 0, 已确认: 0, 草稿: 0 };
    for (const o of orders) {
      if (o.status === '待审核') {
        map['待审核']++;
        map[reviewGroup(o, checks)]++;
      } else if (o.status === '已确认') map['已确认']++;
      else if (o.status === '草稿') map['草稿']++;
    }
    return map;
  }, [orders, checks]);

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="ph">
        <h1>{filter === '阳光已核' ? '阳光已核订单' : '订单'}</h1>
        <span className="s">共 {rows.length} 单</span>
        <button type="button" className="btn" onClick={() => navigate('/scan')}>识别手写单</button>
        {isAdmin && <button type="button" className="btn" onClick={() => navigate('/import')}>导入阳光表格</button>}
        <button type="button" className="btn pri" onClick={() => navigate('/new')}>+ 新建订单</button>
      </div>

      <section className="pn">
        <div className="pn-hd" style={{ gap: 10 }}>
          <div className="oa-seg" role="tablist" aria-label="订单状态筛选">
            {TABS.map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={filter === t}
                className={`oa-seg-btn ${filter === t ? 'active' : ''}`}
                onClick={() => setFilter(t)}
              >
                <span>{t}</span>
                {tabCounts[t] > 0 && <span className="oa-seg-cnt">{tabCounts[t]}</span>}
              </button>
            ))}
          </div>
          <input className="in" style={{ width: 240, marginLeft: 'auto' }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索客户、订单号或商品…" />
          {checkedIds.size > 0 && isAdmin && (
            <button type="button" className="btn sm" onClick={() => setAssignOpen(true)}>分派 ({checkedIds.size})</button>
          )}
          <button type="button" className="btn sm" disabled={busy || !ready.length} onClick={() => batchConfirm(ready.map(order => ({order, check: checks[order.id]})))}>
            直接确认 {ready.length} 单
          </button>
        </div>
        {priced.length > 0 && <div className="pn-hd">
          <strong>{checkedIds.size ? '勾选中' : '当前列表'}有 {priced.length} 单仅档案价不同</strong>
          <span className="s">数量、单位、小计及总价已对平 · 共 {priced.reduce((sum,order) => sum + checks[order.id].lines.length, 0)} 处价差</span>
          <button className="btn pri sm" style={{marginLeft:'auto'}} disabled={busy} onClick={() => {
            setExcluded(new Set());
            setPreview(priced.map(order => ({order, check: checks[order.id]})));
          }}>集中核价</button>
        </div>}
        {!!failures.length && <div role="alert" className="pn-hd">
          <details open><summary>{failures.length} 单未确认，请核对后重试</summary>
            {failures.map(message => <div key={message}>{message}</div>)}
          </details>
          <button className="btn sm" onClick={() => setFailures([])}>收起</button>
        </div>}

        <div className="pn-sc">
          <table>
            <thead>
              <tr>
                <th style={{ width: 40 }}>
                  <input
                    type="checkbox"
                    checked={rows.length > 0 && rows.every((r) => checkedIds.has(r.id))}
                    onChange={(e) => setCheckedIds(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())}
                  />
                </th>
                <th>客户 / 订单号</th>
                <th>送达时间</th>
                <th>来源</th>
                <th className="num">商品</th>
                <th>负责人</th>
                <th>状态</th>
                <th className="num">操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', color: 'var(--s)', padding: 44 }}>
                    当前筛选条件下暂无订单
                  </td>
                </tr>
              ) : (
                rows.map((o) => {
                  const prob = o.status === '待审核' ? orderProblems(o, checks) : null;
                  return (
                    <tr key={o.id} style={{ cursor: 'pointer' }} onClick={() => selectOrder(o.id)}>
                      <td onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={checkedIds.has(o.id)}
                          onChange={(e) => {
                            const next = new Set(checkedIds);
                            if (e.target.checked) next.add(o.id);
                            else next.delete(o.id);
                            setCheckedIds(next);
                          }}
                        />
                      </td>
                      <td>
                        <div style={{ fontWeight: 600, color: 'var(--ink)' }}>{o.customer}</div>
                        <div style={{ fontFamily: 'monospace', fontSize: 12, color: 'var(--s)' }}>{o.serial || o.id.slice(0, 10)}</div>
                      </td>
                      <td style={{ color: 'var(--t)' }}>{o.date}</td>
                      <td>{o.source}</td>
                      <td className="num" style={{ fontWeight: 600 }}>{o.lines.length} 项</td>
                      <td style={{ color: 'var(--s)' }}>{staffName(o.assignee) || '—'}</td>
                      <td>
                        <span className={`st ${prob?.blocked ? 'w' : 'ok'}`}>{prob ? prob.text : workflowInfo(o).status}</span>
                      </td>
                      <td className="num" onClick={(e) => e.stopPropagation()}>
                        <button type="button" className="btn sm" onClick={() => setDeskOrder(o)}>
                          {o.status === '已确认' ? '查看' : '整单核对'}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {selectedOrder &&
        createPortal(
          <div className="drawer-backdrop" onClick={() => selectOrder('')}>
            <article className="drawer-panel wide" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
              <div className="modal-head">
                <h2>订单详情 · {selectedOrder.customer}</h2>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="btn sm" onClick={() => setDeskOrder(selectedOrder)}>
                    {selectedOrder.status === '已确认' ? '整单对账明细' : '进入整单核对'}
                  </button>
                  <button type="button" className="btn sm" onClick={() => selectOrder('')}>关闭</button>
                </div>
              </div>
              <div className="modal-body" style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
                <OrderProgress order={selectedOrder} />
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 10, padding: 14, background: '#f8fafc', borderRadius: 12, border: '1px solid var(--l)' }}>
                  <div><div style={{ fontSize: 12, color: 'var(--s)' }}>客户</div><b>{selectedOrder.customer}</b></div>
                  <div><div style={{ fontSize: 12, color: 'var(--s)' }}>送达时间</div><b>{selectedOrder.date}</b></div>
                  <div><div style={{ fontSize: 12, color: 'var(--s)' }}>来源 / 单号</div><b>{selectedOrder.source} {selectedOrder.serial || ''}</b></div>
                  <div><div style={{ fontSize: 12, color: 'var(--s)' }}>负责人</div><b>{staffName(selectedOrder.assignee) || '—'}</b></div>
                </div>

                {selectedOrder.original?.length > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                    <div className="oa-seg">
                      <button
                        type="button"
                        className={`oa-seg-btn ${detailMode === 'summary' ? 'active' : ''}`}
                        onClick={() => setDetailMode('summary')}
                      >
                        精简明细（点行展开 24 字段）
                      </button>
                      <button
                        type="button"
                        className={`oa-seg-btn ${detailMode === 'full' ? 'active' : ''}`}
                        onClick={() => setDetailMode('full')}
                      >
                        完整 24 列原始凭据
                      </button>
                    </div>
                    <span style={{ fontSize: 12.5, color: 'var(--s)' }}>
                      共 {selectedOrder.lines.length} 条明细 · 完整保留平台 24 列字段
                    </span>
                  </div>
                )}

                {detailMode === 'full' && selectedOrder.original?.length > 0 ? (
                  <div className="pn-sc" style={{ border: '1px solid var(--l)', borderRadius: 12 }}>
                    <table style={{ minWidth: 2100 }}>
                      <thead>
                        <tr>
                          <th style={{ width: 44 }}>序</th>
                          {ORIGINAL_COLS.map((col) => (
                            <th key={col} style={{ whiteSpace: 'nowrap' }}>{col}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {selectedOrder.original.map((orig, idx) => (
                          <tr key={idx}>
                            <td style={{ color: 'var(--s)' }}>{idx + 1}</td>
                            {ORIGINAL_COLS.map((col) => (
                              <td key={col} style={{ whiteSpace: 'nowrap' }}>{orig[col] || '—'}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="pn-sc" style={{ border: '1px solid var(--l)', borderRadius: 12 }}>
                    <table>
                      <thead>
                        <tr>
                          <th>商品</th>
                          <th>规格</th>
                          <th className="num">数量</th>
                          <th>备注</th>
                          {selectedOrder.original?.length > 0 && <th className="num" style={{ width: 88 }}>全部字段</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {selectedOrder.lines.map((l, idx) => {
                          const orig = selectedOrder.original?.[idx];
                          const isOpen = expandedRow === idx;
                          return (
                            <Fragment key={idx}>
                              <tr
                                style={{ cursor: orig ? 'pointer' : 'default' }}
                                onClick={() => orig && setExpandedRow(isOpen ? null : idx)}
                              >
                                <td>
                                  <b>{l.name}</b>
                                  <div style={{ fontSize: 11.5, color: 'var(--s)', fontFamily: 'monospace' }}>{l.code || '待选'}</div>
                                </td>
                                <td style={{ color: 'var(--s)' }}>{l.spec || '—'}</td>
                                <td className="num" style={{ fontWeight: 600 }}>{l.qty} {l.unit}</td>
                                <td>{l.note || '—'}</td>
                                {selectedOrder.original?.length > 0 && (
                                  <td className="num">
                                    <button type="button" className="btn sm lk">
                                      {isOpen ? '收起 ▴' : '24 项 ▾'}
                                    </button>
                                  </td>
                                )}
                              </tr>
                              {isOpen && orig && (
                                <tr>
                                  <td colSpan={5} style={{ background: '#f8fafc', padding: 14 }}>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: '8px 14px' }}>
                                      {ORIGINAL_COLS.map((col) => (
                                        <div key={col} style={{ display: 'grid', gap: 2, padding: '6px 8px', borderRadius: 8, background: '#fff', border: '1px solid var(--l-soft)' }}>
                                          <span style={{ fontSize: 11, color: 'var(--s)' }}>{col}</span>
                                          <span style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--ink)', wordBreak: 'break-all' }}>{orig[col] || '—'}</span>
                                        </div>
                                      ))}
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              <div className="modal-foot">
                <a className="btn" href={`/api/export/${encodeURIComponent(selectedOrder.id)}`}>导出清单</a>
                {selectedOrder.status === '已确认' && (
                  <button type="button" className="btn pri" onClick={() => navigate('/ship')}>去物流配送</button>
                )}
              </div>
            </article>
          </div>,
          document.body,
        )}

      <Modal open={!!preview.length} title="集中核价 · 阳光平台" size="xl" onClose={() => !busy && setPreview([])}
        footer={<>
          <button className="btn" disabled={busy} onClick={() => setPreview([])}>取消</button>
          <button className="btn pri" disabled={busy || !selected.length} onClick={() => batchConfirm(selected)}>
            {busy ? '正在确认…' : `按平台价确认 ${selected.length} 单`}
          </button>
        </>}>
        <p>已选 {selected.length} 单，共 {selected.reduce((sum,item) => sum + item.check.lines.length,0)} 处价差。取消勾选可保留整单待审核，商品档案价保持不变。</p>
        <div className="pn-sc price-review"><table>
          <thead><tr><th>客户 / 流水号</th><th>商品 / 规格</th><th className="num">数量</th><th className="num">档案价</th><th className="num">平台单价</th><th className="num">平台小计</th></tr></thead>
          {preview.map(({order,check}) => <tbody key={order.id}>
            {order.lines.map((line,index) => {
              const source = order.original[index];
              const diff = check.lines.find(entry => entry.i === index);
              return <tr key={index}>
                {index === 0 && <td rowSpan={order.lines.length}><label>
                  <input type="checkbox" checked={!excluded.has(order.id)} disabled={busy} onChange={() => {
                    const next = new Set(excluded);
                    if (!next.delete(order.id)) next.add(order.id);
                    setExcluded(next);
                  }}/> {order.customer}<br/>{order.serial} · ¥{source.订单总价}
                </label></td>}
                <td>{line.name} {line.spec}{line.note && <div className="s">{line.note}</div>}</td>
                <td className="num">{line.qty}{line.unit}</td><td className="num">{diff ? '¥' + diff.ref : '按分一致'}</td>
                <td className="num"><strong>¥{source.单价}</strong></td><td className="num">¥{source.品种小计}</td>
              </tr>;
            })}
          </tbody>)}
        </table></div>
      </Modal>
      {deskOrder && (
        <ReviewDeskModal
          source={deskOrder}
          onClose={() => setDeskOrder(null)}
          onSaved={(saved) => {
            applySavedOrder(saved);
            setDeskOrder(null);
            reload();
          }}
        />
      )}

      <Modal
        open={assignOpen}
        title={`分派 ${checkedIds.size} 笔订单`}
        size="sm"
        onClose={() => setAssignOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setAssignOpen(false)}>取消</button>
            <button
              type="button"
              className="btn pri"
              onClick={async () => {
                await accountsApi.assign([...checkedIds], assignee);
                setAssignOpen(false);
                setCheckedIds(new Set());
                await reload();
                showToast('分派成功', 'ok');
              }}
            >
              确认分派
            </button>
          </>
        }
      >
        <select className="in" style={{ width: '100%' }} value={assignee} onChange={(e) => setAssignee(Number(e.target.value))}>
          {staff.filter((u) => u.active).map((u) => (
            <option key={u.id} value={u.id}>{u.name}（@{u.username}）</option>
          ))}
        </select>
      </Modal>
    </div>
  );
}
