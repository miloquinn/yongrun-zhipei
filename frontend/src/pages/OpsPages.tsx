import { useState } from 'react';
import { accountsApi, opsApi, ordersApi } from '../api/client';
import { Modal } from '../components/Modal';
import { TableSkeletonRows } from '../components/Skeleton';
import { useApp } from '../context/AppContext';
import type { Order, Product, Staff, UnloadingGroup } from '../types';

export function MemoPage() {
  const { memoList } = useApp();

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="ph">
        <h1>加工备忘</h1>
        <span className="s">自动汇总已确认订单中的加工、切配、包装备注</span>
        <span className="st ok">共 {memoList.length} 项</span>
      </div>

      <section className="pn">
        {memoList.length === 0 ? (
          <div style={{ padding: 36, textAlign: 'center', color: 'var(--s)' }}>当前没有加工备注</div>
        ) : (
          <div className="pn-sc">
            <table>
              <thead>
                <tr>
                  <th>客户</th>
                  <th>配送日期</th>
                  <th>商品</th>
                  <th>数量</th>
                  <th>加工备注</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {memoList.map((m, idx) => (
                  <tr key={`${m.order.id}-${idx}`}>
                    <td style={{ fontWeight: 600 }}>{m.order.customer}</td>
                    <td>{m.order.date}</td>
                    <td>
                      <div>{m.line.name}</div>
                      {m.line.spec && <div style={{ fontSize: 12, color: 'var(--s)' }}>{m.line.spec}</div>}
                    </td>
                    <td>
                      {m.line.qty}
                      {m.line.unit}
                    </td>
                    <td>{m.line.note}</td>
                    <td>
                      <span className={`st ${m.state === '冲突' ? 'hot' : m.state === '缺失' ? 'w' : 'ok'}`}>{m.state}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export function UnloadingPage() {
  const { ops, dates, homeDay, setHomeDay, reload, showToast } = useApp();
  const [editing, setEditing] = useState<UnloadingGroup | null>(null);
  const [crewInput, setCrewInput] = useState('0');
  const [saving, setSaving] = useState(false);

  const groups = ops?.unloading || [];

  const openEdit = (g: UnloadingGroup) => {
    setEditing(g);
    setCrewInput(String(g.crew || 0));
  };

  const handleSave = async () => {
    if (!editing) return;
    const crew = Math.max(0, Math.round(Number(crewInput) || 0));
    setSaving(true);
    try {
      await opsApi.saveCrew({ date: editing.date, point: editing.point, slot: editing.slot, crew });
      showToast('卸货人数已更新', 'ok');
      setEditing(null);
      await reload(homeDay);
    } catch (e) {
      showToast(e instanceof Error ? e.message : '保存失败', 'err');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="ph">
        <h1>卸货排班</h1>
        <span className="s">按配送点位与时段汇总重量，核对建议人手与实排人数</span>
        <select className="in" value={homeDay} onChange={(e) => setHomeDay(e.target.value)}>
          <option value="">全部近期配送日</option>
          {dates.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
      </div>

      <section className="pn">
        {groups.length === 0 ? (
          <div style={{ padding: 36, textAlign: 'center', color: 'var(--s)' }}>所选日期暂无待卸货班次</div>
        ) : (
          <div className="pn-sc">
            <table>
              <thead>
                <tr>
                  <th>日期 / 时段</th>
                  <th>配送点位</th>
                  <th>订单数</th>
                  <th className="num">总重量</th>
                  <th>缺重行数</th>
                  <th className="num">建议人数</th>
                  <th className="num">实排人数</th>
                  <th className="num">操作</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <tr key={`${g.date}-${g.point}-${g.slot}`}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{g.date}</div>
                      <div style={{ fontSize: 12, color: 'var(--s)' }}>{g.slot || '默认时段'}</div>
                    </td>
                    <td style={{ fontWeight: 600 }}>{g.point}</td>
                    <td>{g.ids.length} 单</td>
                    <td className="num">{g.kg.toFixed(1)} kg</td>
                    <td>{g.missing > 0 ? <span className="st w">{g.missing} 行待补</span> : '0'}</td>
                    <td className="num">{g.needed} 人</td>
                    <td className="num">
                      <span className={`st ${g.crew < g.needed ? 'hot' : 'ok'}`}>{g.crew} 人</span>
                    </td>
                    <td className="num">
                      <button type="button" className="btn sm" onClick={() => openEdit(g)}>
                        调整人手
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Modal
        open={!!editing}
        onClose={() => setEditing(null)}
        title={editing ? `安排卸货人手 · ${editing.point}` : '安排卸货人手'}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setEditing(null)}>
              取消
            </button>
            <button type="button" className="btn pri" disabled={saving} onClick={handleSave}>
              {saving ? '保存中…' : '保存'}
            </button>
          </>
        }
      >
        {editing && (
          <div style={{ display: 'grid', gap: 12 }}>
            <div style={{ fontSize: 13, color: 'var(--s)' }}>
              {editing.date} {editing.slot} · 预计 {editing.kg.toFixed(1)} kg（系统建议 {editing.needed} 人）
            </div>
            <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
              <span>实排人数</span>
              <input className="in" type="number" min={0} value={crewInput} onChange={(e) => setCrewInput(e.target.value)} />
            </label>
          </div>
        )}
      </Modal>
    </div>
  );
}

export function CustomersPage() {
  const { orders } = useApp();
  const [selectedName, setSelectedName] = useState<string | null>(null);

  const grouped = new Map<string, { name: string; count: number; confirmed: number; items: number; lastDate: string; orders: Order[] }>();
  for (const o of orders) {
    const key = (o.customer || '未填写客户').trim();
    const cur = grouped.get(key) || { name: key, count: 0, confirmed: 0, items: 0, lastDate: '', orders: [] };
    cur.count += 1;
    if (o.status === '已确认') cur.confirmed += 1;
    cur.items += o.lines.length;
    if (!cur.lastDate || o.date > cur.lastDate) cur.lastDate = o.date;
    cur.orders.push(o);
    grouped.set(key, cur);
  }
  const customers = Array.from(grouped.values()).sort((a, b) => b.count - a.count);
  const activeCustomer = selectedName ? grouped.get(selectedName) || null : null;

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="ph">
        <h1>客户视图</h1>
        <span className="s">按客户聚合历史订单、已确认单数及商品需求</span>
        <span className="st ok">共 {customers.length} 位客户</span>
      </div>

      <section className="pn">
        {customers.length === 0 ? (
          <div style={{ padding: 36, textAlign: 'center', color: 'var(--s)' }}>暂无客户订单数据</div>
        ) : (
          <div className="pn-sc">
            <table>
              <thead>
                <tr>
                  <th>客户名称</th>
                  <th className="num">订单总数</th>
                  <th className="num">已确认</th>
                  <th className="num">累计商品行</th>
                  <th>最近配送日</th>
                  <th className="num">明细</th>
                </tr>
              </thead>
              <tbody>
                {customers.map((c) => (
                  <tr key={c.name}>
                    <td style={{ fontWeight: 600 }}>{c.name}</td>
                    <td className="num">{c.count} 单</td>
                    <td className="num">{c.confirmed} 单</td>
                    <td className="num">{c.items} 行</td>
                    <td>{c.lastDate || '—'}</td>
                    <td className="num">
                      <button type="button" className="btn sm" onClick={() => setSelectedName(c.name)}>
                        查看订单
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Modal open={!!activeCustomer} onClose={() => setSelectedName(null)} title={`客户订单 · ${activeCustomer?.name || ''}`} size="xl">
        {activeCustomer && (
          <div className="pn-sc">
            <table>
              <thead>
                <tr>
                  <th>配送日期</th>
                  <th>来源</th>
                  <th className="num">商品数</th>
                  <th>状态</th>
                  <th>履约进度</th>
                </tr>
              </thead>
              <tbody>
                {activeCustomer.orders.map((o) => (
                  <tr key={o.id}>
                    <td>{o.date}</td>
                    <td>{o.source}</td>
                    <td className="num">{o.lines.length} 项</td>
                    <td>
                      <span className={`st ${o.status === '已确认' ? 'ok' : 'w'}`}>{o.status}</span>
                    </td>
                    <td>{o.delivery?.state || '未排车'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Modal>
    </div>
  );
}

export function RecommendPage() {
  const { showToast } = useApp();
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<Product[]>([]);

  const handleSearch = async (ai: boolean) => {
    if (!q.trim()) {
      showToast('请输入品名、用途或口感描述', 'err');
      return;
    }
    setLoading(true);
    try {
      const list = await ordersApi.searchProducts(q.trim(), ai);
      setResults(list);
      if (list.length === 0) showToast('未找到推荐商品', 'warn');
    } catch (e) {
      showToast(e instanceof Error ? e.message : '检索失败', 'err');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="ph">
        <h1>智能选品推荐</h1>
        <span className="s">结合商品档案与 AI 语义检索，为缺货或模糊需求快速找替代品</span>
      </div>

      <section className="pn">
        <div className="pn-hd">
          <input
            className="in"
            style={{ width: 380, maxWidth: '100%' }}
            placeholder="输入需求描述，如：学校炖汤排骨、190ml 酸奶整箱…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleSearch(true);
            }}
          />
          <button type="button" className="btn" disabled={loading} onClick={() => void handleSearch(false)}>
            档案检索
          </button>
          <button type="button" className="btn pri" disabled={loading} onClick={() => void handleSearch(true)}>
            {loading ? '推荐中…' : 'AI 智能选品'}
          </button>
        </div>

        {!loading && results.length === 0 ? (
          <div style={{ padding: 36, textAlign: 'center', color: 'var(--s)' }}>输入品名或采购场景开始选品</div>
        ) : (
          <div className="pn-sc">
            <table>
              <thead>
                <tr>
                  <th>编码</th>
                  <th>品名 / 规格</th>
                  <th>计价单位</th>
                  <th className="num">参考单价</th>
                  <th>来源</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <TableSkeletonRows cols={5} rows={6} />
                ) : (
                  results.map((p) => (
                    <tr key={p.code}>
                      <td style={{ fontFamily: 'monospace', fontSize: 12 }}>{p.code}</td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{p.name}</div>
                        {p.spec && <div style={{ fontSize: 12, color: 'var(--s)' }}>{p.spec}</div>}
                      </td>
                      <td>{p.unit}</td>
                      <td className="num" style={{ fontWeight: 600, color: 'var(--gh)' }}>
                        {p.price_cents != null ? `¥${(p.price_cents / 100).toFixed(2)}` : '—'}
                      </td>
                      <td>
                        <span className={`st ${p.recommended ? 'ok' : ''}`}>{p.recommended ? 'AI 推荐' : '档案匹配'}</span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export function StaffPage() {
  const { staff, isAdmin, user, reload, showToast } = useApp();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Staff | null>(null);
  const [username, setUsername] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<'admin' | 'staff'>('staff');
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);

  const openCreate = () => {
    setEditing(null);
    setUsername('');
    setName('');
    setRole('staff');
    setPassword('');
    setModalOpen(true);
  };

  const openEdit = (s: Staff) => {
    setEditing(s);
    setUsername(s.username);
    setName(s.name);
    setRole(s.role);
    setPassword('');
    setModalOpen(true);
  };

  const handleSave = async () => {
    if (!name.trim() || (!editing && (!username.trim() || !password))) {
      showToast('请完整填写姓名、账号及密码', 'err');
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        const payload: Record<string, unknown> = { name: name.trim(), role };
        if (password) payload.password = password;
        await accountsApi.saveStaff(payload, editing.id);
        showToast('人员信息已更新', 'ok');
      } else {
        await accountsApi.saveStaff({ username: username.trim(), name: name.trim(), role, password });
        showToast('已新增人员账号', 'ok');
      }
      setModalOpen(false);
      await reload();
    } catch (e) {
      showToast(e instanceof Error ? e.message : '保存失败', 'err');
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (s: Staff) => {
    try {
      await accountsApi.saveStaff({ active: !s.active }, s.id);
      showToast(s.active ? `已停用 ${s.name}` : `已启用 ${s.name}`, 'ok');
      await reload();
    } catch (e) {
      showToast(e instanceof Error ? e.message : '操作失败', 'err');
    }
  };

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="ph">
        <h1>人员与权限</h1>
        <span className="s">管理工作台成员账号、角色权限与在职状态</span>
        {isAdmin && (
          <button type="button" className="btn pri" onClick={openCreate}>
            + 新增人员
          </button>
        )}
      </div>

      <section className="pn">
        <div className="pn-sc">
          <table>
            <thead>
              <tr>
                <th>姓名</th>
                <th>登录账号</th>
                <th>角色</th>
                <th>状态</th>
                {isAdmin && <th className="num">操作</th>}
              </tr>
            </thead>
            <tbody>
              {staff.map((s) => (
                <tr key={s.id}>
                  <td style={{ fontWeight: 600 }}>
                    {s.name}
                    {user?.id === s.id && (
                      <span className="st ok" style={{ marginLeft: 8 }}>
                        当前
                      </span>
                    )}
                  </td>
                  <td style={{ fontFamily: 'monospace' }}>{s.username}</td>
                  <td>{s.role === 'admin' ? '管理员' : '业务员'}</td>
                  <td>
                    <span className={`st ${s.active ? 'ok' : 'w'}`}>{s.active ? '启用中' : '已停用'}</span>
                  </td>
                  {isAdmin && (
                    <td className="num">
                      <div style={{ display: 'inline-flex', gap: 6 }}>
                        <button type="button" className="btn sm" onClick={() => openEdit(s)}>
                          编辑
                        </button>
                        {user?.id !== s.id && (
                          <button type="button" className="btn sm danger" onClick={() => void toggleActive(s)}>
                            {s.active ? '停用' : '启用'}
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? `编辑人员 · ${editing.name}` : '新增人员'}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setModalOpen(false)}>
              取消
            </button>
            <button type="button" className="btn pri" disabled={saving} onClick={handleSave}>
              {saving ? '保存中…' : '保存'}
            </button>
          </>
        }
      >
        <div style={{ display: 'grid', gap: 12 }}>
          {!editing && (
            <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
              <span>登录账号 *</span>
              <input className="in" value={username} onChange={(e) => setUsername(e.target.value)} />
            </label>
          )}
          <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
            <span>姓名 *</span>
            <input className="in" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
            <span>角色</span>
            <select className="in" value={role} onChange={(e) => setRole(e.target.value as 'admin' | 'staff')}>
              <option value="staff">业务员</option>
              <option value="admin">管理员</option>
            </select>
          </label>
          <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
            <span>{editing ? '重置密码（留空则不修改）' : '初始密码 *'}</span>
            <input className="in" type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
        </div>
      </Modal>
    </div>
  );
}
