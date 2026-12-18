import { useCallback, useEffect, useState } from 'react';
import { apiRequest, directoryApi } from '../api/client';
import { Modal } from '../components/Modal';
import { TableSkeletonRows } from '../components/Skeleton';
import { useApp } from '../context/AppContext';
import type { Product } from '../types';

interface DirectoryResponse {
  items: Product[];
  brands: string[];
  categories: Record<string, number>;
  total: number;
  page: number;
}

const EMPTY_FORM = {
  code: '',
  revision: '',
  name: '',
  spec: '',
  unit: '斤',
  brand: '',
  category: '',
  barcode: '',
  origin: '',
  priceYuan: '',
};

export default function CatalogPage() {
  const { showToast } = useApp();
  const [q, setQ] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [category, setCategory] = useState('');
  const [brand, setBrand] = useState('');
  const [status, setStatus] = useState<'on' | 'off' | 'all' | 'demo'>('on');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(50);
  const [data, setData] = useState<DirectoryResponse>({ items: [], brands: [], categories: {}, total: 0, page: 1 });
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Record<string, Product>>({});
  const [compareOpen, setCompareOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = (await directoryApi.browse({ q, category, brand, status, page, size: pageSize })) as DirectoryResponse;
      setData(res);
    } catch (e) {
      showToast(e instanceof Error ? e.message : '加载商品档案失败', 'err');
    } finally {
      setLoading(false);
    }
  }, [q, category, brand, status, page, pageSize, showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const selectedList = Object.values(selected);
  const allCurrentSelected = data.items.length > 0 && data.items.every((p) => !!selected[p.code]);

  const toggleAllCurrent = () => {
    const next = { ...selected };
    if (allCurrentSelected) {
      for (const p of data.items) delete next[p.code];
    } else {
      for (const p of data.items) next[p.code] = p;
    }
    setSelected(next);
  };

  const toggleOne = (p: Product) => {
    const next = { ...selected };
    if (next[p.code]) delete next[p.code];
    else next[p.code] = p;
    setSelected(next);
  };

  const openAdd = () => {
    setForm(EMPTY_FORM);
    setEditOpen(true);
  };

  const openEdit = (p: Product) => {
    setForm({
      code: p.code,
      revision: p.revision || '',
      name: p.name || '',
      spec: p.spec || '',
      unit: p.unit || '斤',
      brand: p.brand || '',
      category: p.category || '',
      barcode: p.barcode || '',
      origin: p.origin || '',
      priceYuan: p.price_cents != null ? (p.price_cents / 100).toFixed(2) : '',
    });
    setEditOpen(true);
  };

  const handleSave = async () => {
    if (!form.name.trim()) {
      showToast('请填写品名', 'err');
      return;
    }
    setSaving(true);
    try {
      const cents = form.priceYuan.trim() ? Math.round(Number(form.priceYuan) * 100) : null;
      const code = form.code.trim() || `SP${Date.now().toString(36).toUpperCase()}`;
      await directoryApi.save({
        code,
        revision: form.revision,
        name: form.name.trim(),
        spec: form.spec.trim(),
        unit: form.unit.trim() || '斤',
        brand: form.brand.trim(),
        category: form.category.trim(),
        barcode: form.barcode.trim(),
        origin: form.origin.trim(),
        price_cents: Number.isFinite(cents as number) ? cents : null,
      });
      showToast(form.code ? '商品已更新' : '已新增商品', 'ok');
      setEditOpen(false);
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : '保存失败', 'err');
    } finally {
      setSaving(false);
    }
  };

  const handleBatchStatus = async (action: 'disable' | 'restore', items: Product[]) => {
    const revisions: Record<string, string> = {};
    for (const p of items) revisions[p.code] = p.revision || '';
    try {
      if (action === 'disable') await directoryApi.disable(revisions);
      else await directoryApi.restore(revisions);
      showToast(action === 'disable' ? `已停用 ${items.length} 项` : `已恢复 ${items.length} 项`, 'ok');
      setSelected({});
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : '操作失败', 'err');
    }
  };

  const handleImport = async (file: File) => {
    setImporting(true);
    try {
      const res = await directoryApi.importFile(file);
      showToast(`已导入商品档案（共 ${res.total} 项，启用 ${res.active} 项）`, 'ok');
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : '导入失败', 'err');
    } finally {
      setImporting(false);
    }
  };

  const handleExport = async () => {
    try {
      const res = await apiRequest<Response>(directoryApi.exportUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          codes: selectedList.map((p) => p.code),
          q,
          category,
          brand,
          status,
        }),
      });
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = '商品档案.xlsx';
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      showToast(e instanceof Error ? e.message : '导出失败', 'err');
    }
  };

  const totalPages = Math.max(1, Math.ceil(data.total / pageSize));
  const categoryEntries = Object.entries(data.categories).filter(([k]) => k && k.trim());
  const allCatTotal = Object.values(data.categories).reduce((a, b) => a + b, 0);

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="ph">
        <h1>商品档案</h1>
        <span className="s">共 {data.total.toLocaleString()} 项商品 · 支持按分类浏览、多维筛选与 Excel 批量更新</span>
        <label className="btn" style={{ cursor: 'pointer' }}>
          {importing ? '导入中…' : '导入档案 (.xlsx)'}
          <input
            type="file"
            accept=".xlsx,.xls"
            style={{ display: 'none' }}
            disabled={importing}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImport(f);
              e.target.value = '';
            }}
          />
        </label>
        <button type="button" className="btn" onClick={handleExport}>
          导出 {selectedList.length > 0 ? `已选(${selectedList.length})` : '当前筛选'}
        </button>
        <button type="button" className="btn pri" onClick={openAdd}>
          + 新增商品
        </button>
      </div>

      <div className="oa-catalog-layout">
        <aside className="pn oa-catalog-cat-aside">
          <div className="pn-hd" style={{ padding: '12px 14px' }}>
            <h2 style={{ fontSize: 14 }}>商品分类</h2>
            <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--s)' }}>{categoryEntries.length} 类</span>
          </div>
          <div className="oa-catalog-cat-list">
            <button
              type="button"
              className={`oa-nav-item ${category === '' ? 'active' : ''}`}
              onClick={() => {
                setCategory('');
                setPage(1);
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>全部商品</span>
              <span className="oa-badge info">{allCatTotal || data.total}</span>
            </button>
            {categoryEntries.map(([cat, cnt]) => (
              <button
                key={cat}
                type="button"
                className={`oa-nav-item ${category === cat ? 'active' : ''}`}
                onClick={() => {
                  setCategory(cat);
                  setPage(1);
                }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={cat}>{cat}</span>
                <span className="oa-badge" style={{ background: category === cat ? '#dbeafe' : '#f1f5f9', color: category === cat ? 'var(--gh)' : 'var(--s)' }}>
                  {cnt}
                </span>
              </button>
            ))}
          </div>
        </aside>

        <section className="pn" style={{ minWidth: 0 }}>
          <div className="pn-hd" style={{ justifyContent: 'space-between' }}>
            <form
              style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', flex: 1 }}
              onSubmit={(e) => {
                e.preventDefault();
                setQ(searchInput.trim());
                setPage(1);
              }}
            >
              <input
                className="in"
                style={{ width: 240 }}
                placeholder="搜品名 / 规格 / 编码 / 条码…"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
              <select
                className="in"
                style={{ maxWidth: 160 }}
                value={brand}
                onChange={(e) => {
                  setBrand(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">全部品牌</option>
                {data.brands.slice(0, 300).map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            <select
              className="in"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as 'on' | 'off' | 'all' | 'demo');
                setPage(1);
              }}
            >
              <option value="on">仅在用</option>
              <option value="off">已停用</option>
              <option value="all">全部状态</option>
              <option value="demo">基础演示</option>
            </select>
            <button type="submit" className="btn pri">
              查询
            </button>
          </form>

          {selectedList.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className="st ok">已选 {selectedList.length} 项</span>
              {selectedList.length >= 2 && (
                <button type="button" className="btn sm" onClick={() => setCompareOpen(true)}>
                  对比字段
                </button>
              )}
              <button type="button" className="btn sm" onClick={() => void handleBatchStatus('disable', selectedList)}>
                批量停用
              </button>
              <button type="button" className="btn sm" onClick={() => void handleBatchStatus('restore', selectedList)}>
                批量恢复
              </button>
              <button type="button" className="btn sm lk" onClick={() => setSelected({})}>
                清空
              </button>
            </div>
          )}
        </div>

        <div className="pn-sc">
          <table>
            <thead>
              <tr>
                <th style={{ width: 38 }}>
                  <input type="checkbox" checked={allCurrentSelected} onChange={toggleAllCurrent} />
                </th>
                <th style={{ whiteSpace: 'nowrap' }}>编码</th>
                <th style={{ whiteSpace: 'nowrap' }}>品名 / 规格</th>
                <th style={{ whiteSpace: 'nowrap' }}>品牌 / 分类</th>
                <th style={{ whiteSpace: 'nowrap' }}>计价单位</th>
                <th className="num" style={{ whiteSpace: 'nowrap' }}>参考单价</th>
                <th style={{ whiteSpace: 'nowrap' }}>状态</th>
                <th className="num" style={{ whiteSpace: 'nowrap' }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {loading && <TableSkeletonRows cols={8} rows={8} />}
              {!loading && data.items.length === 0 && (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', color: 'var(--s)', padding: 28 }}>
                    没有匹配的商品记录
                  </td>
                </tr>
              )}
              {!loading &&
                data.items.map((p) => (
                  <tr key={p.code}>
                    <td>
                      <input type="checkbox" checked={!!selected[p.code]} onChange={() => toggleOne(p)} />
                    </td>
                    <td style={{ fontFamily: 'monospace', fontSize: 12, color: 'var(--s)' }}>{p.code}</td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{p.name}</div>
                      {p.spec && <div style={{ fontSize: 12, color: 'var(--s)' }}>{p.spec}</div>}
                    </td>
                    <td>
                      <div>{p.brand || p.fields?.['商品品牌'] || '—'}</div>
                      <div style={{ fontSize: 12, color: 'var(--s)' }}>{p.category || p.fields?.['商品类别'] || '未分类'}</div>
                    </td>
                    <td>{p.unit}</td>
                    <td className="num" style={{ fontWeight: 600, color: 'var(--gh)' }}>
                      {p.price_cents != null ? `¥${(p.price_cents / 100).toFixed(2)}` : '—'}
                    </td>
                    <td>
                      <span className={`st ${p.active === false ? 'w' : 'ok'}`}>
                        {p.active === false ? '已停用' : '在用'}
                      </span>
                    </td>
                    <td className="num">
                      <div style={{ display: 'inline-flex', gap: 6 }}>
                        <button type="button" className="btn sm" onClick={() => openEdit(p)}>
                          编辑
                        </button>
                        {p.active === false ? (
                          <button type="button" className="btn sm lk" onClick={() => void handleBatchStatus('restore', [p])}>
                            恢复
                          </button>
                        ) : (
                          <button type="button" className="btn sm danger" onClick={() => void handleBatchStatus('disable', [p])}>
                            停用
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>

        <div className="pn-hd oa-catalog-foot" style={{ borderTop: '1px solid var(--l)', borderBottom: 0, justifyContent: 'space-between' }}>
          <span style={{ fontSize: 12.5, color: 'var(--s)' }}>
            共 {data.total.toLocaleString()} 条 · 第 {data.page} / {totalPages} 页
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <select
              className="in"
              style={{ height: 30, fontSize: 12.5, padding: '2px 8px' }}
              value={pageSize}
              aria-label="每页显示条数"
              onChange={(e) => {
                setPageSize(Number(e.target.value) as 20 | 50 | 100);
                setPage(1);
              }}
            >
              <option value={20}>20 条 / 页</option>
              <option value={50}>50 条 / 页</option>
              <option value={100}>100 条 / 页</option>
            </select>
            <button type="button" className="btn sm" disabled={page <= 1} onClick={() => setPage((x) => Math.max(1, x - 1))}>
              上一页
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={page >= totalPages}
              onClick={() => setPage((x) => Math.min(totalPages, x + 1))}
            >
              下一页
            </button>
          </div>
        </div>
      </section>
      </div>

      <Modal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title={form.code ? `编辑商品 · ${form.code}` : '新增商品'}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setEditOpen(false)}>
              取消
            </button>
            <button type="button" className="btn pri" disabled={saving} onClick={handleSave}>
              {saving ? '保存中…' : '保存'}
            </button>
          </>
        }
      >
        <div className="oa-form-grid-2">
          <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
            <span>品名 *</span>
            <input className="in" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
            <span>规格</span>
            <input className="in" value={form.spec} onChange={(e) => setForm({ ...form, spec: e.target.value })} />
          </label>
          <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
            <span>计价单位</span>
            <input className="in" value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} />
          </label>
          <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
            <span>参考单价（元）</span>
            <input
              className="in"
              type="number"
              step="0.01"
              value={form.priceYuan}
              onChange={(e) => setForm({ ...form, priceYuan: e.target.value })}
            />
          </label>
          <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
            <span>品牌</span>
            <input className="in" value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} />
          </label>
          <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
            <span>分类</span>
            <input className="in" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} />
          </label>
          <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
            <span>条码</span>
            <input className="in" value={form.barcode} onChange={(e) => setForm({ ...form, barcode: e.target.value })} />
          </label>
          <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
            <span>产地</span>
            <input className="in" value={form.origin} onChange={(e) => setForm({ ...form, origin: e.target.value })} />
          </label>
        </div>
      </Modal>

      <Modal open={compareOpen} onClose={() => setCompareOpen(false)} title={`商品字段对比（${selectedList.length} 项）`} size="xl">
        <div className="pn-sc">
          <table>
            <thead>
              <tr>
                <th>字段</th>
                {selectedList.map((p) => (
                  <th key={p.code}>{p.name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(
                [
                  ['编码', (p: Product) => p.code],
                  ['规格', (p: Product) => p.spec || '—'],
                  ['单位', (p: Product) => p.unit],
                  ['参考单价', (p: Product) => (p.price_cents != null ? `¥${(p.price_cents / 100).toFixed(2)}` : '—')],
                  ['品牌', (p: Product) => p.brand || '—'],
                  ['分类', (p: Product) => p.category || '—'],
                  ['条码', (p: Product) => p.barcode || '—'],
                  ['产地', (p: Product) => p.origin || '—'],
                ] as Array<[string, (p: Product) => string]>
              ).map(([label, getter]) => (
                <tr key={label}>
                  <td style={{ fontWeight: 600 }}>{label}</td>
                  {selectedList.map((p) => (
                    <td key={p.code}>{getter(p)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Modal>
    </div>
  );
}
