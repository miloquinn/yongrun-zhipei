import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ordersApi } from '../api/client';
import { ReviewDeskModal } from '../components/ReviewDeskModal';
import { useApp } from '../context/AppContext';
import type { Order } from '../types';

type Mode = 'record' | 'upload';
type PipelineStage = 'idle' | 'transcribing' | 'parsing';

interface SpeechRecLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export default function VoiceOrderPage() {
  const { applySavedOrder, reload, showToast } = useApp();
  const navigate = useNavigate();

  const [mode, setMode] = useState<Mode>('record');
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const [liveHint, setLiveHint] = useState('');
  const [audioName, setAudioName] = useState('');
  const [audioUrl, setAudioUrl] = useState('');
  const [dragging, setDragging] = useState(false);

  const [stage, setStage] = useState<PipelineStage>('idle');
  const [transcript, setTranscript] = useState('');
  const [model, setModel] = useState('glm-5.3-flashx');
  const [deskOrder, setDeskOrder] = useState<Order | null>(null);

  const fileRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number>(0);
  const speechRef = useRef<SpeechRecLike | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const modelRef = useRef(model);
  modelRef.current = model;

  useEffect(() => {
    if (!recording) return;
    const t0 = Date.now();
    const id = window.setInterval(() => setRecSec(Math.floor((Date.now() - t0) / 1000)), 250);
    return () => window.clearInterval(id);
  }, [recording]);

  useEffect(() => {
    return () => {
      stopMediaResources();
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopMediaResources = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = 0;
    try {
      speechRef.current?.stop();
    } catch {
      // ignore
    }
    speechRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      void audioCtxRef.current.close();
    }
    audioCtxRef.current = null;
  };

  const drawWave = (analyser: AnalyserNode) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const data = new Uint8Array(analyser.frequencyBinCount);

    const render = () => {
      analyser.getByteFrequencyData(data);
      const { width, height } = canvas;
      ctx.clearRect(0, 0, width, height);
      const bars = 40;
      const step = Math.max(1, Math.floor(data.length / bars));
      const barW = Math.max(4, Math.floor((width - (bars - 1) * 5) / bars));
      const startX = Math.floor((width - (bars * barW + (bars - 1) * 5)) / 2);

      for (let i = 0; i < bars; i++) {
        const val = data[i * step] / 255;
        const h = Math.max(6, Math.round(val * (height - 14)));
        const x = startX + i * (barW + 5);
        const y = Math.round((height - h) / 2);
        const grad = ctx.createLinearGradient(0, y, 0, y + h);
        grad.addColorStop(0, '#38bdf8');
        grad.addColorStop(1, '#2563eb');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.roundRect(x, y, barW, h, 999);
        ctx.fill();
      }
      rafRef.current = requestAnimationFrame(render);
    };
    render();
  };

  const parseTranscriptToDesk = async (text: string) => {
    const cleanText = text.trim();
    if (!cleanText) return;
    setStage('parsing');
    try {
      const res = await ordersApi.voiceParse(cleanText, modelRef.current);
      if (!res.lines?.length) {
        showToast('未从语音中提取到商品明细，请重试或微调文字', 'warn');
        return;
      }
      setDeskOrder({
        id: 'voice-' + crypto.randomUUID().slice(0, 12),
        version: 0,
        customer: res.customer || '',
        date: res.date || '',
        source: '语音',
        status: '待审核',
        lines: res.lines,
        original: [],
      });
    } catch (e) {
      showToast((e as Error).message || 'AI 解析订单失败', 'err');
    } finally {
      setStage('idle');
    }
  };

  const processAudioAutomatically = async (blob: Blob, filename: string) => {
    setStage('transcribing');
    setTranscript('');
    try {
      const res = await ordersApi.voiceTranscribe(blob, filename);
      if (!res.text) {
        showToast('未检测到有效语音，请靠近麦克风重试', 'warn');
        setStage('idle');
        return;
      }
      setTranscript(res.text);
      await parseTranscriptToDesk(res.text);
    } catch (e) {
      showToast((e as Error).message || '语音识别失败', 'err');
      setStage('idle');
    }
  };

  const startRecording = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      showToast('当前浏览器不支持麦克风录音，请改用「上传音频」', 'warn');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      setRecSec(0);
      setLiveHint('');

      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
      const rec = new MediaRecorder(stream, { mimeType: mime });
      mediaRecRef.current = rec;
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: mime });
        const name = `录音-${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}.webm`;
        if (audioUrl) URL.revokeObjectURL(audioUrl);
        setAudioName(name);
        setAudioUrl(URL.createObjectURL(blob));
        stopMediaResources();
        void processAudioAutomatically(blob, name);
      };
      rec.start(200);
      setRecording(true);

      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const actx = new AudioCtx();
        audioCtxRef.current = actx;
        const src = actx.createMediaStreamSource(stream);
        const analyser = actx.createAnalyser();
        analyser.fftSize = 128;
        src.connect(analyser);
        requestAnimationFrame(() => drawWave(analyser));
      }

      const SR = (window as unknown as { SpeechRecognition?: new () => SpeechRecLike; webkitSpeechRecognition?: new () => SpeechRecLike }).SpeechRecognition
        || (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecLike }).webkitSpeechRecognition;
      if (SR) {
        try {
          const sr = new SR();
          sr.lang = 'zh-CN';
          sr.continuous = true;
          sr.interimResults = true;
          sr.onresult = (ev) => {
            let txt = '';
            for (let i = 0; i < ev.results.length; i++) {
              txt += ev.results[i][0]?.transcript || '';
            }
            setLiveHint(txt.trim());
          };
          sr.onerror = () => { /* ignore */ };
          sr.start();
          speechRef.current = sr;
        } catch {
          // ignore
        }
      }
    } catch {
      showToast('无法访问麦克风，请检查浏览器麦克风权限', 'err');
    }
  };

  const stopRecording = () => {
    setRecording(false);
    try {
      mediaRecRef.current?.stop();
    } catch {
      stopMediaResources();
    }
  };

  const handleUploadedFile = (f: File) => {
    if (f.size > 25 * 1024 * 1024) {
      showToast('音频文件不能超过 25 MB', 'warn');
      return;
    }
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioName(f.name);
    setAudioUrl(URL.createObjectURL(f));
    void processAudioAutomatically(f, f.name);
  };

  const fmtTime = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  const busy = stage !== 'idle';

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="ph">
        <h1>语音下单</h1>
        <span className="s">说完即止，自动转文字并由 AI 提取订单直达核对台</span>
      </div>

      <section className="pn" style={{ maxWidth: 740, width: '100%', margin: '0 auto' }}>
        <div className="pn-hd" style={{ justifyContent: 'space-between' }}>
          <div className="oa-seg" role="tablist" aria-label="音频录入方式">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'record'}
              disabled={recording || busy}
              className={`oa-seg-btn ${mode === 'record' ? 'active' : ''}`}
              onClick={() => setMode('record')}
            >
              实时录音
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'upload'}
              disabled={recording || busy}
              className={`oa-seg-btn ${mode === 'upload' ? 'active' : ''}`}
              onClick={() => setMode('upload')}
            >
              上传音频
            </button>
          </div>

          <select
            className="in"
            style={{ height: 32, fontSize: 12.5, paddingTop: 2, paddingBottom: 2 }}
            disabled={busy}
            value={model}
            onChange={(e) => setModel(e.target.value)}
          >
            <option value="glm-5.3-flashx">GLM-5.3-FlashX</option>
            <option value="minimax-m4-highspeed">MiniMax-M4-Highspeed</option>
          </select>
        </div>

        <input
          ref={fileRef}
          type="file"
          accept="audio/*,.mp3,.wav,.m4a,.ogg,.webm,.aac,.flac"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleUploadedFile(f);
            e.target.value = '';
          }}
        />

        <div style={{ padding: 28, display: 'grid', gap: 18 }}>
          {busy ? (
            <div className="oa-scan-card" style={{ padding: 22 }} role="status" aria-live="polite">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span className="oa-pulse-dot" />
                <strong style={{ fontSize: 15, color: 'var(--ink)' }}>
                  {stage === 'transcribing' ? '正在自动转写语音为文字…' : '正在由 AI 智能提取商品并匹配档案…'}
                </strong>
              </div>
              <div className="oa-pulse-track">
                <div className="oa-pulse-bar" />
              </div>
              <div className="oa-scan-steps">
                <div className={`oa-scan-step ${stage === 'parsing' ? 'done' : 'active'}`}>
                  <span>{stage === 'parsing' ? '✓' : '•'}</span>
                  <span>
                    {stage === 'parsing' && transcript
                      ? `语音转写完成：「${transcript}」`
                      : '智能语音识别引擎解析中…'}
                  </span>
                </div>
                <div className={`oa-scan-step ${stage === 'parsing' ? 'active' : ''}`}>
                  <span>•</span>
                  <span>AI 提取客户、送达时间、商品数量与加工备注，并打开整单核对</span>
                </div>
              </div>
            </div>
          ) : mode === 'record' ? (
            <div
              style={{
                padding: '40px 24px',
                borderRadius: 16,
                border: `1.5px solid ${recording ? 'rgba(37, 99, 235, 0.35)' : 'var(--l)'}`,
                background: recording
                  ? 'linear-gradient(160deg, #f4f9ff 0%, #ebf3ff 100%)'
                  : 'linear-gradient(180deg, #fafcff 0%, #f5f8fd 100%)',
                display: 'grid',
                justifyItems: 'center',
                gap: 16,
                textAlign: 'center',
                transition: 'all 220ms ease',
              }}
            >
              <button
                type="button"
                onClick={recording ? stopRecording : startRecording}
                style={{
                  width: 84,
                  height: 84,
                  borderRadius: 999,
                  border: 0,
                  background: recording
                    ? 'linear-gradient(135deg, #ef4444, #dc2626)'
                    : 'linear-gradient(135deg, #2563eb, #1d4ed8)',
                  color: '#fff',
                  display: 'grid',
                  placeItems: 'center',
                  cursor: 'pointer',
                  boxShadow: recording
                    ? '0 0 0 10px rgba(239, 68, 68, 0.16), 0 12px 28px rgba(220, 38, 38, 0.35)'
                    : '0 10px 26px rgba(37, 99, 235, 0.35)',
                  transition: 'transform 160ms ease, box-shadow 200ms ease',
                }}
              >
                {recording ? (
                  <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor">
                    <rect x="6" y="6" width="12" height="12" rx="2.5" />
                  </svg>
                ) : (
                  <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="9" y="2" width="6" height="12" rx="3" />
                    <path d="M5 10a7 7 0 0 0 14 0" />
                    <line x1="12" y1="19" x2="12" y2="22" />
                  </svg>
                )}
              </button>

              <div style={{ display: 'grid', gap: 6 }}>
                <strong style={{ fontSize: 17, color: 'var(--ink)' }}>
                  {recording ? `正在录音 · ${fmtTime(recSec)}` : '点击麦克风开始语音报单'}
                </strong>
                <span style={{ fontSize: 13, color: 'var(--s)' }}>
                  {recording
                    ? '说完后点击红色按钮，系统会自动转文字并直接生成核对订单'
                    : '例：“明天六点半实验学校一要 40 斤五花肉切块，10 袋土豆”'}
                </span>
              </div>

              {recording && (
                <canvas
                  ref={canvasRef}
                  width={420}
                  height={64}
                  style={{ width: '100%', maxWidth: 420, height: 64, display: 'block' }}
                />
              )}

              {recording && liveHint && (
                <div style={{ width: '100%', maxWidth: 520, padding: '8px 14px', borderRadius: 10, background: 'rgba(255,255,255,0.9)', border: '1px solid var(--l)', fontSize: 13, color: 'var(--t)', textAlign: 'left' }}>
                  实时字幕：{liveHint}
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              className={`oa-dropzone ${dragging ? 'dragging' : ''}`}
              style={{ minHeight: 260 }}
              onClick={() => fileRef.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                if (e.dataTransfer.files[0]) handleUploadedFile(e.dataTransfer.files[0]);
              }}
            >
              <span className="oa-drop-ico">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 18V5l12-2v13" />
                  <circle cx="6" cy="18" r="3" />
                  <circle cx="18" cy="16" r="3" />
                </svg>
              </span>
              <strong style={{ fontSize: 16, color: 'var(--ink)' }}>选择或拖入音频文件，松手即自动识别建单</strong>
              <span style={{ fontSize: 13, color: 'var(--s)' }}>支持 MP3 / M4A / WAV / WebM / OGG（≤ 25 MB）</span>
            </button>
          )}

          {!recording && !busy && transcript && (
            <div style={{ padding: 16, borderRadius: 12, background: '#f8fafc', border: '1px solid var(--l)', display: 'grid', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--s)' }}>
                  上次转写文本{audioName ? ` · ${audioName}` : ''}
                </span>
                <button type="button" className="btn sm pri" onClick={() => void parseTranscriptToDesk(transcript)}>
                  重新解析进入核对
                </button>
              </div>
              {audioUrl && <audio controls src={audioUrl} style={{ width: '100%', height: 34 }} />}
              <textarea
                className="in"
                style={{ height: 74, padding: 10, resize: 'vertical', fontSize: 13 }}
                value={transcript}
                onChange={(e) => setTranscript(e.target.value)}
              />
            </div>
          )}
        </div>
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
