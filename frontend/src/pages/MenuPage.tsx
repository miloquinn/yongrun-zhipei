import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { menuApi, ordersApi } from '../api/client';
import { useApp } from '../context/AppContext';

interface RawMenuRow {
  day?: string | null;
  meal?: string | null;
  servings?: number | null;
  prep?: string | null;
  dish?: string | null;
  ingredient?: string | null;
  grams?: number | null;
  yield_pct?: number | null;
}

interface Dish {
  dish: string;
  ingredient: string;
  grams: number;
  yield_pct: number;
  note: string;
  day?: string;
  meal?: string;
  servings?: number;
  needsIngredient?: boolean;
  needsGrams?: boolean;
}

const DEFAULT_DISHES: Dish[] = [
  { dish: '红烧肉', ingredient: '五花肉', grams: 80, yield_pct: 90, note: '' },
  { dish: '清炒上海青', ingredient: '上海青', grams: 150, yield_pct: 80, note: '' },
];

export default function MenuPage() {
  const { ops, reload, showToast } = useApp();
  const navigate = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);
  const lastFileRef = useRef<File | null>(null);

  const [customer, setCustomer] = useState('');
  const [date, setDate] = useState(ops?.day || '');
  const [count, setCount] = useState(100);
  const [dishes, setDishes] = useState<Dish[]>(DEFAULT_DISHES);
  const [saving, setSaving] = useState(false);

  // Image / Excel AI recognition state
  const [dragging, setDragging] = useState(false);
  const [recognizing, setRecognizing] = useState(false);
  const [aiError, setAiError] = useState('');
  const [previewUrl, setPreviewUrl] = useState('');
  const [fileName, setFileName] = useState('');
  const [showPreview, setShowPreview] = useState(true);
  const [zoom, setZoom] = useState(1);

  // Estimated reference prices (yuan/kg)
  const [prices, setPrices] = useState<Record<string, number | null>>({});

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const ingredientKey = useMemo(
    () =>
      Array.from(new Set(dishes.map((d) => d.ingredient.trim()).filter(Boolean)))
        .sort()
        .join('|'),
    [dishes],
  );

  useEffect(() => {
    if (!ingredientKey) {
      setPrices({});
      return;
    }
    let alive = true;
    const names = ingredientKey.split('|');
    const timer = window.setTimeout(async () => {
      try {
        const res = await menuApi.prices(names);
        if (alive) setPrices(res || {});
      } catch {
        // Non-blocking estimate
      }
    }, 260);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [ingredientKey]);

  const processFile = async (file: File, forceAi?: boolean) => {
    const lower = file.name.toLowerCase();
    const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(lower);
    const isExcel = lower.endsWith('.xlsx');
    if (!isImage && !isExcel) {
      showToast('仅支持菜单图片（JPG / PNG / WebP）或 .xlsx 表格', 'warn');
      return;
    }

    lastFileRef.current = file;
    setFileName(file.name || (isImage ? '粘贴的菜单图片.png' : '菜单表格.xlsx'));
    setAiError('');

    if (isImage) {
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return URL.createObjectURL(file);
      });
      setShowPreview(true);
      setZoom(1);
    } else {
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return '';
      });
    }

    setRecognizing(true);
    try {
      const useAi = forceAi ?? isImage;
      const res = (await menuApi.importFile(file, useAi)) as { rows?: RawMenuRow[] };
      const rawRows = res.rows || [];
      if (!rawRows.length) {
        setAiError('未在文件中识别到菜品行，请换一张更清晰的菜单图或改用表格导入。');
        return;
      }

      const mapped: Dish[] = rawRows.map((r) => ({
        dish: (r.dish || '').trim(),
        ingredient: (r.ingredient || '').trim(),
        grams: typeof r.grams === 'number' && r.grams > 0 ? r.grams : 100,
        yield_pct: typeof r.yield_pct === 'number' && r.yield_pct > 0 ? r.yield_pct : 90,
        note: (r.prep || '').trim(),
        day: (r.day || '').trim() || undefined,
        meal: (r.meal || '').trim() || undefined,
        servings: typeof r.servings === 'number' && r.servings > 0 ? r.servings : undefined,
        needsIngredient: !r.ingredient?.trim(),
        needsGrams: r.grams == null,
      }));
      setDishes(mapped);

      const firstDay = mapped.find((r) => r.day && /^\d{4}-\d{2}-\d{2}$/.test(r.day))?.day;
      if (firstDay) setDate(firstDay);
      const firstServings = mapped.find((r) => r.servings)?.servings;
      if (firstServings) setCount(firstServings);

      const missingCount = mapped.filter((r) => r.needsIngredient).length;
      showToast(
        missingCount > 0
          ? `AI 已识别 ${mapped.length} 行，其中 ${missingCount} 行待补录原料`
          : `已成功识别 ${mapped.length} 条菜品原料`,
        'ok',
      );
    } catch (ex) {
      const msg = (ex as Error).message || '菜单识别失败';
      setAiError(msg);
      showToast(msg, 'err');
    } finally {
      setRecognizing(false);
    }
  };

  // Support global Ctrl+V / Cmd+V image paste on this page
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files || []);
      const img = files.find((f) => f.type.startsWith('image/'));
      if (img) {
        e.preventDefault();
        void processFile(img, true);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  const calcKg = (d: Dish) =>
    +((((d.servings || count) * Math.max(0, d.grams || 0)) / 1000 / Math.max(1, d.yield_pct || 100)) * 100).toFixed(2);

  const summary = useMemo(() => {
    let totalKg = 0;
    let estAmount = 0;
    let pricedRows = 0;
    let missingIngredients = 0;
    for (const d of dishes) {
      const name = d.ingredient.trim();
      if (!name) {
        missingIngredients += 1;
        continue;
      }
      const kg = calcKg(d);
      totalKg += kg;
      const p = prices[name];
      if (typeof p === 'number' && p > 0) {
        estAmount += kg * p;
        pricedRows += 1;
      }
    }
    return {
      totalKg: +totalKg.toFixed(2),
      estAmount: +estAmount.toFixed(2),
      pricedRows,
      missingIngredients,
    };
  }, [dishes, count, prices]);

  const handleSaveDraft = async () => {
    if (!customer.trim() || !date) {
      showToast('请先填写客户名称和配送日期', 'warn');
      return;
    }
    const validRows = dishes.filter((d) => d.ingredient.trim());
    if (!validRows.length) {
      showToast('请至少填写一条有效原料后再生成草稿', 'warn');
      return;
    }
    setSaving(true);
    try {
      const lines = validRows.map((d) => ({
        code: '',
        name: d.ingredient.trim(),
        spec: '',
        qty: calcKg(d),
        unit: '公斤',
        note: [d.meal, d.note].filter(Boolean).join(' · '),
        raw: `${d.dish} ${d.ingredient}`.trim(),
        resolved: false,
      }));
      const saved = await ordersApi.save({
        id: '',
        version: 0,
        customer: customer.trim(),
        date: `${date} 06:30`,
        source: '菜单',
        status: '草稿',
        lines,
        original: [],
      });
      await reload();
      showToast('已生成订单草稿', 'ok');
      navigate(`/orders?id=${encodeURIComponent(saved.id)}`);
    } catch (ex) {
      showToast((ex as Error).message, 'err');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="menu-page"
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragging) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const f = e.dataTransfer.files?.[0];
        if (f) void processFile(f);
      }}
    >
      <div className="ph">
        <h1>菜单转订单</h1>
        <span className="s">直接拖入或粘贴菜单图片由 AI 识别，按就餐人数与出净率自动反推采购毛料</span>
        <input
          ref={fileRef}
          type="file"
          accept=".xlsx,image/png,image/jpeg,image/webp"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void processFile(f);
            e.target.value = '';
          }}
        />
        {previewUrl && (
          <button type="button" className="btn sm" onClick={() => setShowPreview((v) => !v)}>
            {showPreview ? '隐藏菜单原图' : '显示菜单原图'}
          </button>
        )}
        <button type="button" className="btn sm" onClick={() => fileRef.current?.click()} disabled={recognizing}>
          上传菜单图 / 表格
        </button>
        <button
          type="button"
          className="btn sm"
          onClick={() => setDishes((d) => [...d, { dish: '', ingredient: '', grams: 100, yield_pct: 90, note: '' }])}
        >
          + 添加菜品
        </button>
      </div>

      {/* 拖拽 / 粘贴 AI 识图入口 */}
      <div
        role="button"
        tabIndex={0}
        className={`menu-dropzone ${dragging ? 'dragging' : ''} ${recognizing ? 'busy' : ''} ${previewUrl ? 'compact' : ''}`}
        onClick={() => !recognizing && fileRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !recognizing) fileRef.current?.click();
        }}
      >
        <div className="menu-drop-ico">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="18" height="18" rx="3" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <path d="m21 15-5-5L5 21" />
          </svg>
        </div>
        <div className="menu-drop-copy">
          <strong>
            {recognizing
              ? `AI 正在识别「${fileName}」中的菜品与原料…`
              : previewUrl
                ? `已载入：${fileName}（继续拖入新图、点击更换或 ⌘V 粘贴即可重新识别）`
                : '把食堂菜单照片 / 截图直接甩到这里，或按 ⌘V 粘贴'}
          </strong>
          <span>
            {recognizing
              ? '自动提取菜名、原料、每人克重、出净率与切配要求，请稍候'
              : '支持 JPG / PNG / WebP 图片 AI 识图，也支持 .xlsx 菜谱表格导入'}
          </span>
        </div>
        {recognizing ? (
          <div className="menu-drop-progress">
            <div className="oa-pulse-track"><div className="oa-pulse-bar" /></div>
          </div>
        ) : (
          <span className="btn sm pri" style={{ pointerEvents: 'none' }}>
            {previewUrl ? '换一张图' : '选择文件'}
          </span>
        )}
      </div>

      {aiError && (
        <div className="menu-alert">
          <span>识别未完成：{aiError}</span>
          {lastFileRef.current && (
            <button
              type="button"
              className="btn sm"
              onClick={() => lastFileRef.current && void processFile(lastFileRef.current, true)}
              disabled={recognizing}
            >
              用 AI 重新识别
            </button>
          )}
        </div>
      )}

      {/* 主工作区：有原图时左图右表对照，无原图时单栏全宽 */}
      <div className={`menu-workspace ${previewUrl && showPreview ? 'with-preview' : ''}`}>
        {previewUrl && showPreview && (
          <aside className="pn menu-preview-card">
            <div className="pn-hd">
              <strong style={{ fontSize: 13.5 }}>菜单原图对照</strong>
              <div style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>
                <button type="button" className="btn sm" onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.25).toFixed(2)))}>
                  缩小
                </button>
                <button type="button" className="btn sm" onClick={() => setZoom((z) => Math.min(2.5, +(z + 0.25).toFixed(2)))}>
                  放大
                </button>
                <button type="button" className="btn sm" onClick={() => setZoom(1)}>
                  还原
                </button>
              </div>
            </div>
            <div className="menu-preview-stage">
              <img
                src={previewUrl}
                alt="菜单原图"
                style={{ transform: `scale(${zoom})`, transformOrigin: 'top left' }}
              />
              {recognizing && <div className="menu-scan-beam" />}
            </div>
          </aside>
        )}

        <section className="pn menu-table-card">
          <div className="pn-hd menu-toolbar">
            <label className="menu-field">
              <span>客户</span>
              <input className="in" value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="学校或食堂名称" />
            </label>
            <label className="menu-field">
              <span>配送日期</span>
              <input type="date" className="in" value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label className="menu-field">
              <span>就餐人数</span>
              <input
                type="number"
                className="in"
                style={{ width: 84 }}
                value={count}
                min={1}
                onChange={(e) => setCount(Math.max(1, Number(e.target.value) || 1))}
              />
            </label>

            <div className="menu-summary-pills">
              <span className="pill">共 {dishes.length} 行</span>
              <span className="pill ok">合计 {summary.totalKg} 公斤</span>
              {summary.pricedRows > 0 && <span className="pill">参考约 ¥{summary.estAmount}</span>}
              {summary.missingIngredients > 0 && (
                <span className="pill warn">{summary.missingIngredients} 行待补原料</span>
              )}
            </div>

            <button
              type="button"
              className="btn pri sm"
              style={{ marginLeft: 'auto' }}
              disabled={saving || recognizing}
              onClick={() => void handleSaveDraft()}
            >
              {saving ? '生成中…' : '生成订单草稿'}
            </button>
          </div>

          <div className="pn-sc">
            <table className="menu-table">
              <thead>
                <tr>
                  <th style={{ width: '17%' }}>菜名</th>
                  <th style={{ width: '17%' }}>原料</th>
                  <th className="num" style={{ width: '11%' }}>每人(g)</th>
                  <th className="num" style={{ width: '11%' }}>出净率%</th>
                  <th style={{ width: '22%' }}>切配备注</th>
                  <th className="num" style={{ width: '13%' }}>需采购(公斤)</th>
                  <th className="num" style={{ width: '9%' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {dishes.map((d, idx) => (
                  <tr key={idx} className={d.needsIngredient && !d.ingredient.trim() ? 'menu-row-warn' : ''}>
                    <td>
                      <input
                        className="in menu-in"
                        value={d.dish}
                        placeholder="菜名"
                        onChange={(e) =>
                          setDishes((p) => p.map((x, i) => (i === idx ? { ...x, dish: e.target.value } : x)))
                        }
                      />
                    </td>
                    <td>
                      <input
                        className={`in menu-in ${!d.ingredient.trim() ? 'menu-in-warn' : ''}`}
                        value={d.ingredient}
                        placeholder="待补原料"
                        onChange={(e) =>
                          setDishes((p) =>
                            p.map((x, i) =>
                              i === idx ? { ...x, ingredient: e.target.value, needsIngredient: false } : x,
                            ),
                          )
                        }
                      />
                    </td>
                    <td className="num">
                      <input
                        type="number"
                        className="in menu-in num"
                        value={d.grams}
                        min={1}
                        onChange={(e) =>
                          setDishes((p) =>
                            p.map((x, i) =>
                              i === idx ? { ...x, grams: Number(e.target.value), needsGrams: false } : x,
                            ),
                          )
                        }
                      />
                    </td>
                    <td className="num">
                      <input
                        type="number"
                        className="in menu-in num"
                        value={d.yield_pct}
                        min={1}
                        max={100}
                        onChange={(e) =>
                          setDishes((p) => p.map((x, i) => (i === idx ? { ...x, yield_pct: Number(e.target.value) } : x)))
                        }
                      />
                    </td>
                    <td>
                      <input
                        className="in menu-in"
                        value={d.note}
                        placeholder={d.meal ? `${d.meal} · 切配说明` : '切丝、切块或分装要求'}
                        onChange={(e) =>
                          setDishes((p) => p.map((x, i) => (i === idx ? { ...x, note: e.target.value } : x)))
                        }
                      />
                    </td>
                    <td className="num">
                      <b>{d.ingredient.trim() ? calcKg(d) : '—'}</b>
                    </td>
                    <td className="num">
                      <button
                        type="button"
                        className="btn sm danger"
                        onClick={() => setDishes((p) => p.filter((_, i) => i !== idx))}
                      >
                        删
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
