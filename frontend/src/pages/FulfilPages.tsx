import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { fulfilApi } from '../api/client';
import { Modal } from '../components/Modal';
import { useApp } from '../context/AppContext';
import type { Order, Product } from '../types';
import { shipState, tripDate, workflowInfo } from '../utils/workflow';

const SHIP_STEPS = ['安排配送', '分拣备货', '送达签收'];
const stepIndex = (st: string) => ({ 待排班: 0, 待再配送: 0, 待备货: 1, 配送中: 2, 待发车: 2, 待验收: 2, 异常待跟进: 2, 已签收: 3 }[st] ?? 0);
const MOVES: Record<string, string[]> = {
  待排班: ['安排配送', '登记异常'],
  待备货: ['备货完成', '安排配送', '登记异常'],
  配送中: ['验收签收', '短缺或拒收', '登记异常'],
  异常待跟进: ['重新安排'],
  待再配送: ['安排再配送'],
  已签收: [],
};

function nextActionLabel(o: Order) {
  const st = shipState(o);
  if (st === '待再配送') return o.transfer?.state === '待配送' ? '安排再配送' : '去跟进调货';
  if (st === '待排班') return '安排配送';
  if (st === '待备货') return '确认分拣完成';
  if (st === '配送中') return '送达签收';
  if (st === '异常待跟进') return '重新安排';
  return '签收记录';
}

function DeliveryAction({order, open}: {order: Order; open: (order: Order) => void}) {
  const navigate = useNavigate();
  const follow = shipState(order) === '待再配送' && order.transfer?.state !== '待配送';
  return <button type="button" className={shipState(order) === '已签收' ? 'btn sm' : 'btn sm pri'}
    onClick={() => follow ? navigate('/track') : open(order)}>{nextActionLabel(order)}</button>;
}

function batchLeft(o: Order, i: number) {
  const d = o.delivery;
  const t = o.transfer;
  const held = t?.deferred === i && !d?.second && d?.state !== '待再配送' ? t.needed : 0;
  return Math.max(0, +(o.lines[i].qty - (d?.accepted?.[i] || 0) - held).toFixed(8));
}

function ShipDialog({ order, onClose }: { order: Order; onClose: () => void }) {
  const { user, isAdmin, ops, reload, showToast, staffName } = useApp();
  const stage = shipState(order);
  const actions = MOVES[stage] || [];
  const [action, setAction] = useState(actions[0] || '');
  const [date, setDate] = useState(() => {
    if (stage !== '待再配送') return order.delivery?.returnDate || order.date || '';
    const tomorrow = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Shanghai'}).format(Date.now() + 86400000);
    const first = order.delivery?.firstDate || order.date;
    return [first, tomorrow + ' ' + (first.slice(11,16) || '07:00')].sort()[1];
  });
  const [point, setPoint] = useState(order.point || order.customer);
  const [driver, setDriver] = useState(order.delivery?.driver || staffName(order.assignee) || user?.name || '');
  const [loader, setLoader] = useState(order.delivery?.loader ?? 1);
  const [crew, setCrew] = useState(order.delivery?.crew ?? 1);
  const [receiver, setReceiver] = useState('');
  const [receipt, setReceipt] = useState('');
  const [disposition, setDisposition] = useState('');
  const [note, setNote] = useState('');
  const [actual, setActual] = useState<number[]>(() => order.lines.map((_, i) => batchLeft(order, i)));
  const [busy, setBusy] = useState(false);

  const curIdx = stepIndex(stage);
  const isReceipt = ['验收签收', '短缺或拒收'].includes(action);

  const submit = async () => {
    setBusy(true);
    try {
      let overlap = '';
      if (['菜单', '阳光平台'].includes(order.source) && ['安排配送', '安排再配送', '重新安排', '备货完成'].includes(action)) {
        const res = (await fulfilApi.supply({ order: { ...order, date: date || order.date } })) as { hits: string[]; token: string };
        if (res.hits?.length && (!res.token || res.token !== order.overlap)) {
          if (!res.token || !window.confirm(`${res.hits.join('\n')}\n已核实这是独立需求？`)) return;
          overlap = res.token;
        }
      }
      await fulfilApi.dispatch({ id: order.id, version: order.version, action, date, point, driver, loader, crew, receiver, receipt, disposition, note, actual, overlap });
      await reload(ops?.day);
      showToast('已更新配送进度', 'ok');
      onClose();
    } catch (e) {
      showToast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={`配送详情 · ${order.customer}`}
      size="md"
      onClose={onClose}
      footer={
        actions.length > 0 && (
          <>
            <button type="button" className="btn" onClick={onClose}>取消</button>
            <button type="button" className="btn pri" disabled={busy} onClick={submit}>
              确认{action}
            </button>
          </>
        )
      }
    >
      <div style={{ display: 'grid', gap: 14 }}>
        <div className="flow-strip">
          {SHIP_STEPS.map((label, idx) => (
            <span key={label} className={idx < curIdx ? 'past' : idx === curIdx ? 'active' : ''}>
              {label}
            </span>
          ))}
        </div>

        {actions.length > 0 && (
          <>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {actions.map((a) => (
                <button key={a} type="button" className={`btn sm ${action === a ? 'pri' : ''}`} onClick={() => setAction(a)}>
                  {a}
                </button>
              ))}
            </div>

            {['安排配送', '安排再配送', '重新安排'].includes(action) && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: 10 }}>
                <label style={{ display: 'grid', gap: 4, fontSize: 12.5 }}>计划送达<input className="in" value={date} onChange={(e) => setDate(e.target.value)} /></label>
                <label style={{ display: 'grid', gap: 4, fontSize: 12.5 }}>交付地点<input className="in" value={point} onChange={(e) => setPoint(e.target.value)} /></label>
                <label style={{ display: 'grid', gap: 4, fontSize: 12.5 }}>配送负责人<input className="in" value={driver} onChange={(e) => setDriver(e.target.value)} /></label>
                <label style={{ display: 'grid', gap: 4, fontSize: 12.5 }}>装车人数<input type="number" className="in" min={0} value={loader} onChange={(e) => setLoader(Number(e.target.value))} /></label>
                <label style={{ display: 'grid', gap: 4, fontSize: 12.5 }}>卸货人数<input type="number" className="in" min={1} value={crew} onChange={(e) => setCrew(Number(e.target.value))} /></label>
              </div>
            )}

            {isReceipt && (
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 10 }}>
                <label style={{ display: 'grid', gap: 4, fontSize: 12.5 }}>验收人员<input className="in" value={receiver} onChange={(e) => setReceiver(e.target.value)} placeholder="学校验收人" /></label>
                <label style={{ display: 'grid', gap: 4, fontSize: 12.5 }}>签收单号<input className="in" value={receipt} onChange={(e) => setReceipt(e.target.value)} placeholder="签收单号或凭据" /></label>
                {action === '短缺或拒收' && (
                  <label style={{ display: 'grid', gap: 4, fontSize: 12.5, gridColumn: '1 / -1' }}>
                    未收货物去向
                    <select className="in" value={disposition} onChange={(e) => setDisposition(e.target.value)}>
                      <option value="">请选择</option>
                      <option value="原货续送">原货续送</option>
                      {isAdmin && <option value="退回可用库存">退回可用库存</option>}
                      <option value="报损补货">报损补货</option>
                    </select>
                  </label>
                )}
              </div>
            )}

            <div className="pn-sc" style={{ border: '1px solid var(--l)', borderRadius: 10 }}>
              <table>
                <thead><tr><th>商品</th><th className="num">本批</th>{isReceipt && <th className="num">本次实收</th>}</tr></thead>
                <tbody>
                  {order.lines.map((l, idx) => {
                    const left = batchLeft(order, idx);
                    if (!left && stage !== '已签收') return null;
                    return (
                      <tr key={idx}>
                        <td>{l.name} <small style={{ color: 'var(--s)' }}>{l.spec}</small></td>
                        <td className="num">{left} {l.unit}</td>
                        {isReceipt && (
                          <td className="num">
                            <input
                              type="number"
                              className="in"
                              style={{ width: 90, textAlign: 'right' }}
                              value={actual[idx] ?? 0}
                              onChange={(e) => setActual((a) => a.map((v, i) => (i === idx ? Number(e.target.value) : v)))}
                            />
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <label style={{ display: 'grid', gap: 4, fontSize: 12.5 }}>
              备注或异常说明
              <input className="in" value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
          </>
        )}
      </div>
      {stage === '已签收' && <section>
        <h3>签收记录</h3>
        {order.delivery?.history?.some(event => event.actual) ?
          order.delivery.history.filter(event => event.actual).map((event,index) => (
            <div key={index} style={{padding:'12px 0',borderBottom:'1px solid var(--l)',overflowWrap:'anywhere'}}>
              <strong>第 {index + 1} 次验收 · {event.receiver} · {event.receipt}</strong>
              <div className="s">{event.at.slice(0,16).replace('T',' ')} · {event.action}</div>
              {order.lines.map((line,num) => (event.actual?.[num] || 0) > 0 &&
                <div key={num}>{line.name}　实收 {event.actual?.[num]} {line.unit}</div>)}
              {event.note && <div>{event.note}</div>}
            </div>
          )) : <p>{order.delivery?.receipt ? [order.delivery.receiver, order.delivery.receipt].join(' · ') : '未记录签收凭据'}</p>}
      </section>}
    </Modal>
  );
}

export function PickingPage() {
  const { orders, reload } = useApp();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [activeOrder, setActiveOrder] = useState<Order | null>(null);

  const items = orders
    .filter((o) => o.status === '已确认' && ['待排班', '待备货', '待再配送'].includes(shipState(o)))
    .filter((o) => !q.trim() || [o.customer, o.serial, o.id, ...o.lines.map((l) => l.name)].some((v) => String(v || '').toLowerCase().includes(q.trim().toLowerCase())));

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="ph">
        <h1>仓库分拣</h1>
        <span className="s">{items.length} 单</span>
        <button type="button" className="btn sm" onClick={() => navigate('/ship')}>物流配送</button>
        <button type="button" className="btn sm" onClick={() => reload()}>刷新</button>
      </div>
      <section className="pn">
        <div className="pn-hd">
          <input className="in" style={{ width: 260 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索客户、订单号或商品" />
        </div>
        <div className="pn-sc">
          <table>
            <thead><tr><th>客户 / 订单号</th><th>计划送达</th><th>进度</th><th>拣货明细</th><th className="num">操作</th></tr></thead>
            <tbody>
              {items.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', color: 'var(--s)', padding: 40 }}>
                    当前没有待分拣或待排班订单
                  </td>
                </tr>
              ) : (
                items.map((o) => (
                  <tr key={o.id}>
                    <td><button type="button" className="btn lk" onClick={() => navigate(`/orders?id=${encodeURIComponent(o.id)}`)}>{o.customer}</button></td>
                    <td>{tripDate(o)}</td>
                    <td><span className="st w">{workflowInfo(o).status}</span></td>
                    <td style={{ maxWidth: 380 }}>{o.lines.map((l, i) => [l, batchLeft(o, i)] as const).filter(([, n]) => n > 0).map(([l, n]) => `${l.name} ${n}${l.unit}`).join('、')}</td>
                    <td className="num"><DeliveryAction order={o} open={setActiveOrder} /></td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
      {activeOrder && <ShipDialog order={activeOrder} onClose={() => setActiveOrder(null)} />}
    </div>
  );
}

export function ShippingPage() {
  const { orders, reload, staffName } = useApp();
  const navigate = useNavigate();
  const [stage, setStage] = useState('进行中');
  const [q, setQ] = useState('');
  const [activeOrder, setActiveOrder] = useState<Order | null>(null);

  const list = orders
    .filter((o) => o.status === '已确认')
    .filter((o) => stage === '全部' || (stage === '进行中' ? shipState(o) !== '已签收' : shipState(o) === stage))
    .filter((o) => !q.trim() || [o.customer, o.serial, o.point, o.delivery?.driver].some((v) => String(v || '').toLowerCase().includes(q.trim().toLowerCase())))
    .sort((a, b) => tripDate(a).localeCompare(tripDate(b)));

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="ph">
        <h1>物流配送</h1>
        <span className="s">{list.length} 单（简化 3 步：排班 → 分拣出库 → 送达签收）</span>
        <button type="button" className="btn sm" onClick={() => navigate('/unl')}>卸货排班</button>
        <button type="button" className="btn sm" onClick={() => reload()}>刷新</button>
      </div>
      <section className="pn">
        <div className="pn-hd">
          <input className="in" style={{ width: 240 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索客户、订单号或交付点" />
          <select className="in" value={stage} onChange={(e) => setStage(e.target.value)}>
            {['进行中', '待排班', '待备货', '配送中', '异常待跟进', '待再配送', '已签收', '全部'].map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </div>
        <div className="pn-sc">
          <table>
            <thead><tr><th>客户 / 送达</th><th>交付点</th><th>负责人</th><th>进度</th><th className="num">操作</th></tr></thead>
            <tbody>
              {list.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', color: 'var(--s)', padding: 40 }}>
                    当前筛选条件下暂无配送单
                  </td>
                </tr>
              ) : (
                list.map((o) => {
                  const st = shipState(o);
                  return (
                    <tr key={o.id}>
                      <td>
                        <button type="button" className="btn lk" onClick={() => navigate(`/orders?id=${encodeURIComponent(o.id)}`)}>{o.customer}</button>
                        <div style={{ fontSize: 12, color: 'var(--s)' }}>{tripDate(o)}</div>
                      </td>
                      <td>{o.point || o.customer}</td>
                      <td>{o.delivery?.driver || staffName(o.assignee) || '待安排'}</td>
                      <td><span className={`st ${st === '已签收' ? 'ok' : st === '异常待跟进' ? 'w' : ''}`}>{st}</span></td>
                      <td className="num"><DeliveryAction order={o} open={setActiveOrder} /></td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
      {activeOrder && <ShipDialog order={activeOrder} onClose={() => setActiveOrder(null)} />}
    </div>
  );
}

export function DemandPage() {
  const { ops, showToast } = useApp();
  const [day, setDay] = useState(ops?.day || '');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Array<{ product: Product; stock: { qty: number | null; rev: number; featured?: boolean }; need?: number; gap?: number | null }>>([]);
  const [editItem, setEditItem] = useState<{ product: Product; qty: string; featured: boolean; rev: number } | null>(null);

  const load = async (d = day, query = q) => {
    try {
      if (query.trim()) {
        const res = (await fulfilApi.supply({ order: { id: 'stock-search', customer: '', date: '', status: '草稿', source: '政企', lines: [] }, q: query.trim() })) as { options: typeof rows };
        setRows(res.options || []);
      } else if (d) {
        const res = (await fulfilApi.demand(d)) as { rows: typeof rows };
        setRows(res.rows || []);
      }
    } catch (e) {
      showToast((e as Error).message, 'err');
    }
  };

  useEffect(() => {
    if (ops?.day && !day) setDay(ops.day);
  }, [ops?.day, day]);
  useEffect(() => {
    if (day) load(day, q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day]);

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="ph">
        <h1>备货与库存</h1>
        <span className="s">按商品编码汇总未出库的已确认订单</span>
      </div>
      <section className="pn">
        <div className="pn-hd">
          <input type="date" className="in" value={day} onChange={(e) => setDay(e.target.value)} />
          <input className="in" style={{ width: 240 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="按商品名或编码盘点" onKeyDown={(e) => e.key === 'Enter' && load()} />
          <button type="button" className="btn sm" onClick={() => load()}>查商品</button>
        </div>
        <div className="pn-sc">
          <table>
            <thead><tr><th>商品 / 编码</th><th>规格</th><th>单位</th><th className="num">需求</th><th className="num">可用库存</th><th className="num">待采购</th><th className="num">操作</th></tr></thead>
            <tbody>
              {rows.map(({ product: p, stock: s, need, gap }) => (
                <tr key={p.code}>
                  <td><b>{p.name}</b>{s.featured ? ' · 特色' : ''}<div style={{ fontSize: 12, color: 'var(--s)' }}>{p.code}</div></td>
                  <td>{p.spec}</td>
                  <td>{p.unit}</td>
                  <td className="num">{need ?? '—'}</td>
                  <td className="num">{s.qty ?? '未登记'}</td>
                  <td className="num">{gap ?? '待核实'}</td>
                  <td className="num">
                    <button type="button" className="btn sm" onClick={() => setEditItem({ product: p, qty: s.qty == null ? '' : String(s.qty), featured: !!s.featured, rev: s.rev })}>
                      盘点
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {editItem && (
        <Modal
          open
          title={`库存盘点 · ${editItem.product.name}`}
          size="sm"
          onClose={() => setEditItem(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setEditItem(null)}>取消</button>
              <button
                type="button"
                className="btn pri"
                onClick={async () => {
                  await fulfilApi.balance({
                    code: editItem.product.code,
                    unit: editItem.product.unit,
                    spec: editItem.product.spec,
                    qty: editItem.qty === '' ? null : Number(editItem.qty),
                    rev: editItem.rev,
                    featured: editItem.featured,
                  });
                  setEditItem(null);
                  showToast('库存已更新', 'ok');
                  load();
                }}
              >
                保存
              </button>
            </>
          }
        >
          <div style={{ display: 'grid', gap: 12 }}>
            <label style={{ display: 'grid', gap: 5 }}>
              当前可用量（{editItem.product.unit}）
              <input type="number" className="in" value={editItem.qty} onChange={(e) => setEditItem({ ...editItem, qty: e.target.value })} placeholder="留空表示未知" />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input type="checkbox" checked={editItem.featured} onChange={(e) => setEditItem({ ...editItem, featured: e.target.checked })} />
              <span>特色商品</span>
            </label>
          </div>
        </Modal>
      )}
    </div>
  );
}

export function ServicePage() {
  const { orders, reload, showToast } = useApp();
  const [active, setActive] = useState<Order | null>(null);
  const [text, setText] = useState('');
  const [action, setAction] = useState('登记售后');

  const items = orders.filter((o) => shipState(o) === '已签收');
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="ph">
        <h1>售后处理</h1>
        <span className="s">{items.filter((o) => o.flow && o.flow.state !== '已结案').length} 单处理中</span>
        <button type="button" className="btn sm" onClick={() => reload()}>刷新</button>
      </div>
      <section className="pn">
        <div className="pn-sc">
          <table>
            <thead><tr><th>客户 / 单号</th><th>签收时间</th><th>售后进度</th><th>最新记录</th><th>经办人</th><th className="num">操作</th></tr></thead>
            <tbody>
              {items.map((o) => (
                <tr key={o.id}>
                  <td>{o.customer}<div style={{ fontSize: 12, color: 'var(--s)' }}>{o.serial || o.id.slice(0, 10)}</div></td>
                  <td>{o.delivery?.signed?.slice(0, 16).replace('T', ' ') || '—'}</td>
                  <td><span className={`st ${o.flow && o.flow.state !== '已结案' ? 'w' : 'ok'}`}>{o.flow?.state || '无售后'}</span></td>
                  <td>{o.flow?.events?.at(-1)?.text || '—'}</td>
                  <td>{o.flow?.owner || '—'}</td>
                  <td className="num">
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => {
                        const next = o.flow?.state === '待处理' ? '开始处理' : o.flow?.state === '处理中' ? '结案' : '登记售后';
                        setAction(next);
                        setText('');
                        setActive(o);
                      }}
                    >
                      {o.flow && o.flow.state !== '已结案' ? '处理' : '登记售后'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {active && (
        <Modal
          open
          title={`售后处理 · ${active.customer}`}
          size="sm"
          onClose={() => setActive(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setActive(null)}>取消</button>
              <button
                type="button"
                className="btn pri"
                onClick={async () => {
                  await fulfilApi.service({ id: active.id, version: active.version, action, text });
                  await reload();
                  setActive(null);
                  showToast('已保存售后记录', 'ok');
                }}
              >
                保存记录
              </button>
            </>
          }
        >
          <div style={{ display: 'grid', gap: 10 }}>
            <select className="in" value={action} onChange={(e) => setAction(e.target.value)}>
              {(active.flow?.state === '待处理' ? ['开始处理', '结案'] : active.flow?.state === '处理中' ? ['结案'] : ['登记售后']).map((a) => (
                <option key={a} value={a}>{a}</option>
              ))}
            </select>
            <textarea className="in" style={{ height: 90, padding: 8 }} value={text} onChange={(e) => setText(e.target.value)} placeholder="问题或处理结果" />
          </div>
        </Modal>
      )}
    </div>
  );
}

export function TrackingPage() {
  const [shipment, setShipment] = useState<Order | null>(null);
  const { orders, applySavedOrder, showToast } = useApp();
  const navigate = useNavigate();
  const [editing, setEditing] = useState<Order | null>(null);
  const [location, setLocation] = useState('');
  const [received, setReceived] = useState(0);
  const [state, setState] = useState('待跟进');
  const [note, setNote] = useState('');

  const items = orders.filter((o) => o.transfer && o.status === '已确认');
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="ph">
        <h1>调货跟进</h1>
        <span className="s">{items.length} 项调货任务</span>
      </div>
      <section className="pn">
        <div className="pn-sc">
          <table>
            <thead><tr><th>客户</th><th>调货商品</th><th>需求 / 已到</th><th>存放点</th><th>进度</th><th>负责人</th><th className="num">操作</th></tr></thead>
            <tbody>
              {items.map((o) => {
                const t = o.transfer!;
                return (
                  <tr key={o.id}>
                    <td><button type="button" className="btn lk" onClick={() => navigate(`/orders?id=${encodeURIComponent(o.id)}`)}>{o.customer}</button></td>
                    <td>{t.item}</td>
                    <td>{t.needed} / {t.received}</td>
                    <td>{t.location || '—'}</td>
                    <td><span className={`st ${t.state === '已签收' ? 'ok' : t.state === '待跟进' ? 'w' : ''}`}>{t.state === '待配送' && shipState(o) === '待备货' ? '待分拣出库' : t.state}</span></td>
                    <td>{t.owner || '—'}</td>
                    <td className="num">
                      {['待配送','配送中','已签收'].includes(t.state) ? <DeliveryAction order={o} open={setShipment} /> :
                        t.state === '已取消' ? '—' : <button
                        type="button"
                        className="btn sm"
                        onClick={() => {
                          setEditing(o);
                          setLocation(t.location || '');
                          setReceived(t.received);
                          setState(t.state);
                          setNote(t.note || '');
                        }}
                      >
                        跟进
                      </button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      {shipment && <ShipDialog order={shipment} onClose={() => setShipment(null)} />}
      {editing && editing.transfer && (
        <Modal
          open
          title={`调货跟进 · ${editing.customer}`}
          size="sm"
          onClose={() => setEditing(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setEditing(null)}>取消</button>
              <button
                type="button"
                className="btn pri"
                onClick={async () => {
                  const next = structuredClone(editing);
                  next.transfer = { ...editing.transfer!, location, received, state: state as typeof editing.transfer.state, note };
                  const { ordersApi } = await import('../api/client');
                  try {
                    const saved = await ordersApi.save(next);
                    applySavedOrder(saved);
                    setEditing(null);
                    showToast('调货进度已更新', 'ok');
                  } catch (error) {
                    showToast((error as Error).message, 'err');
                  }
                }}
              >
                保存
              </button>
            </>
          }
        >
          <div style={{ display: 'grid', gap: 10 }}>
            <label style={{ display: 'grid', gap: 4 }}>状态
              <select className="in" value={state} onChange={(e) => setState(e.target.value)}>
                {['调货中', '待跟进', '待配送', '已取消'].map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label style={{ display: 'grid', gap: 4 }}>实收数量<input type="number" className="in" value={received} onChange={(e) => setReceived(Number(e.target.value))} /></label>
            <label style={{ display: 'grid', gap: 4 }}>到仓位置<input className="in" value={location} onChange={(e) => setLocation(e.target.value)} /></label>
            <label style={{ display: 'grid', gap: 4 }}>联系备注<input className="in" value={note} onChange={(e) => setNote(e.target.value)} /></label>
          </div>
        </Modal>
      )}
    </div>
  );
}
