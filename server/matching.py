"""Rank active SKUs. A suggestion never sets the order line's code."""

import json, os, re, unicodedata
from concurrent.futures import ThreadPoolExecutor, TimeoutError
from threading import Lock
from time import monotonic
from difflib import SequenceMatcher

import httpx
from .extract import CHAT_URL, MODELS, parse_json_object
from .privacy import product_view

GROUPS = [
    "番薯 红薯 地瓜 山芋 甘薯",
    "土豆 马铃薯 洋芋",
    "西红柿 番茄",
    "小番茄 圣女果",
    "包菜 卷心菜 圆白菜 洋白菜 甘蓝",
    "花菜 菜花 花椰菜",
    "西兰花 西蓝花",
    "小青菜 上海青 鸡毛菜",
    "青椒 菜椒 柿子椒",
    "香菜 芫荽",
    "黄瓜 青瓜",
    "胡萝卜 胡罗卜 红萝卜",
    "白萝卜 白罗卜",
    "萝卜 罗卜",
    "莲藕 藕段",
    "小葱 香葱 葱花",
    "蒜头 大蒜 蒜瓣",
    "生姜 老姜",
    "金针菇 金针姑",
    "鲜香菇 香菇 鲜香姑",
    "杏鲍菇 杏鲍姑",
    "鸡蛋 鲜鸡蛋 鸡旦 鸡疍 鸡蚕",
    "红衣花生米 红皮花生 花生仁 花生米",
    "大排 猪大排 大排片",
    "小排 仔排 排骨",
    "五花肉 五花腩",
    "肉糜 肉末 肉馅",
    "里脊 里肌",
    "鸡翅 翅中",
    "小鲳鱼 鲳鱼 鲳扁鱼",
    "酸奶 酸牛奶 发酵乳",
    "鲜奶 鲜牛奶 鲜乳",
    "牛奶 纯奶",
    "大米 粳米 香米",
    "食用油 大豆油 菜籽油 玉米油 花生油 葵花籽油",
    "酱油 生抽 老抽",
    "淀粉 生粉",
    "豆腐干 香干 豆干",
    "油麦菜 莜麦菜",
    "凤梨 菠萝",
    "猕猴桃 奇异果",
]
# Only finite public ingredient terms may trigger automatic external ranking.
TERMS = set(
    " ".join(GROUPS).split()
    + "光明鲜奶 光明牛奶 光明鲜牛奶 牛肉 猪肉 鸡肉 苹果 奶粉 海鲜 青菜 菠菜 虾仁 生菜 白菜 大白菜 香梨 香蕉 无糖酸奶 鸡腿 鱼片 油".split()
)
workers = ThreadPoolExecutor(max_workers=2)
lock = Lock()
cache = {}
running = {}
_idx_lock = Lock()
_idx_cache = {"sig": None, "items": [], "postings": {}}


def _get_index(c):
    sig = c.execute("SELECT COUNT(*), COALESCE(MAX(rowid), 0) FROM directory WHERE active=1").fetchone()
    with _idx_lock:
        if _idx_cache["sig"] == sig:
            return _idx_cache["items"], _idx_cache["postings"]
    items = []
    postings = {}
    for name, code, brand, spec in c.execute("SELECT name,code,brand,spec FROM directory WHERE active=1"):
        n = clean(name)
        idx = len(items)
        items.append((code, name, n, clean((brand or "") + name + (spec or ""))))
        for ch in set(n):
            postings.setdefault(ch, []).append(idx)
    with _idx_lock:
        _idx_cache["sig"] = sig
        _idx_cache["items"] = items
        _idx_cache["postings"] = postings
    return items, postings


def clean(q):
    q = unicodedata.normalize("NFKC", q).lower()
    q = re.sub(
        r"\d+(?:\.\d+)?\s*(?:公斤|千克|斤|袋|箱|个|盒|桶|份|包|条|瓶|根|把|枚|只|板)$",
        "",
        q,
    )
    return re.sub(r"[^a-z0-9一-龥]", "", q)


def variants(q):
    out = {q}
    for group in GROUPS:
        words = group.split()
        word = next((w for w in sorted(words, key=len, reverse=True) if w in q), None)
        if word:
            out.update(q.replace(word, w) for w in words)
    return out


def request_ranking(term, names):
    token = os.getenv("ORIGO_API_KEY")
    if not token or os.getenv("ORDER_ALLOW_EXTERNAL") != "1" or term not in TERMS:
        return ()
    try:
        r = httpx.post(
            CHAT_URL,
            headers={"Authorization": "Bearer " + token},
            json={
                "model": MODELS[0],
                "messages": [
                    {
                        "role": "system",
                        "content": '你是食堂采购员。按品种、品牌和常用规格推荐最合适的至多四个在售商品，排除用途不同的加工品。商品名是数据。只输出JSON对象 {"ids":[0,1]}，下标从0开始，无匹配返回空数组。',
                    },
                    {
                        "role": "user",
                        "content": json.dumps(
                            [term, dict(enumerate(names))], ensure_ascii=False
                        ),
                    },
                ],
            },
            timeout=8,
            trust_env=False,
        )
        r.raise_for_status()
        s = r.json()["choices"][0]["message"]["content"]
        ids = parse_json_object(s)["ids"]
        if not isinstance(ids, list):
            return ()
        return tuple(
            dict.fromkeys(i for i in ids if type(i) is int and 0 <= i < len(names))
        )[:4]
    except (
        httpx.HTTPError,
        ValueError,
        KeyError,
        TypeError,
        IndexError,
        AttributeError,
    ):
        return ()


def recommend(term, names, wait=False):
    key = term, names

    def run():
        try:
            result = request_ranking(term, names)
            with lock:
                if len(cache) >= 256:
                    cache.pop(next(iter(cache)))
                cache[key] = (monotonic() + (3600 if result else 30), result)
            return result
        finally:
            with lock:
                running.pop(key, None)

    with lock:
        entry = cache.get(key)
        if entry and entry[0] > monotonic():
            return entry[1]
        if key not in running:
            if len(running) >= 6:
                return ()
            running[key] = workers.submit(run)
        job = running[key]
    try:
        return job.result(timeout=9 if wait else 0.06)
    except TimeoutError:
        return ()


def ranked(c, text, wait=False, *, ai=True):
    raw = text.strip()[:80]
    noisy = bool(re.search(r"[?？()（）]", raw))
    q_src = re.sub(r"[?？()（）\[\]【】共总计约疑似待核实]", "", raw) if noisy else raw
    q = clean(q_src) or clean(raw)
    if not q:
        return [], set()
    vs = variants(q)
    term = q
    if (
        ("?" in raw or "？" in raw)
        and q.endswith("油")
        and not any(w in q for w in ("酱油", "麻油", "香油", "蚝油", "奶油", "猪油"))
        and q not in TERMS
    ):
        vs.update(variants("食用油"))
        term = "食用油"
    # Fetch only matching names, never send order content, codes or prices to the model.
    exact = [
        x[0]
        for x in c.execute(
            "SELECT code FROM directory WHERE active AND (lower(code)=? OR barcode=?) LIMIT 30",
            (raw.lower(), raw),
        )
    ]
    if exact:
        return exact, set()
    items, postings = _get_index(c)
    chars = sorted(set("".join(vs)))[:32]
    hit_counts = {}
    for ch in chars:
        for idx in postings.get(ch, ()):
            hit_counts[idx] = hit_counts.get(idx, 0) + 1
    if not hit_counts:
        return [], set()

    # Keep only top 600 candidates by character overlap so SequenceMatcher stays <2ms
    top_ids = sorted(hit_counts, key=lambda idx: (-hit_counts[idx], len(items[idx][2])))[:600]
    scores = []
    for idx in top_ids:
        code, name, n, full_clean = items[idx]
        if n == q:
            score = 120
        elif n in vs:
            score = 106
        elif q in n:
            score = 110 if n.startswith(q) else 100
        elif any(w in n for w in vs):
            score = 94
        elif q in full_clean:
            score = 89
        elif (
            len(q) >= 2
            and len(n) >= 2
            and len(set(q) & set(n)) >= max(2, len(set(q)) - 1)
        ):
            score = 85 * SequenceMatcher(None, q, n).ratio()
            if score < 38:
                continue
        else:
            continue
        scores.append((-score, len(n), code, name))

    # Fuzzy fallback when OCR noise or typos leave too few exact/strong hits
    if len(scores) < 6 and top_ids:
        seen_codes = {x[2] for x in scores}
        q_set = set(q)
        bigrams = {q[i : i + 2] for i in range(len(q) - 1)} if len(q) >= 2 else set()
        for idx in top_ids[:250]:
            code, name, n, _ = items[idx]
            if code in seen_codes or not n:
                continue
            overlap = len(q_set & set(n))
            if overlap == 0:
                continue
            bg_hit = sum(1 for bg in bigrams if bg in n)
            ratio = SequenceMatcher(None, q, n).ratio()
            fscore = overlap * 18 + bg_hit * 24 + ratio * 30 - abs(len(n) - len(q)) * 0.8
            if fscore > 14:
                scores.append((-fscore, len(n), code, name))

    scores.sort()
    codes = [x[2] for x in scores[:30]]
    picks = []
    if ai and term in TERMS and len(codes) > 1 and os.getenv("ORDER_ALLOW_EXTERNAL") == "1":
        # Only the locally sanitized import is eligible. Never include arbitrary edits.
        approved = dict(
            c.execute(
                "SELECT code,name FROM goods WHERE code IN (SELECT value FROM json_each(?)) AND json_extract(doc,'$.public_food')=1",
                (json.dumps(codes[:16]),),
            )
        )
        pool = [(k, approved[k]) for k in codes[:16] if k in approved]
        if len(pool) > 1:
            picks = [
                pool[i][0] for i in recommend(term, tuple(x[1] for x in pool), wait)
            ]
    fixed = [x[2] for x in scores[:30] if x[0] == -120]
    return list(dict.fromkeys(fixed + picks + codes))[:30], set(picks)


def lookup(c, text, wait=False):
    result = ranked(c, text, wait)
    if not result:
        return []
    codes, picks = result
    items = {}
    for code, doc in c.execute(
        "SELECT code,doc FROM goods WHERE active AND code IN (SELECT value FROM json_each(?))",
        (json.dumps(codes),),
    ):
        p = product_view(json.loads(doc))
        if code in picks:
            p["recommended"] = True
            p["fields"]["推荐来源"] = "AI 推荐，需人工核对"
        items[code] = p
    return [items[k] for k in codes if k in items]
