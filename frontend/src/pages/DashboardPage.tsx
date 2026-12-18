import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { analyzePork, fmtNum } from '../utils/porkMath';
import { orderProblems, reviewGroup, shipState, workflowInfo } from '../utils/workflow';

export default function DashboardPage() {
  const { user, isAdmin, orders, ops, checks, dates, homeDay, setHomeDay, memoList, staffName } = useApp();
  const navigate = useNavigate();

  const confirmed = useMemo(() => orders.filter((o) => o.status === '已确认'), [orders]);
  const pending = useMemo(() => orders.filter((o) => o.status === '待审核'), [orders]);
  const at = (...states: string[]) => confirmed.filter((o) => states.includes(shipState(o))).length;

  const dayOrders = useMemo(() => {
    if (!ops) return [];
    const byId = new Set<string>();
    ops.unloading.filter((g) => g.date === homeDay).forEach((g) => g.ids.forEach((id) => byId.add(id)));
    return orders
      .filter((o) => o.status !== '草稿' && (byId.has(o.id) || o.date?.startsWith(homeDay)))
      .sort((a, b) => a.date.localeCompare(b.date));
  }, [orders, ops, homeDay]);

  const dayKg = useMemo(() => {
    if (!ops) return 0;
    return ops.unloading.filter((g) => g.date === homeDay).reduce((acc, g) => acc + g.kg, 0);
  }, [ops, homeDay]);

  const porkAnalysis = useMemo(() => {
    if (!ops) return null;
    return analyzePork(ops.pork, ops.heads, ops.whole);
  }, [ops]);

  const todos = useMemo(() => {
    const list = [
      { key: 'track', label: '到仓待联系', count: orders.filter((o) => o.transfer?.state === '待跟进').length, unit: '单', path: '/track' },
      { key: 'conflicts', label: '备注有冲突', count: memoList.filter((m) => m.state === '冲突').length, unit: '行', path: '/memo?filter=冲突' },
      { key: 'missingNotes', label: '备注可能漏写', count: memoList.filter((m) => m.state === '缺失').length, unit: '行', path: '/memo?filter=缺失' },
      {
        key: 'pig',
        label: '白条部位缺口',
        count: isAdmin && porkAnalysis ? porkAnalysis.rows.filter((x) => x.short > 1e-6).length : 0,
        unit: '项',
        path: '/pig',
      },
      { key: 'unl', label: '卸货重量待补', count: ops ? ops.unloading.filter((x) => x.missing > 0).length : 0, unit: '组', path: '/unl' },
    ];
    return list.filter((x) => x.count > 0);
  }, [orders, memoList, isAdmin, porkAnalysis, ops]);

  const dayIdx = dates.indexOf(homeDay);
  const priceOnly = pending.filter(order => reviewGroup(order, checks) === '集中核价');
  const separate = pending.filter(order => reviewGroup(order, checks) === '单独处理');
  const ready = pending.filter(order => reviewGroup(order, checks) === '可确认');
  const checking = pending.length - priceOnly.length - separate.length - ready.length;
  const audited = confirmed.filter(order => order.original?.length && order.receipts);
  const reviewedPrices = audited.reduce((sum,order) => sum + order.lines.filter(line =>
    line.charge?.why === '按平台单价' && line.charge.checked).length, 0);

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      <div className="ph">
        <div>
          <h1>总览</h1>
          <div className="s" style={{ marginTop: 2 }}>
            {user?.name}，当前共管理 {orders.length} 笔订单 · 已确认 {confirmed.length} 单
          </div>
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {isAdmin && (
            <button type="button" className="btn" onClick={() => navigate('/import')}>
              导入阳光表格
            </button>
          )}
          <button type="button" className="btn" onClick={() => navigate('/scan')}>
            识别手写单
          </button>
          <button type="button" className="btn pri" onClick={() => navigate('/new')}>
            + 新建订单
          </button>
        </div>
      </div>

      <div className="home-grid">
        <div style={{ display: 'grid', gap: 18, minWidth: 0 }}>
          <section className="pn">
            <div className="pn-hd">
              <h2 style={{ marginRight: 'auto' }}>全流程概览</h2>
              <button className="btn sm" onClick={() => navigate('/orders?filter=待审核')}>
                待审核 {pending.length} 单 · {pending.reduce((sum,order) => sum + order.lines.length,0)} 行
              </button>
            </div>
            {pending.length > 0 && <div className="review-routing">
              <div className="review-distribution" aria-hidden="true">
                {[priceOnly.length,separate.length,ready.length,checking].map((count,index) =>
                  <span key={index} style={{flex:count}} />)}
              </div>
              <button className="btn lk" disabled={!priceOnly.length} onClick={() => navigate('/orders?filter=集中核价')}>
                集中核价 {priceOnly.length} 单 · {priceOnly.reduce((sum,order) => sum + checks[order.id].lines.length,0)} 处价差
              </button>
              <button className="btn lk" disabled={!separate.length} onClick={() => navigate('/orders?filter=单独处理')}>单独处理 {separate.length} 单</button>
              <button className="btn lk" disabled={!ready.length} onClick={() => navigate('/orders?filter=可确认')}>可确认 {ready.length} 单</button>
              {checking > 0 && <span>核对中 {checking} 单</span>}
            </div>}
            {audited.length > 0 && <div className="pn-hd">
              <strong>阳光对账</strong> 已确认 {audited.length} 单 · {audited.reduce((sum,order) => sum + order.lines.length,0)} 行
              <span>其中 {reviewedPrices} 行按平台单价核准</span>
              <button className="btn lk" style={{marginLeft:'auto'}} onClick={() => navigate('/orders?filter=阳光已核')}>查看凭据 ›</button>
            </div>}
            <div className="overview-counts oa-stagger">
              <button type="button" className="overview-tile" onClick={() => navigate('/orders?filter=已确认')}>
                <span>已确认</span>
                <strong>{confirmed.length}</strong>
              </button>
              <button type="button" className="overview-tile go" onClick={() => navigate('/track')}>
                <span>待再配送</span>
                <strong>{at('待再配送')}</strong>
              </button>
              <button type="button" className="overview-tile" onClick={() => navigate('/pick')}>
                <span>待排班</span>
                <strong>{at('待排班')}</strong>
              </button>
              <button type="button" className="overview-tile" onClick={() => navigate('/pick')}>
                <span>待分拣</span>
                <strong>{at('待备货')}</strong>
              </button>
              <button type="button" className="overview-tile" onClick={() => navigate('/ship')}>
                <span>物流配送</span>
                <strong>{at('配送中', '待发车', '待验收', '异常待跟进')}</strong>
              </button>
              <button type="button" className="overview-tile hot" onClick={() => navigate('/service')}>
                <span>售后处理中</span>
                <strong>{confirmed.filter((o) => o.flow && o.flow.state !== '已结案').length}</strong>
              </button>
            </div>
          </section>

          <section className="pn">
            <div className="pn-hd">
              <h2>配送订单</h2>
              <div className="oa-date-stepper">
                <button
                  type="button"
                  className="btn sm"
                  disabled={dayIdx <= 0}
                  onClick={() => dayIdx > 0 && setHomeDay(dates[dayIdx - 1])}
                >
                  ‹
                </button>
                <select className="in" value={homeDay} onChange={(e) => setHomeDay(e.target.value)}>
                  {dates.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn sm"
                  disabled={dayIdx === -1 || dayIdx >= dates.length - 1}
                  onClick={() => dayIdx < dates.length - 1 && setHomeDay(dates[dayIdx + 1])}
                >
                  ›
                </button>
              </div>
              <span className="s" style={{ marginRight: 'auto', fontSize: 13 }}>
                {dayOrders.length} 单 · 已知重量 {fmtNum(dayKg)} 公斤
              </span>
              <button type="button" className="btn lk" onClick={() => navigate('/orders')}>
                全部订单 →
              </button>
            </div>
            <div className="pn-sc" style={{ maxHeight: 420 }}>
              <table>
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>客户</th>
                    <th>订单号</th>
                    <th>来源</th>
                    <th className="num">商品</th>
                    <th>进度</th>
                    <th>负责人</th>
                  </tr>
                </thead>
                <tbody>
                  {dayOrders.length ? (
                    dayOrders.map((o) => {
                      const wf = workflowInfo(o);
                      const prob = o.status === '待审核' ? orderProblems(o, checks) : null;
                      return (
                        <tr key={o.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/orders?id=${encodeURIComponent(o.id)}`)}>
                          <td style={{ color: 'var(--s)' }}>{o.date.slice(11, 16) || '—'}</td>
                          <td>
                            <span style={{ color: 'var(--gh)', fontWeight: 600 }}>{o.customer}</span>
                          </td>
                          <td style={{ fontFamily: 'monospace', fontSize: 12.5, color: 'var(--s)' }}>{o.serial || o.id.slice(0, 8)}</td>
                          <td>{o.source}</td>
                          <td className="num" style={{ fontWeight: 600 }}>{o.lines.length} 项</td>
                          <td>
                            <span className={`st ${prob?.blocked ? 'w' : 'ok'}`}>{prob ? prob.text : wf.status}</span>
                          </td>
                          <td style={{ color: 'var(--s)' }}>{staffName(o.assignee) || '—'}</td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan={7} style={{ textAlign: 'center', color: 'var(--s)', padding: 40 }}>
                        当天暂无配送订单
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        <aside style={{ display: 'grid', gap: 18 }}>
          <section className="pn">
            <div className="pn-hd">
              <h2 style={{ marginRight: 'auto' }}>待跟进事项</h2>
              {todos.length > 0 && <span className="st w">{todos.length} 项</span>}
            </div>
            <div className="oa-stagger" style={{ padding: 14, display: 'grid', gap: 8 }}>
              {todos.length ? (
                todos.map((t) => (
                  <button key={t.key} type="button" className="oa-todo-item" onClick={() => navigate(t.path)}>
                    <span>{t.label}</span>
                    <strong>
                      {t.count} {t.unit} ›
                    </strong>
                  </button>
                ))
              ) : (
                <div style={{ padding: '18px 12px', textAlign: 'center', color: 'var(--s)', fontSize: 13 }}>
                  当前无待跟进异常
                </div>
              )}
            </div>
          </section>

          {isAdmin && ops && porkAnalysis && (
            <section className="pn">
              <div className="pn-hd">
                <h2 style={{ marginRight: 'auto' }}>白条采购概览</h2>
                <button type="button" className="btn lk" onClick={() => navigate('/pig')}>
                  去测算 →
                </button>
              </div>
              <div style={{ padding: 16, display: 'grid', gap: 12 }}>
                <div style={{ fontSize: 12.5, color: 'var(--s)' }}>{ops.day} · 已确认订单汇总</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div style={{ padding: 12, borderRadius: 12, background: '#f8fafc', border: '1px solid var(--l-soft)' }}>
                    <div style={{ fontSize: 12, color: 'var(--s)', marginBottom: 4 }}>计划采购</div>
                    <strong style={{ fontSize: 22, letterSpacing: '-0.02em' }}>{fmtNum(porkAnalysis.heads)} 头</strong>
                  </div>
                  <div style={{ padding: 12, borderRadius: 12, background: '#f8fafc', border: '1px solid var(--l-soft)' }}>
                    <div style={{ fontSize: 12, color: 'var(--s)', marginBottom: 4 }}>富余预估</div>
                    <strong style={{ fontSize: 22, letterSpacing: '-0.02em' }}>{fmtNum(porkAnalysis.totalSurplus)} 斤</strong>
                  </div>
                </div>
                <span className={`st ${porkAnalysis.risk.level === 'high' ? 'hot' : porkAnalysis.risk.level === 'low' ? 'ok' : 'w'}`}>
                  {porkAnalysis.risk.badge} · {porkAnalysis.risk.title}
                </span>
              </div>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
