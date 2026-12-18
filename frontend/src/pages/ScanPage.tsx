import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ordersApi } from '../api/client';
import { ReviewDeskModal } from '../components/ReviewDeskModal';
import { useApp } from '../context/AppContext';
import type { Order, OrderLine, Product } from '../types';
import { normalizeDeliveryDate } from '../utils/workflow';

type ReviewRow = { index: number; choices: Product[]; pick: number; reason: string; level: string; ai?: boolean };
type DayStatus = 'queued' | 'matching' | 'ready' | 'saved';

interface DeskSession {
  blob: Blob;
  crossed: string[];
  groups: Array<{ date: string; lines: OrderLine[] }>;
  orders: Order[];
  activeIdx: number;
  dayStates: DayStatus[];
  prematched: Record<number, ReviewRow[]>;
}

interface CropRect {
  x: number; // 0..100 (%)
  y: number; // 0..100 (%)
  w: number; // 8..100 (%)
  h: number; // 8..100 (%)
}

type DragMode = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'w' | 'e';

const FULL_CROP: CropRect = { x: 0, y: 0, w: 100, h: 100 };
const MIN_PCT = 8;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export default function ScanPage() {
  const { applySavedOrder, reload, showToast } = useApp();
  const navigate = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  const [imgUrl, setImgUrl] = useState('');
  const [model, setModel] = useState('glm-5.3-flashx');
  const [crop, setCrop] = useState<CropRect>(FULL_CROP);
  const [zoom, setZoom] = useState(false);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [status, setStatus] = useState('');
  const [session, setSession] = useState<DeskSession | null>(null);
  const bgRunRef = useRef(0);

  useEffect(() => {
    if (!busy) {
      setElapsed(0);
      return;
    }
    const t0 = performance.now();
    const id = window.setInterval(() => {
      setElapsed((performance.now() - t0) / 1000);
    }, 100);
    return () => window.clearInterval(id);
  }, [busy]);

  const chooseFile = (f: File) => {
    if (f.size > 12 * 1024 * 1024) {
      showToast('图片不能超过 12 MB', 'warn');
      return;
    }
    if (imgUrl) URL.revokeObjectURL(imgUrl);
    setImgUrl(URL.createObjectURL(f));
    setCrop(FULL_CROP);
    setZoom(false);
    setStatus('');
  };

  const startDrag = (mode: DragMode, e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const box = stageRef.current?.getBoundingClientRect();
    if (!box || box.width < 10 || box.height < 10) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const init = { ...crop };

    const onMove = (ev: PointerEvent) => {
      const dx = ((ev.clientX - startX) / box.width) * 100;
      const dy = ((ev.clientY - startY) / box.height) * 100;
      let { x, y, w, h } = init;

      if (mode === 'move') {
        x = clamp(init.x + dx, 0, 100 - init.w);
        y = clamp(init.y + dy, 0, 100 - init.h);
      } else {
        if (mode.includes('w')) {
          const nx = clamp(init.x + dx, 0, init.x + init.w - MIN_PCT);
          w = init.w + (init.x - nx);
          x = nx;
        }
        if (mode.includes('e')) {
          w = clamp(init.w + dx, MIN_PCT, 100 - init.x);
        }
        if (mode.includes('n')) {
          const ny = clamp(init.y + dy, 0, init.y + init.h - MIN_PCT);
          h = init.h + (init.y - ny);
          y = ny;
        }
        if (mode.includes('s')) {
          h = clamp(init.h + dy, MIN_PCT, 100 - init.y);
        }
      }
      setCrop({ x, y, w, h });
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const cropBlob = () =>
    new Promise<Blob>((resolve, reject) => {
      const img = imgRef.current;
      if (!img) return reject(new Error('请先选择图片'));
      const sx = Math.floor((img.naturalWidth * crop.x) / 100);
      const sy = Math.floor((img.naturalHeight * crop.y) / 100);
      const sw = Math.max(1, Math.round((img.naturalWidth * crop.w) / 100));
      const sh = Math.max(1, Math.round((img.naturalHeight * crop.h) / 100));
      const canvas = document.createElement('canvas');
      canvas.width = sw;
      canvas.height = sh;
      canvas.getContext('2d')?.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('图片裁剪失败'))), 'image/jpeg', 0.92);
    });

  const startBackgroundPreload = (sess: DeskSession, runId: number) => {
    void (async () => {
      for (let i = 1; i < sess.groups.length; i++) {
        if (bgRunRef.current !== runId) return;
        setSession((prev) => {
          if (!prev || prev.dayStates[i] === 'ready' || prev.dayStates[i] === 'saved') return prev;
          const nextStates = [...prev.dayStates];
          nextStates[i] = 'matching';
          return { ...prev, dayStates: nextStates };
        });
        try {
          const data = await ordersApi.review(sess.orders[i]);
          if (bgRunRef.current !== runId) return;
          setSession((prev) => {
            if (!prev) return prev;
            const nextStates = [...prev.dayStates];
            if (nextStates[i] !== 'saved') nextStates[i] = 'ready';
            return {
              ...prev,
              dayStates: nextStates,
              prematched: { ...prev.prematched, [i]: data },
            };
          });
        } catch {
          if (bgRunRef.current !== runId) return;
          setSession((prev) => {
            if (!prev) return prev;
            const nextStates = [...prev.dayStates];
            if (nextStates[i] === 'matching') nextStates[i] = 'queued';
            return { ...prev, dayStates: nextStates };
          });
        }
      }
    })();
  };

  const openGroups = (groups: Array<{ date: string; lines: OrderLine[] }>, blob: Blob, crossed: string[]) => {
    ++bgRunRef.current;
    const orders: Order[] = groups.map((g, idx) => ({
      id: `scan-${crypto.randomUUID().slice(0, 10)}-${idx}`,
      version: 0,
      customer: '',
      date: normalizeDeliveryDate(g.date || ''),
      source: '扫描',
      status: '待审核',
      lines: g.lines,
      original: [],
    }));
    const dayStates: DayStatus[] = groups.map((_, idx) => (idx === 0 ? 'matching' : 'queued'));
    const nextSession: DeskSession = {
      blob,
      crossed,
      groups,
      orders,
      activeIdx: 0,
      dayStates,
      prematched: {},
    };
    setSession(nextSession);
  };

  const recognize = async () => {
    setBusy(true);
    setStatus('正在按日期和栏目识别，请等待…');
    try {
      const blob = await cropBlob();
      const res = await ordersApi.vision(blob, model);
      if (!res.groups?.length) throw new Error('没有识别到明细，请调整裁剪框后重试');
      setStatus('');
      openGroups(res.groups, blob, res.crossed || []);
    } catch (e) {
      setStatus((e as Error).message || '识别失败');
    } finally {
      setBusy(false);
    }
  };

  const isCropped = crop.x > 0.5 || crop.y > 0.5 || crop.w < 99.5 || crop.h < 99.5;

  const cornerStyle = (pos: 'nw' | 'ne' | 'sw' | 'se'): React.CSSProperties => ({
    position: 'absolute',
    width: 18,
    height: 18,
    cursor: pos === 'nw' || pos === 'se' ? 'nwse-resize' : 'nesw-resize',
    ...(pos.includes('n') ? { top: -3, borderTop: '3.5px solid #2563eb' } : { bottom: -3, borderBottom: '3.5px solid #2563eb' }),
    ...(pos.includes('w') ? { left: -3, borderLeft: '3.5px solid #2563eb' } : { right: -3, borderRight: '3.5px solid #2563eb' }),
    filter: 'drop-shadow(0 0 2px rgba(255,255,255,0.95))',
    borderRadius: 2,
    touchAction: 'none',
  });

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="ph">
        <h1>识别手写单</h1>
        <span className="s">上传后可直接拖动矩形框自由裁剪识别区域，默认授权识别</span>
      </div>

      <section className="pn oa-split-2" style={{ padding: 24 }}>
        <div style={{ display: 'grid', gap: 12 }}>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) chooseFile(f);
              e.target.value = '';
            }}
          />

          {imgUrl ? (
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (e.dataTransfer.files[0]) chooseFile(e.dataTransfer.files[0]);
              }}
              style={{
                border: '1px solid var(--l)',
                borderRadius: 14,
                background: 'linear-gradient(180deg, #f8fafc 0%, #eef2f7 100%)',
                minHeight: 340,
                maxHeight: 540,
                overflow: 'auto',
                display: 'grid',
                placeItems: 'center',
                padding: 18,
                userSelect: 'none',
              }}
            >
              <div
                ref={stageRef}
                style={{
                  position: 'relative',
                  display: 'inline-block',
                  lineHeight: 0,
                  width: zoom ? '160%' : 'auto',
                  maxWidth: zoom ? 'none' : '100%',
                  borderRadius: 10,
                  overflow: 'hidden',
                  boxShadow: '0 10px 28px -8px rgba(15, 23, 42, 0.18), 0 0 0 1px rgba(15, 23, 42, 0.08)',
                }}
              >
                <img
                  ref={imgRef}
                  src={imgUrl}
                  alt="手写单预览"
                  draggable={false}
                  style={{
                    display: 'block',
                    width: zoom ? '100%' : 'auto',
                    maxWidth: zoom ? 'none' : '100%',
                    maxHeight: zoom ? 'none' : 490,
                    borderRadius: 6,
                    pointerEvents: 'none',
                  }}
                />

                {/* Translucent masks outside crop rect */}
                <div style={{ position: 'absolute', left: 0, right: 0, top: 0, height: `${crop.y}%`, background: 'rgba(15,23,42,0.55)', pointerEvents: 'none' }} />
                <div style={{ position: 'absolute', left: 0, right: 0, top: `${crop.y + crop.h}%`, bottom: 0, background: 'rgba(15,23,42,0.55)', pointerEvents: 'none' }} />
                <div style={{ position: 'absolute', left: 0, width: `${crop.x}%`, top: `${crop.y}%`, height: `${crop.h}%`, background: 'rgba(15,23,42,0.55)', pointerEvents: 'none' }} />
                <div style={{ position: 'absolute', left: `${crop.x + crop.w}%`, right: 0, top: `${crop.y}%`, height: `${crop.h}%`, background: 'rgba(15,23,42,0.55)', pointerEvents: 'none' }} />

                {/* Interactive rectangular crop frame */}
                <div
                  className={busy ? 'oa-scan-stage-active' : undefined}
                  onPointerDown={(e) => !busy && startDrag('move', e)}
                  style={{
                    position: 'absolute',
                    left: `${crop.x}%`,
                    top: `${crop.y}%`,
                    width: `${crop.w}%`,
                    height: `${crop.h}%`,
                    border: '1.5px solid rgba(255,255,255,0.95)',
                    boxShadow: '0 0 0 1px rgba(15,23,42,0.35)',
                    cursor: busy ? 'progress' : 'move',
                    touchAction: 'none',
                  }}
                >
                  {busy && <div className="oa-scan-beam" />}
                  {/* Rule of thirds grid lines */}
                  <div style={{ position: 'absolute', left: '33.33%', top: 0, bottom: 0, width: 1, background: 'rgba(255,255,255,0.28)', pointerEvents: 'none' }} />
                  <div style={{ position: 'absolute', left: '66.66%', top: 0, bottom: 0, width: 1, background: 'rgba(255,255,255,0.28)', pointerEvents: 'none' }} />
                  <div style={{ position: 'absolute', top: '33.33%', left: 0, right: 0, height: 1, background: 'rgba(255,255,255,0.28)', pointerEvents: 'none' }} />
                  <div style={{ position: 'absolute', top: '66.66%', left: 0, right: 0, height: 1, background: 'rgba(255,255,255,0.28)', pointerEvents: 'none' }} />

                  {/* 4 Edge drag handles */}
                  <div onPointerDown={(e) => startDrag('n', e)} style={{ position: 'absolute', left: 16, right: 16, top: -6, height: 12, cursor: 'ns-resize', touchAction: 'none' }} />
                  <div onPointerDown={(e) => startDrag('s', e)} style={{ position: 'absolute', left: 16, right: 16, bottom: -6, height: 12, cursor: 'ns-resize', touchAction: 'none' }} />
                  <div onPointerDown={(e) => startDrag('w', e)} style={{ position: 'absolute', top: 16, bottom: 16, left: -6, width: 12, cursor: 'ew-resize', touchAction: 'none' }} />
                  <div onPointerDown={(e) => startDrag('e', e)} style={{ position: 'absolute', top: 16, bottom: 16, right: -6, width: 12, cursor: 'ew-resize', touchAction: 'none' }} />

                  {/* 4 Corner L-brackets */}
                  <div onPointerDown={(e) => startDrag('nw', e)} style={cornerStyle('nw')} />
                  <div onPointerDown={(e) => startDrag('ne', e)} style={cornerStyle('ne')} />
                  <div onPointerDown={(e) => startDrag('sw', e)} style={cornerStyle('sw')} />
                  <div onPointerDown={(e) => startDrag('se', e)} style={cornerStyle('se')} />
                </div>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="oa-dropzone"
              style={{ minHeight: 320 }}
              onClick={() => fileRef.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (e.dataTransfer.files[0]) chooseFile(e.dataTransfer.files[0]);
              }}
            >
              <span className="oa-drop-ico">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
              </span>
              <strong style={{ fontSize: 16, color: 'var(--ink)' }}>选择或拖入手写订单图片</strong>
              <span style={{ color: 'var(--s)', fontSize: 13 }}>支持 JPG / PNG（≤ 12 MB），上传后可自由框选裁剪</span>
            </button>
          )}

          {imgUrl && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn sm" onClick={() => fileRef.current?.click()}>更换图片</button>
                <button type="button" className="btn sm" onClick={() => setZoom((z) => !z)}>{zoom ? '还原缩放' : '放大原图'}</button>
                {isCropped && (
                  <button type="button" className="btn sm" onClick={() => setCrop(FULL_CROP)}>重置选框</button>
                )}
              </div>
              <span style={{ fontSize: 12.5, color: 'var(--s)' }}>
                {isCropped ? `已框选 ${Math.round(crop.w)}% × ${Math.round(crop.h)}% 区域` : '拖动四角或边框自由裁剪，按住框内可移动'}
              </span>
            </div>
          )}
        </div>

        <div style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
          <label style={{ display: 'grid', gap: 6, fontSize: 13.5, fontWeight: 500 }}>
            <span>识别模型</span>
            <select className="in" value={model} onChange={(e) => setModel(e.target.value)}>
              <option value="glm-5.3-flashx">GLM-5.3-FlashX</option>
              <option value="minimax-m4-highspeed">MiniMax-M4-Highspeed</option>
            </select>
          </label>
          {busy ? (
            <div className="oa-scan-card" role="status" aria-live="polite">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span className="oa-pulse-dot" />
                <strong style={{ fontSize: 14, color: 'var(--ink)', marginRight: 'auto' }}>正在智能识别手写单…</strong>
                <span style={{ fontSize: 12.5, fontFamily: 'monospace', fontWeight: 600, color: 'var(--gh)' }}>
                  {elapsed.toFixed(1)}s
                </span>
              </div>
              <div className="oa-pulse-track">
                <div className="oa-pulse-bar" />
              </div>
              <div className="oa-scan-steps">
                <div className={`oa-scan-step ${elapsed >= 1.2 ? 'done' : 'active'}`}>
                  <span>{elapsed >= 1.2 ? '✓' : '•'}</span>
                  <span>裁剪选区并上传至视觉模型</span>
                </div>
                <div className={`oa-scan-step ${elapsed < 1.2 ? '' : elapsed >= 6 ? 'done' : 'active'}`}>
                  <span>{elapsed >= 6 ? '✓' : '•'}</span>
                  <span>按日期与栏目逐行提取品名、数量与备注</span>
                </div>
                <div className={`oa-scan-step ${elapsed >= 6 ? 'active' : ''}`}>
                  <span>•</span>
                  <span>整理识别明细并准备进入核对台</span>
                </div>
              </div>
            </div>
          ) : (
            status && (
              <div style={{ padding: '10px 12px', borderRadius: 10, background: 'var(--a-bg)', border: '1px solid rgba(194,94,0,0.2)', color: 'var(--am)', fontSize: 13 }}>
                {status}
              </div>
            )
          )}
          <button type="button" className="btn pri" disabled={!imgUrl || busy} onClick={recognize}>
            {busy ? '正在识别…' : '开始识别'}
          </button>
          <div style={{ fontSize: 12.5, color: 'var(--s)', lineHeight: 1.6 }}>
            长单建议直接拖框按日期分块识别，速度更快、准确率更高。
          </div>
        </div>
      </section>

      {session && (
        <ReviewDeskModal
          source={session.orders[session.activeIdx]}
          paper={{
            image: session.blob,
            crossed: session.crossed,
            groups: session.groups,
            current: session.groups[session.activeIdx],
            dayStates: session.dayStates,
            prematched: session.prematched[session.activeIdx] || null,
            onReviewDone: (data) => {
              const idx = session.activeIdx;
              const runId = bgRunRef.current;
              setSession((prev) => {
                if (!prev) return prev;
                const nextStates = [...prev.dayStates];
                if (nextStates[idx] !== 'saved') nextStates[idx] = 'ready';
                const updated = {
                  ...prev,
                  dayStates: nextStates,
                  prematched: { ...prev.prematched, [idx]: data },
                };
                if (idx === 0 && prev.groups.length > 1 && prev.dayStates[1] === 'queued') {
                  startBackgroundPreload(updated, runId);
                }
                return updated;
              });
            },
            switchTo: (nextGroup) => {
              const nextIdx = session.groups.indexOf(nextGroup);
              if (nextIdx >= 0) setSession((prev) => (prev ? { ...prev, activeIdx: nextIdx } : prev));
            },
          }}
          onClose={() => {
            bgRunRef.current++;
            setSession(null);
          }}
          onSaved={async (saved) => {
            applySavedOrder(saved);
            await reload();
            const curIdx = session.activeIdx;
            const nextPending = session.dayStates.findIndex((st, i) => i !== curIdx && st !== 'saved');
            if (nextPending >= 0) {
              setSession((prev) => {
                if (!prev) return prev;
                const nextStates = [...prev.dayStates];
                nextStates[curIdx] = 'saved';
                return { ...prev, dayStates: nextStates, activeIdx: nextPending };
              });
              showToast(`已保存 ${session.groups[curIdx].date || '本日'}，已自动切换至下一日`, 'ok');
            } else {
              bgRunRef.current++;
              setSession(null);
              navigate(`/orders?id=${encodeURIComponent(saved.id)}`);
            }
          }}
        />
      )}
    </div>
  );
}
