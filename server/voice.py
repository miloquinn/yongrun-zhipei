"""Speech-to-text transcription (Volcengine Doubao 2.0 ASR with local fallback) and spoken order extraction."""

import base64
import os
import subprocess
import tempfile
import uuid
import wave
from datetime import datetime, timedelta
from threading import Lock

import httpx
from fastapi import HTTPException

from .extract import CHAT_URL, MODELS, parse_json_object

_model_lock = Lock()
_whisper_model = None

DOUBAO_FLASH_URL = "https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash"
FOOD_HINT = "以下是食品食材采购订单语音，常见词：实验学校一、实验小学二、五花肉、大排、小排、前腿、鸡腿、三黄鸡、鸡蛋、大白菜、土豆、西红柿、黄瓜、胡萝卜、青椒、小葱、生姜、鲜奶、纯牛奶、酸奶、大豆油、大米、斤、公斤、袋、箱、包、盒、切块、切片、切丝、去皮、不切。"


def _get_whisper():
    global _whisper_model
    with _model_lock:
        if _whisper_model is None:
            os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
            from faster_whisper import WhisperModel

            size = os.getenv("ORDER_WHISPER_MODEL", "small")
            _whisper_model = WhisperModel(size, device="cpu", compute_type="int8")
        return _whisper_model


def _transcribe_doubao(wav_bytes: bytes, api_key: str) -> dict:
    resource_id = os.getenv("VOLC_ASR_RESOURCE_ID", "volc.seedasr.auc")
    headers = {
        "x-api-key": api_key,
        "X-Api-Resource-Id": resource_id,
        "X-Api-Request-Id": str(uuid.uuid4()),
        "X-Api-Sequence": "-1",
        "Content-Type": "application/json",
    }
    body = {
        "user": {"uid": "order-assistant"},
        "audio": {"data": base64.b64encode(wav_bytes).decode()},
        "request": {
            "model_name": "bigmodel",
            "enable_itn": True,
            "enable_punc": True,
        },
    }
    try:
        r = httpx.post(DOUBAO_FLASH_URL, headers=headers, json=body, timeout=45, trust_env=False)
        r.raise_for_status()
        status_code = r.headers.get("X-Api-Status-Code", "")
        if status_code == "20000003":
            return {"text": "", "duration": 0.0, "engine": "doubao"}
        if status_code and status_code != "20000000":
            msg = r.headers.get("X-Api-Message") or f"状态码 {status_code}"
            raise HTTPException(502, f"智能语音识别异常：{msg}")
        payload = r.json()
        text = str((payload.get("result") or {}).get("text") or "").strip()
        dur_ms = (payload.get("audio_info") or {}).get("duration") or 0
        return {"text": text, "duration": round(float(dur_ms) / 1000.0, 1), "engine": "doubao"}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, f"智能语音识别失败：{exc}") from exc


def transcribe_audio(data: bytes, filename: str = "audio.webm") -> dict:
    if not data:
        raise HTTPException(400, "音频文件为空")
    if len(data) > 25 * 1024 * 1024:
        raise HTTPException(413, "音频文件不能超过 25 MB")

    ext = os.path.splitext(filename or "")[1].lower()
    if ext not in {".mp3", ".wav", ".m4a", ".ogg", ".webm", ".aac", ".flac", ".mp4", ".opus"}:
        ext = ".webm"

    with tempfile.TemporaryDirectory(prefix="oa_voice_") as td:
        src_path = os.path.join(td, "input" + ext)
        wav_path = os.path.join(td, "audio.wav")
        with open(src_path, "wb") as f:
            f.write(data)

        volc_key = os.getenv("VOLC_ASR_API_KEY", "").strip()
        ffmpeg = "/opt/homebrew/bin/ffmpeg" if os.path.exists("/opt/homebrew/bin/ffmpeg") else "ffmpeg"
        has_wav = False
        try:
            proc = subprocess.run(
                [ffmpeg, "-y", "-i", src_path, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav_path],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=45,
            )
            has_wav = proc.returncode == 0 and os.path.exists(wav_path)
        except FileNotFoundError:
            has_wav = False

        if volc_key:
            if has_wav:
                with open(wav_path, "rb") as wf:
                    return _transcribe_doubao(wf.read(), volc_key)
            return _transcribe_doubao(data, volc_key)

        if not has_wav:
            raise HTTPException(400, "音频解码失败，请确认文件格式为 MP3 / WAV / M4A / WebM")

        try:
            import numpy as np

            with wave.open(wav_path, "rb") as wf:
                raw_pcm = wf.readframes(wf.getnframes())
            audio = np.frombuffer(raw_pcm, dtype=np.int16).astype(np.float32) / 32768.0
            model = _get_whisper()
            segments, info = model.transcribe(
                audio,
                language="zh",
                vad_filter=True,
                beam_size=3,
                initial_prompt=FOOD_HINT,
            )
            text = "".join(seg.text for seg in segments).strip()
            duration = round(float(getattr(info, "duration", 0.0) or (len(audio) / 16000.0)), 1)
        except Exception as exc:
            raise HTTPException(502, f"语音识别失败：{exc}") from exc

    return {"text": text, "duration": duration, "engine": "whisper"}


def extract_voice_order(text: str, model: str = "glm-5.3-flashx") -> dict:
    """Extract customer, delivery date, and order lines from spoken Chinese text."""
    token = os.getenv("ORIGO_API_KEY")
    if model not in MODELS or not token or os.getenv("ORDER_ALLOW_EXTERNAL") != "1":
        return {"customer": "", "date": "", "lines": []}

    today = datetime.now().date()
    tomorrow = (today + timedelta(days=1)).isoformat()
    prompt = (
        f"你是食材配送语音订单提取助手。今天是 {today.isoformat()}，明天是 {tomorrow}。"
        "请从用户的口语订单转写文本中提取JSON对象："
        '{"customer":"客户或学校名称(未提则空字符串)","date":"YYYY-MM-DD HH:MM或YYYY-MM-DD(未提则空字符串)","lines":[{"raw":"原文片段","name":"品名","qty":数字,"unit":"单位","spec":"规格(无则空)","note":"加工要求(无则空)"}]}。'
        "保留所有提到的商品，口语数字如'三十斤'转为30，'半斤'转为0.5，'两袋'转为2。只输出合法JSON，不要Markdown。"
    )
    try:
        r = httpx.post(
            CHAT_URL,
            headers={"Authorization": "Bearer " + token},
            json={
                "model": model,
                "thinking": {"type": "disabled"},
                "messages": [
                    {"role": "system", "content": prompt},
                    {"role": "user", "content": text},
                ],
            },
            timeout=30,
            trust_env=False,
        )
        r.raise_for_status()
        raw_content = r.json()["choices"][0]["message"]["content"]
        obj = parse_json_object(raw_content)
        lines = []
        for x in obj.get("lines") or []:
            if not isinstance(x, dict) or not str(x.get("name") or "").strip():
                continue
            try:
                qty = max(0.0, float(x.get("qty") or 0))
            except (ValueError, TypeError):
                qty = 0.0
            lines.append(
                {
                    "raw": str(x.get("raw") or x.get("name") or "").strip(),
                    "name": str(x.get("name") or "").strip(),
                    "qty": qty,
                    "unit": str(x.get("unit") or "斤").strip(),
                    "spec": str(x.get("spec") or "").strip(),
                    "note": str(x.get("note") or "").strip(),
                }
            )
        return {
            "customer": str(obj.get("customer") or "").strip(),
            "date": str(obj.get("date") or "").strip(),
            "lines": lines,
        }
    except Exception:
        return {"customer": "", "date": "", "lines": []}
