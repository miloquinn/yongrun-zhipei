import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useOutletContext } from 'react-router-dom';
import { chatApi } from '../api/client';
import { useApp } from '../context/AppContext';

export type ThinkingMode = 'fast' | 'standard' | 'deep';

interface Turn {
  seq: number;
  question: string;
  answer: string;
  refs: Array<{ id: string; label: string }>;
  ai: boolean;
  time?: number;
}

interface HistoryItem {
  id: string;
  seq: number;
  latest: number;
  time: number;
  title: string;
  snippet: string;
}

const THINKING_OPTIONS: Array<{ id: ThinkingMode; label: string; desc: string }> = [
  { id: 'fast', label: '快速', desc: '极速直出核心结论' },
  { id: 'standard', label: '标准', desc: '条理清晰、平衡速度与总结' },
  { id: 'deep', label: '深度思考', desc: '深入拆解规律、异常与备货建议' },
];

const QUICK_PROMPTS = [
  { title: '热销商品排行', q: '最近哪些商品卖得最好？帮我总结一下' },
  { title: '按学校查订单', q: '实验小学6的订单有哪些？' },
  { title: '待审核汇总', q: '目前待审核的订单有哪些，重点留意什么？' },
  { title: '客户采购偏好', q: '实验学校一平时最常买哪些商品？' },
];

export function renderRichAnswer(text: string) {
  const lines = String(text || '').split('\n');
  const inline = (s: string) => {
    const parts = s.split(/(\*\*[^*]+\*\*)/g);
    return parts.map((part, idx) =>
      part.startsWith('**') && part.endsWith('**') && part.length > 4 ? (
        <strong key={idx}>{part.slice(2, -2)}</strong>
      ) : (
        <span key={idx}>{part}</span>
      ),
    );
  };
  return (
    <div className="ai-rich">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={i} className="ai-rich-gap" />;
        if (/^[-•*]\s+/.test(trimmed)) {
          return (
            <div key={i} className="ai-rich-li">
              <span className="ai-rich-dot" />
              <div>{inline(trimmed.replace(/^[-•*]\s+/, ''))}</div>
            </div>
          );
        }
        return <p key={i}>{inline(trimmed)}</p>;
      })}
    </div>
  );
}

export default function AiChatPage() {
  const { showToast } = useApp();
  const navigate = useNavigate();

  const [tid, setTid] = useState<string>(() => crypto.randomUUID());
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState('');
  const [thinking, setThinking] = useState<ThinkingMode>('standard');
  const [busy, setBusy] = useState(false);

  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [histQuery, setHistQuery] = useState('');
  const [loadingHist, setLoadingHist] = useState(false);

  const outlet = useOutletContext<{ aiSideCollapsed?: boolean } | null>();
  const sideCollapsed = Boolean(outlet?.aiSideCollapsed);
  const [sideWidth, setSideWidth] = useState(() => {
    const saved = Number(localStorage.getItem('oa_ai_side_width'));
    return Number.isFinite(saved) && saved >= 200 && saved <= 420 ? saved : 272;
  });
  const [resizingSide, setResizingSide] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const startResizeSide = (e: React.PointerEvent) => {
    if (sideCollapsed) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = sideWidth;
    setResizingSide(true);
    let latest = startW;

    const onMove = (ev: PointerEvent) => {
      latest = Math.max(200, Math.min(420, Math.round(startW + (ev.clientX - startX))));
      setSideWidth(latest);
    };
    const onUp = () => {
      setResizingSide(false);
      localStorage.setItem('oa_ai_side_width', String(latest));
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const fetchHistory = useCallback(
    async (q = '') => {
      setLoadingHist(true);
      try {
        const res = await chatApi.search(q);
        setHistory(res.items || []);
      } catch (e) {
        showToast((e as Error).message, 'err');
      } finally {
        setLoadingHist(false);
      }
    },
    [showToast],
  );

  useEffect(() => {
    void fetchHistory('');
  }, [fetchHistory]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [turns, busy]);

  const startNewChat = () => {
    setTid(crypto.randomUUID());
    setTurns([]);
    setQuestion('');
    inputRef.current?.focus();
  };

  const openThread = async (item: HistoryItem) => {
    try {
      const res = (await chatApi.read(item.id)) as { id: string; turns: Turn[] };
      setTid(res.id);
      setTurns(res.turns || []);
    } catch (e) {
      showToast((e as Error).message, 'err');
    }
  };

  const deleteThread = async (item: HistoryItem, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await chatApi.remove(item.id, item.latest);
      setHistory((prev) => prev.filter((x) => x.id !== item.id));
      if (item.id === tid) startNewChat();
      showToast('已删除该条对话记录', 'ok');
    } catch (err) {
      showToast((err as Error).message, 'err');
    }
  };

  const sendQuestion = async (rawText?: string) => {
    const q = (rawText ?? question).trim();
    if (!q || busy) return;
    setBusy(true);
    setQuestion('');
    try {
      const after = turns.at(-1)?.seq || 0;
      const res = (await chatApi.ask({ id: tid, question: q, after, thinking })) as { turns: Turn[] };
      setTurns(res.turns || []);
      void fetchHistory(histQuery);
    } catch (e) {
      setQuestion(q);
      showToast((e as Error).message, 'err');
    } finally {
      setBusy(false);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  };

  return (
    <div
      className={`ai-workspace ${sideCollapsed ? 'collapsed' : ''} ${resizingSide ? 'resizing' : ''}`}
      style={{ '--ai-side-w': `${sideWidth}px` } as React.CSSProperties}
    >
      {/* 左侧历史对话侧边栏 */}
      <aside className="ai-sidebar" aria-label="历史对话" aria-hidden={sideCollapsed}>
        <div className="ai-sidebar-inner" style={{ width: sideWidth }}>
          <div className="ai-side-top">
            <button type="button" className="btn pri ai-new-btn" onClick={startNewChat}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M12 5v14M5 12h14" strokeLinecap="round" />
              </svg>
              开启新对话
            </button>
            <input
              className="in ai-hist-search"
              type="search"
              placeholder="搜索历史对话…"
              value={histQuery}
              onChange={(e) => {
                const v = e.target.value;
                setHistQuery(v);
                void fetchHistory(v);
              }}
            />
          </div>

          <div className="ai-hist-list">
            {loadingHist && history.length === 0 ? (
              <div className="ai-hist-empty">正在读取对话记录…</div>
            ) : history.length === 0 ? (
              <div className="ai-hist-empty">暂无历史对话，在右侧提问后自动保存</div>
            ) : (
              history.map((h) => (
                <div
                  key={h.id}
                  role="button"
                  tabIndex={0}
                  title={h.title || '新对话'}
                  className={`ai-hist-item ${h.id === tid ? 'active' : ''}`}
                  onClick={() => void openThread(h)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void openThread(h);
                  }}
                >
                  <div className="ai-hist-head">
                    <span className="ai-hist-title">{h.title || '新对话'}</span>
                    <button
                      type="button"
                      className="ai-hist-del"
                      title="删除对话"
                      aria-label="删除对话"
                      onClick={(e) => void deleteThread(h, e)}
                    >
                      ✕
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {!sideCollapsed && (
          <div
            className={`ai-side-resizer ${resizingSide ? 'active' : ''}`}
            title="左右拖动调整宽度（双击恢复默认）"
            onPointerDown={startResizeSide}
            onDoubleClick={() => {
              setSideWidth(272);
              localStorage.setItem('oa_ai_side_width', '272');
            }}
          />
        )}
      </aside>

      {/* 右侧完整对话主区 */}
      <section className="ai-stage">
        <div ref={scrollRef} className="ai-feed">
          {turns.length === 0 && !busy ? (
            <div className="ai-welcome">
              <div className="ai-welcome-ico">
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m12 3 2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2L12 3Z" />
                </svg>
              </div>
              <h2>订单助手 · AI 业务问答</h2>
              <p className="s">
                支持中文/数字模糊查校（如「实验小学6」）、热销排行、客户喜好、库存与排班查询，严格基于真实业务数据回答。
              </p>
              <div className="ai-quick-grid">
                {QUICK_PROMPTS.map((item) => (
                  <button
                    key={item.title}
                    type="button"
                    className="ai-quick-card"
                    onClick={() => void sendQuestion(item.q)}
                  >
                    <strong>{item.title}</strong>
                    <span>{item.q}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="ai-thread">
              {turns.map((t) => (
                <div key={t.seq} className="ai-turn">
                  <div className="ai-msg user">
                    <div className="ai-bubble user">{t.question}</div>
                  </div>
                  <div className="ai-msg bot">
                    <div className="ai-bubble bot">
                      {renderRichAnswer(t.answer)}
                      {t.refs?.length > 0 && (
                        <div className="ai-refs">
                          {t.refs.map((r) => (
                            <button
                              key={r.id}
                              type="button"
                              className="ai-ref-chip"
                              onClick={() => navigate(`/orders?id=${encodeURIComponent(r.id)}`)}
                            >
                              <span>{r.label}</span>
                              <span>→</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
              {busy && (
                <div className="ai-msg bot">
                  <div className="ai-bubble bot ai-thinking-box">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--gh)', fontWeight: 600 }}>
                      <span className="oa-pulse-dot" />
                      <span>
                        {thinking === 'deep'
                          ? '正在深度思考并交叉分析业务数据…'
                          : thinking === 'fast'
                            ? '正在快速检索…'
                            : '正在查询订单并整理回答…'}
                      </span>
                    </div>
                    <div className="oa-pulse-track">
                      <div className="oa-pulse-bar" />
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 底部一体化输入区 + 思考程度调节 */}
        <div className="ai-composer-wrap">
          <div className="ai-composer">
            <textarea
              ref={inputRef}
              rows={2}
              value={question}
              placeholder="输入你想查的客户、商品、订单或统计问题…（Enter 发送，Shift+Enter 换行）"
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void sendQuestion();
                }
              }}
            />
            <div className="ai-composer-foot">
              <div className="ai-think-bar" role="radiogroup" aria-label="思考程度">
                <span className="ai-think-label">思考程度</span>
                <div className="oa-seg">
                  {THINKING_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={thinking === opt.id}
                      title={opt.desc}
                      className={`oa-seg-btn ${thinking === opt.id ? 'active' : ''}`}
                      onClick={() => setThinking(opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <span className="ai-think-hint s">
                  {THINKING_OPTIONS.find((x) => x.id === thinking)?.desc}
                </span>
              </div>
              <button
                type="button"
                className="btn pri"
                disabled={busy || !question.trim()}
                onClick={() => void sendQuestion()}
              >
                {busy ? '思考中…' : '发送'}
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
