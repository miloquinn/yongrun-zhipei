import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { opsApi } from '../api/client';
import { useApp } from '../context/AppContext';
import type { PorkCut } from '../types';

export default function CutsPage() {
  const { ops, reload, showToast } = useApp();
  const navigate = useNavigate();
  const [whole, setWhole] = useState(11.8);
  const [pork, setPork] = useState<PorkCut[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!ops?.standard) return;
    setWhole(ops.standard.whole);
    setPork(ops.standard.pork.map((x) => ({ ...x })));
  }, [ops]);

  if (!ops) return null;
  const totalRate = pork.reduce((acc, x) => acc + (x.rate || 0), 0);

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="ph">
        <h1>分割标准</h1>
        <span className="s">出成合计 {Math.round(totalRate * 100) / 100}%（不超过 100%）</span>
        <button type="button" className="btn sm" onClick={() => navigate('/pig')}>
          ← 返回白条测算
        </button>
        <button
          type="button"
          className="btn sm"
          onClick={() => {
            setWhole(ops.reference.whole);
            setPork(ops.reference.pork.map((x) => ({ ...x })));
            showToast('已恢复默认比例和参考价', 'info');
          }}
        >
          恢复默认
        </button>
        <button
          type="button"
          className="btn sm pri"
          disabled={saving}
          onClick={async () => {
            setSaving(true);
            try {
              await opsApi.savePorkStandard({ whole, pork });
              await reload(ops.day, true);
              showToast('分割标准已保存', 'ok');
            } catch (e) {
              showToast((e as Error).message, 'err');
            } finally {
              setSaving(false);
            }
          }}
        >
          保存标准
        </button>
      </div>

      <section className="pn">
        <div className="pn-hd">
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span>标准白条单价（元/斤）</span>
            <input type="number" className="in" style={{ width: 96, textAlign: 'right' }} step={0.01} min={0.01} value={whole} onChange={(e) => setWhole(Number(e.target.value) || 0)} />
          </label>
        </div>
        <div className="pn-sc">
          <table>
            <thead>
              <tr>
                <th>部位</th>
                <th className="num">出成比例 %</th>
                <th className="num">单价系数</th>
                <th className="num">参考价（元/斤）</th>
              </tr>
            </thead>
            <tbody>
              {pork.map((x, idx) => (
                <tr key={x.name}>
                  <td><b>{x.name}</b></td>
                  <td className="num">
                    <input
                      type="number"
                      className="in"
                      style={{ width: 92, textAlign: 'right' }}
                      step={0.001}
                      min={0}
                      max={100}
                      value={x.rate}
                      onChange={(e) => setPork((p) => p.map((c, i) => (i === idx ? { ...c, rate: Number(e.target.value) || 0 } : c)))}
                    />
                  </td>
                  <td className="num">
                    <input
                      type="number"
                      className="in"
                      style={{ width: 92, textAlign: 'right' }}
                      step={0.001}
                      min={0}
                      max={100}
                      value={x.factor}
                      onChange={(e) => setPork((p) => p.map((c, i) => (i === idx ? { ...c, factor: Number(e.target.value) || 0 } : c)))}
                    />
                  </td>
                  <td className="num">
                    <input
                      type="number"
                      className="in"
                      style={{ width: 92, textAlign: 'right' }}
                      step={0.01}
                      min={0.01}
                      value={x.price}
                      onChange={(e) => setPork((p) => p.map((c, i) => (i === idx ? { ...c, price: Number(e.target.value) || 0 } : c)))}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
