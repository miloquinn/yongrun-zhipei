import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ordersApi } from '../api/client';
import { Modal } from '../components/Modal';
import { useApp } from '../context/AppContext';
import type { Order, ReconcileResult } from '../types';

interface PreviewData {
  orders: Order[];
  duplicates: string[];
  skipped: number;
  bills: Record<string, ReconcileResult>;
}

export default function ImportPage() {
  const { reload, showToast } = useApp();
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [activeId, setActiveId] = useState('');
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [dragging, setDragging] = useState(false);

  const handleFile = async (f: File) => {
    setFile(f);
    setLoading(true);
    try {
      const data = (await ordersApi.importExcel(f)) as PreviewData;
      const dups = new Set(data.duplicates);
      const issuesOf = (o: Order) => (dups.has(o.id) ? 0 : (data.bills[o.id]?.rows.filter((r) => r.blocked.length).length || 0));
      data.orders.sort((a, b) => Number(issuesOf(b) > 0) - Number(issuesOf(a) > 0));
      setPreview(data);
      setSelected(new Set(data.orders.filter((o) => !dups.has(o.id)).map((o) => o.id)));
      setActiveId(data.orders[0]?.id || '');
    } catch (e) {
      showToast((e as Error).message, 'err');
    } finally {
      setLoading(false);
    }
  };

  const dups = new Set(preview?.duplicates || []);
  const selectableIds = (preview?.orders || []).filter((o) => !dups.has(o.id)).map((o) => o.id);
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selected.has(id));
  const issuesOf = (o: Order) => (!preview || dups.has(o.id) ? 0 : preview.bills[o.id]?.rows.filter((r) => r.blocked.length).length || 0);
  const activeOrder = preview?.orders.find((o) => o.id === activeId) || null;
  const activeBill = activeOrder && preview ? preview.bills[activeOrder.id] : null;
  const issueRows = activeBill ? activeBill.rows.map((r, i) => (r.blocked.length ? i : -1)).filter((i) => i >= 0) : [];
  const tailCount = activeBill ? activeBill.rows.filter((r) => r.blocked.length && r.flags.join() === '原表尾差,小计差异').length : 0;

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="ph">
        <h1>阳光导入</h1>
        <span className="s">按原表保留学校、价格和备注。公开演示请使用合成或已脱敏的表格。</span>
      </div>

      <section className="pn" style={{ padding: 28 }}>
        <input
          ref={inputRef}
          type="file"
          accept=".xlsx"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleFile(f);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          className={`oa-dropzone ${dragging ? 'dragging' : ''}`}
          onClick={() => inputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (e.dataTransfer.files[0]) void handleFile(e.dataTransfer.files[0]);
          }}
        >
          <span className="oa-drop-ico">
            {loading ? (
              <span className="oa-spinner" style={{ width: 22, height: 22 }} />
            ) : (
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
            )}
          </span>
          <strong style={{ fontSize: 16.5, color: 'var(--ink)' }}>
            {loading ? '正在解析表格并核对商品档案…' : '选择或拖入阳光平台 .xlsx 表格'}
          </strong>
          {loading ? (
            <div style={{ width: 'min(360px, 85%)', display: 'grid', gap: 8, marginTop: 4 }}>
              <div className="oa-pulse-track">
                <div className="oa-pulse-bar" />
              </div>
              <span style={{ color: 'var(--gh)', fontSize: 12.5, fontWeight: 500 }}>
                正在按流水号分组并逐行核对 10,756 项商品参考价…
              </span>
            </div>
          ) : (
            <span style={{ color: 'var(--s)', fontSize: 13 }}>自动按流水号分组去重，保留 24 列原始凭据，确认前不写入订单</span>
          )}
        </button>
      </section>

      {preview && (
        <Modal
          open
          title={`阳光导入预览${file ? ` · ${file.name}` : ''}`}
          size="xl"
          onClose={() => { setPreview(null); setFile(null); }}
          footer={
            <>
              <span style={{ marginRight: 'auto', fontSize: 13, color: 'var(--s)' }}>
                已勾选 <b style={{ color: 'var(--ink)' }}>{selected.size}</b> / {preview.orders.length} 单
                {dups.size > 0 ? `（${dups.size} 单已存在自动跳过）` : ''}
              </span>
              <button type="button" className="btn" onClick={() => setPreview(null)}>取消</button>
              <button
                type="button"
                className="btn pri"
                disabled={busy || !selected.size}
                onClick={async () => {
                  if (!file) return;
                  setBusy(true);
                  try {
                    const chosen = preview.orders.filter((o) => selected.has(o.id));
                    const result = await ordersApi.importExcel(file, chosen) as {created: number};
                    await reload();
                    setPreview(null);
                    const skipped = chosen.length - result.created;
                    showToast(`已导入 ${result.created} 单` + (skipped ? `，跳过已存在的 ${skipped} 单` : ''), skipped ? 'warn' : 'ok');
                    navigate('/orders');
                  } catch (e) {
                    showToast((e as Error).message, 'err');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy ? '正在导入…' : `确认导入 ${selected.size} 单`}
              </button>
            </>
          }
        >
          <div style={{ display: 'grid', gap: 12 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13.5, fontWeight: 600, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={(e) => setSelected(e.target.checked ? new Set(selectableIds) : new Set())}
                />
                全选可导入订单
              </label>
              <span className="s" style={{ marginRight: 'auto', fontSize: 13 }}>
                共 {preview.orders.length} 单 · 需处理 {preview.orders.filter((o) => issuesOf(o) > 0).length} 单
                {preview.skipped ? ` · 已发货或取消 ${preview.skipped} 行未计入` : ''}
              </span>
              <button type="button" className={`btn sm ${onlyIssues ? 'pri' : ''}`} onClick={() => setOnlyIssues((v) => !v)}>
                {onlyIssues ? '显示全部订单' : '只看需处理'}
              </button>
            </div>

            <div className="oa-import-preview">
              <div className="oa-import-list">
                {preview.orders
                  .filter((o) => !onlyIssues || issuesOf(o) > 0)
                  .map((o) => {
                    const cnt = issuesOf(o);
                    const isDup = dups.has(o.id);
                    const isActive = o.id === activeId;
                    return (
                      <div
                        key={o.id}
                        style={{
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 9,
                          padding: '10px 12px',
                          borderBottom: '1px solid var(--l-soft)',
                          background: isActive ? '#eff6ff' : 'transparent',
                          transition: 'background 140ms ease',
                        }}
                      >
                        <input
                          type="checkbox"
                          style={{ marginTop: 3 }}
                          disabled={isDup}
                          checked={selected.has(o.id)}
                          onChange={(e) => {
                            const next = new Set(selected);
                            if (e.target.checked) next.add(o.id);
                            else next.delete(o.id);
                            setSelected(next);
                          }}
                        />
                        <button
                          type="button"
                          style={{ flex: 1, minWidth: 0, textAlign: 'left', border: 0, background: 'transparent', cursor: 'pointer', padding: 0 }}
                          onClick={() => setActiveId(o.id)}
                        >
                          <div style={{ fontWeight: 600, fontSize: 13.5, color: isActive ? 'var(--gh)' : 'var(--ink)' }}>{o.customer}</div>
                          <div style={{ fontSize: 11.5, color: 'var(--s)', fontFamily: 'monospace', marginTop: 2 }}>
                            {o.serial} · {o.lines.length} 项
                          </div>
                          {isDup && <div style={{ fontSize: 11.5, color: 'var(--s)', marginTop: 2 }}>已导入（跳过）</div>}
                          {cnt > 0 && <div style={{ fontSize: 11.5, color: 'var(--am)', fontWeight: 600, marginTop: 2 }}>{cnt} 项需处理</div>}
                        </button>
                      </div>
                    );
                  })}
              </div>

              <div style={{ overflow: 'auto', padding: 14, display: 'grid', gap: 10, alignContent: 'start', minWidth: 0 }}>
                {activeOrder && activeBill && (
                  <>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div>
                        <strong style={{ fontSize: 15 }}>{activeOrder.customer}</strong>
                        <span style={{ marginLeft: 10, fontSize: 12.5, color: 'var(--s)' }}>
                          送达 {activeOrder.date} · 共 {activeOrder.lines.length} 项
                        </span>
                      </div>
                      {issueRows.length > 0 && (
                        <button
                          type="button"
                          className="btn sm"
                          onClick={() => document.getElementById(`sun-row-${issueRows[0]}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
                        >
                          定位到第 {issueRows[0] + 1} 行
                        </button>
                      )}
                    </div>

                    {issueRows.length > 0 && (
                      <div style={{ padding: '10px 14px', borderRadius: 10, background: 'var(--a-bg)', border: '1px solid rgba(194, 94, 0, 0.2)', color: 'var(--am)', fontSize: 13 }}>
                        {tailCount === issueRows.length
                          ? `本单有 ${issueRows.length} 项四舍五入尾差：无需改动单价或数量，直接导入后在订单页一键按平台小计核准即可。`
                          : `本单有 ${issueRows.length} 项需处理${tailCount ? `（其中 ${tailCount} 项为几分钱尾差，导入后按平台小计核准即可，无需改数）` : ''}`}
                      </div>
                    )}

                    <div className="pn-sc" style={{ border: '1px solid var(--l)', borderRadius: 10, background: '#fff' }}>
                      <table>
                        <thead>
                          <tr>
                            <th>商品 / 编码</th>
                            <th>规格</th>
                            <th className="num">数量</th>
                            <th className="num">平台单价</th>
                            <th className="num">品种小计</th>
                            <th className="num">档案参考</th>
                            <th style={{ minWidth: 190 }}>核对提示</th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeOrder.lines.map((l, idx) => {
                            const r = activeOrder.original[idx];
                            const a = activeBill.rows[idx];
                            const isTail = a.flags.join() === '原表尾差,小计差异';
                            const warn = a.blocked.length > 0;
                            const tip = isTail
                              ? `四舍五入尾差 ¥${a.diff}（导入后可一键核准）`
                              : [...new Set([...a.flags, ...a.blocked])].filter((x) => x !== '待人工复核').join(' · ') || '相符';
                            return (
                              <tr key={idx} id={`sun-row-${idx}`} style={{ background: warn ? '#fffaf0' : '#fff' }}>
                                <td>
                                  <div style={{ fontWeight: 600 }}>{l.name}</div>
                                  <div style={{ fontSize: 11.5, color: 'var(--s)', fontFamily: 'monospace' }}>{l.code || '待匹配'}</div>
                                </td>
                                <td style={{ color: 'var(--s)' }}>{l.spec || '—'}</td>
                                <td className="num" style={{ fontWeight: 600 }}>
                                  {l.qty} {l.unit}
                                </td>
                                <td className="num">{r?.单价 || '—'}</td>
                                <td className="num">{r?.品种小计 || '—'}</td>
                                <td className="num" style={{ color: 'var(--s)' }}>{a.ref == null ? '—' : `${a.ref}/${a.unit}`}</td>
                                <td>
                                  <span className={`st ${warn ? 'w' : 'ok'}`}>{tip}</span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
