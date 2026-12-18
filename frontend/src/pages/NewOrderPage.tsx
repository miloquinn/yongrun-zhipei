import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ordersApi } from '../api/client';
import { ReviewDeskModal } from '../components/ReviewDeskModal';
import { useApp } from '../context/AppContext';
import type { Order, OrderLine } from '../types';

export default function NewOrderPage() {
  const { applySavedOrder, reload, showToast } = useApp();
  const navigate = useNavigate();

  const [customer, setCustomer] = useState('');
  const [date, setDate] = useState('');
  const [rawText, setRawText] = useState('');
  const [model, setModel] = useState('');
  const [lines, setLines] = useState<OrderLine[]>([]);
  const [busy, setBusy] = useState(false);
  const [deskOrder, setDeskOrder] = useState<Order | null>(null);

  const parse = async () => {
    if (!rawText.trim()) return;
    setBusy(true);
    try {
      const parsed = (await ordersApi.parse(rawText, model)) as OrderLine[];
      setLines(parsed);
    } catch (e) {
      showToast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="ph">
        <h1>新建订单</h1>
        <span className="s">粘贴文本或语音转写结果，自动解析商品、数量、单位和加工备注</span>
      </div>

      <section className="pn" style={{ padding: 20, display: 'grid', gap: 14 }}>
        <div className="oa-new-order-row">
          <label style={{ display: 'grid', gap: 4 }}>客户名称<input className="in" value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="如 实验学校一" /></label>
          <label style={{ display: 'grid', gap: 4 }}>计划送达<input className="in" value={date} onChange={(e) => setDate(e.target.value)} placeholder="2026-12-20 06:30" /></label>
          <label style={{ display: 'grid', gap: 4 }}>
            解析方式
            <select className="in" value={model} onChange={(e) => setModel(e.target.value)}>
              <option value="">本地规则快速解析</option>
              <option value="glm-5.3-flashx">GLM-5.3-FlashX</option>
              <option value="minimax-m4-highspeed">MiniMax-M4-Highspeed</option>
            </select>
          </label>
        </div>

        <textarea
          className="in"
          style={{ height: 150, padding: 10 }}
          value={rawText}
          onChange={(e) => setRawText(e.target.value)}
          placeholder="例：土豆 10 袋，五花肉 40 斤（其中 5 斤不要切），大白菜 20 公斤"
        />

        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <button type="button" className="btn" disabled={busy || !rawText.trim()} onClick={parse}>
            {busy ? '正在解析…' : '解析明细'}
          </button>
          <button
            type="button"
            className="btn pri"
            disabled={!lines.length}
            onClick={() =>
              setDeskOrder({
                id: 'ord-' + crypto.randomUUID().slice(0, 12),
                version: 0,
                customer,
                date,
                source: '手工',
                status: '待审核',
                lines,
                original: [],
              })
            }
          >
            进入整单核对 ({lines.length})
          </button>
        </div>

        {busy && (
          <div className="oa-scan-card" role="status" aria-live="polite">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="oa-pulse-dot" />
              <strong style={{ fontSize: 13.5, color: 'var(--ink)' }}>正在智能解析订单文本，提取商品、数量与加工要求…</strong>
            </div>
            <div className="oa-pulse-track">
              <div className="oa-pulse-bar" />
            </div>
          </div>
        )}

        {lines.length > 0 && (
          <div className="pn-sc" style={{ border: '1px solid var(--l)', borderRadius: 10 }}>
            <table>
              <thead><tr><th>原文</th><th>匹配商品</th><th className="num">数量</th><th>单位</th><th>备注</th></tr></thead>
              <tbody>
                {lines.map((l, idx) => (
                  <tr key={idx}>
                    <td>{l.raw}</td>
                    <td>{l.name || '待匹配'}</td>
                    <td className="num">{l.qty}</td>
                    <td>{l.unit}</td>
                    <td>{l.note || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {deskOrder && (
        <ReviewDeskModal
          source={deskOrder}
          onClose={() => setDeskOrder(null)}
          onSaved={async (saved) => {
            applySavedOrder(saved);
            setDeskOrder(null);
            await reload();
            navigate(`/orders?id=${encodeURIComponent(saved.id)}`);
          }}
        />
      )}
    </div>
  );
}
