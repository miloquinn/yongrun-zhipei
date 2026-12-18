import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { chatApi } from '../api/client';
import { useApp } from '../context/AppContext';
import { renderRichAnswer } from '../pages/AiChatPage';

interface Turn {
  seq: number;
  question: string;
  answer: string;
  refs: Array<{ id: string; label: string }>;
  ai: boolean;
}

export function ChatWidget({ onOpenOrder }: { onOpenOrder: (id: string) => void }) {
  const { showToast } = useApp();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [tid, setTid] = useState<string>(() => crypto.randomUUID());
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyItems, setHistoryItems] = useState<Array<{ id: string; title: string; snippet: string }>>([]);

  const loadHistory = async () => {
    try {
      const res = await chatApi.search('');
      setHistoryItems(res.items);
      setHistoryOpen(true);
    } catch (e) {
      showToast((e as Error).message, 'err');
    }
  };

  const ask = async () => {
    const q = question.trim();
    if (!q || busy) return;
    setBusy(true);
    try {
      const after = turns.at(-1)?.seq || 0;
      const res = (await chatApi.ask({ id: tid, question: q, after })) as { turns: Turn[] };
      setTurns(res.turns);
      setQuestion('');
    } catch (e) {
      showToast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className="oa-ai-fab"
        onClick={() => setOpen((v) => !v)}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
          <path d="m12 3 2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2L12 3Z" />
        </svg>
        AI 助手
      </button>

      {open && (
        <div role="dialog" aria-label="AI 助手" className="oa-ai-panel">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderBottom: '1px solid var(--l)', background: '#fafcff' }}>
            <strong style={{ marginRight: 'auto' }}>AI 业务问答</strong>
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setOpen(false);
                navigate('/ai');
              }}
            >
              全屏
            </button>
            <button type="button" className="btn sm" onClick={loadHistory}>历史</button>
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setTid(crypto.randomUUID());
                setTurns([]);
                setHistoryOpen(false);
              }}
            >
              新对话
            </button>
            <button type="button" className="btn sm" onClick={() => setOpen(false)}>✕</button>
          </div>

          <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'grid', gap: 12, alignContent: 'start' }}>
            {historyOpen ? (
              <div style={{ display: 'grid', gap: 8 }}>
                <button type="button" className="btn sm" onClick={() => setHistoryOpen(false)}>← 返回当前对话</button>
                {historyItems.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    style={{ textAlign: 'left', padding: 10, borderRadius: 10, border: '1px solid var(--l)', background: '#fff', cursor: 'pointer' }}
                    onClick={async () => {
                      const d = (await chatApi.read(h.id)) as { id: string; turns: Turn[] };
                      setTid(d.id);
                      setTurns(d.turns);
                      setHistoryOpen(false);
                    }}
                  >
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{h.title}</div>
                    <div style={{ fontSize: 12, color: 'var(--s)' }}>{h.snippet}</div>
                  </button>
                ))}
              </div>
            ) : turns.length ? (
              turns.map((t) => (
                <div key={t.seq} style={{ display: 'grid', gap: 6 }}>
                  <div style={{ justifySelf: 'end', maxWidth: '85%', padding: '8px 12px', borderRadius: 12, background: 'var(--g)', color: '#fff', fontSize: 13 }}>
                    {t.question}
                  </div>
                  <div style={{ maxWidth: '92%', padding: '10px 12px', borderRadius: 12, background: '#f5f8fc', color: 'var(--ink)', fontSize: 13 }}>
                    {renderRichAnswer(t.answer)}
                    {t.refs?.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                        {t.refs.map((r) => (
                          <button key={r.id} type="button" className="btn sm" onClick={() => onOpenOrder(r.id)}>
                            {r.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))
            ) : (
              <div style={{ color: 'var(--s)', fontSize: 13, paddingTop: 20 }}>可直接询问：明天有几单、某学校订了什么、调货进度等。</div>
            )}
            {busy && (
              <div className="oa-scan-card" style={{ padding: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--gh)', fontWeight: 600 }}>
                  <span className="oa-pulse-dot" />
                  <span>AI 正在查询订单并整理回答…</span>
                </div>
                <div className="oa-pulse-track">
                  <div className="oa-pulse-bar" />
                </div>
              </div>
            )}
          </div>

          <form
            style={{ padding: 10, borderTop: '1px solid var(--l)', display: 'flex', gap: 8 }}
            onSubmit={(e) => {
              e.preventDefault();
              ask();
            }}
          >
            <input
              className="in"
              style={{ flex: 1 }}
              value={question}
              placeholder="输入问题后按回车…"
              onChange={(e) => setQuestion(e.target.value)}
            />
            <button type="submit" className="btn pri" disabled={busy || !question.trim()}>
              {busy ? '…' : '发送'}
            </button>
          </form>
        </div>
      )}
    </>
  );
}
