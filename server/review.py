"""Read-only whole-order review. Only public catalog terms leave this service."""

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json, os, re
import httpx
from fastapi import HTTPException
from . import accounts, matching
from .catalog import db
from .privacy import product_view
from .extract import CHAT_URL, MODELS, parse_json_object

pool = ThreadPoolExecutor(max_workers=3)
PROCESS = re.compile(
    "去皮|带皮|去骨|带骨|切块|切丝|切片|切丁|整块|不切|去根|带根|去膘|分装"
)


def decisions(batch):
    if (
        not batch
        or os.getenv("ORDER_ALLOW_EXTERNAL") != "1"
        or not os.getenv("ORIGO_API_KEY")
    ):
        return {}
    try:
        r = httpx.post(
            CHAT_URL,
            headers={"Authorization": "Bearer " + os.environ["ORIGO_API_KEY"]},
            json={
                "model": MODELS[0],
                "thinking":{"type":"disabled"},
                "messages": [
                    {
                        "role": "system",
                        "content": '食材配送智能选品审核。每行提供原文品名、加工词和候选列表。候选字段依次为品名、规格、单位、名称相同、规格相同、单位相同、历史次数、当前选中。请按品名语义、食材种类和计价单位（两/克/斤/公斤属称重类优先选称重商品；如“鸡(白切)”指鸡肉/三黄鸡/光鸡，绝不选鸡蛋）选择最贴切的一项。即使原文含“?”或字迹残缺，只要候选中有合理贴近的食材也尽量选出最接近的一项并标存疑=1，仅当候选完全不相关时选-1。仅返回JSON {"rows":[[行号,候选下标,是否存疑]]}，下标从0开始，存疑用1否则0。',
                    },
                    {"role": "user", "content": json.dumps(batch, ensure_ascii=False)},
                ],
            },
            timeout=18,
            trust_env=False,
        )
        r.raise_for_status()
        s = r.json()["choices"][0]["message"]["content"]
        rows = parse_json_object(s)["rows"]
        valid = {row[0]: len(row[3]) for row in batch}
        result = {}
        for i, j, u in rows:
            if (
                type(i) is int
                and i in valid
                and type(j) is int
                and -1 <= j < valid[i]
                and u in (0, 1)
            ):
                result[i] = (j, bool(u))
        return result
    except (
        httpx.HTTPError,
        ValueError,
        KeyError,
        IndexError,
        TypeError,
        AttributeError,
    ):
        return {}


def history(c, o):
    row = c.execute("select doc from orders where id=?", (o.id,)).fetchone()
    if not row:
        if o.version:
            raise HTTPException(409, "订单已变化，请刷新")
        return Counter()
    old = json.loads(row[0])
    user = accounts.current()
    if user["role"] != "admin" and old.get("assignee") != user["id"]:
        raise HTTPException(403, "无权核对此单")
    if old["version"] != o.version or old["status"] == "已确认":
        raise HTTPException(409, "订单已变化，请刷新")
    counts = Counter()
    if not old["customer"] or old["customer"] != o.customer:
        return counts
    for (doc,) in c.execute(
        """select doc from orders where json_extract(doc,'$.status')='已确认'
        and json_extract(doc,'$.customer')=? and (? or json_extract(doc,'$.assignee')=?) order by rowid desc limit 100""",
        (o.customer, user["role"] == "admin", user["id"]),
    ):
        counts.update({x["code"] for x in json.loads(doc)["lines"] if x.get("code")})
    return counts


def scan_term(name):
    # Cooking and packaging notes stay in the transcription, not in the search term.
    term = re.sub(r"[(（][^()（）]*[)）]", "", name).strip()
    return matching.clean(term)


def scan_candidates(c, name):
    term = scan_term(name)
    if not term:
        return []
    aliases = {
        "大葱": "京葱", "豆角": "长豇豆", "鸡蛋细面": "鸡蛋面",
        "鲜香茹": "鲜香菇", "豆芽菜": "豆芽", "大蒜子": "大蒜头",
        "鸡": "三黄鸡", "光鸡": "三黄鸡", "白切鸡": "三黄鸡",
        "姜片": "生姜", "百叶结肉": "百叶结",
    }
    alt = aliases.get(term)
    # Branded staples can still be searched by the unbranded category.
    if not alt:
        alt = next((w for w in ("油条", "花生米", "铁棍山药", "香菇", "五花肉", "山药", "鸡蛋面", "小青菜", "牛肉包", "百叶结", "萝卜", "咸菜", "雪菜", "青菜") if term.endswith(w) and term != w), None)
    result = matching.ranked(c, term, ai=False)
    codes = list(result[0]) if result else []
    if alt:
        extra = matching.ranked(c, alt, ai=False)
        codes = list(dict.fromkeys((extra[0] if extra else []) + codes))

    # Fuzzy fallback for OCR terms with '?' or partial characters: try 2-char fragments & key roots
    fuzzy_used = False
    if len(codes) < 3:
        roots = {"萝": "萝卜", "咸": "咸菜", "葱": "小葱", "菜": "青菜", "奶": "鲜奶", "菇": "香菇", "鱼": "鲳鱼", "肉": "五花肉", "排": "大排", "姜": "生姜", "蒜": "大蒜", "椒": "青椒"}
        frags = [term[i:i + 2] for i in range(len(term) - 1)]
        for ch in term:
            if ch in roots:
                frags.append(roots[ch])
        for fg in dict.fromkeys(frags):
            if not fg:
                continue
            extra = matching.ranked(c, fg, ai=False)
            if extra and extra[0]:
                codes = list(dict.fromkeys(codes + extra[0][:6]))
                fuzzy_used = True
            if len(codes) >= 12:
                break

    if not codes:
        return []
    products = dict(c.execute("SELECT code,name FROM goods WHERE active AND code IN (SELECT value FROM json_each(?))", (json.dumps(codes),)))
    words = matching.variants(term) | ({alt} if alt else set())
    # Avoid turning a raw ingredient into a prepared dish that merely contains it.
    processed = ("包子", "水饺", "馅饼", "调味料", "酱", "零食", "饼", "包", "粉", "肠", "罐头", "面包", "果汁", "馅", "肉丸", "鱼丸", "冻干")

    def plausible(code):
        n = matching.clean(products.get(code, ""))
        if not n:
            return False
        if "鸡" in term and "蛋" not in term and "蛋" in n:
            return False
        if n in words:
            return True
        if term in ("鲜奶", "牛奶") and "草莓" in n:
            return False
        if any(w in n and w not in term for w in processed):
            return False
        if fuzzy_used:
            return True
        return any(w in n or (len(n) >= 2 and n in w) for w in words)

    filtered = [k for k in codes if plausible(k)]
    return (filtered or codes)[:12]


def review(o):
    pending = [(i, l) for i, l in enumerate(o.lines) if not l.resolved]
    if o.status == "已确认" or not 1 <= len(pending) <= 160:
        raise HTTPException(400, "请选择有 1 至 160 项待核对商品的未确认订单")
    rows = []
    prompts = []
    memo = {}
    with db() as c:
        prior = history(c, o)
        for i, l in pending:
            q = (l.name or l.raw.split("|")[0]).strip()[:80]
            if o.source == "扫描" and q not in memo:
                memo[q] = scan_candidates(c,q)
            if q not in memo:
                match = matching.ranked(c, q, ai=False) if q else None
                memo[q] = match[0][:12] if match else []
            keys = list(dict.fromkeys(([l.code] if l.code else []) + memo[q]))
            docs = {
                k: json.loads(d)
                for k, d in c.execute(
                    "select code,doc from goods where active and code in (select value from json_each(?))",
                    (json.dumps(keys),),
                )
            }
            choices = [product_view(docs[k]) for k in keys if k in docs]
            if o.source == "扫描" and not l.code:
                clean = matching.clean(q)
                wt = {"两", "克", "g", "斤", "公斤", "千克"}
                want_wt = l.unit in wt
                choices.sort(
                    key=lambda p: (
                        matching.clean(p["name"]) != clean,
                        p["unit"] != l.unit,
                        want_wt and p["unit"] not in wt,
                    )
                )
            # Match the selling unit before ranking variants of a common name.
            exact = c.execute("SELECT code FROM directory WHERE active AND name=? AND unit=? AND (?='' OR spec=?) LIMIT 2",
                              (l.name,l.unit,l.spec,l.spec)).fetchall()
            exact_code=exact[0][0] if len(exact)==1 and l.name not in ("肉","猪肉","酸奶","水果","苹果") else None
            if exact_code and not l.code:
                if exact_code not in docs:
                    record=c.execute("SELECT doc FROM goods WHERE active AND code=?",(exact_code,)).fetchone()
                    if record:
                        choices.insert(0,product_view(json.loads(record[0])))
                choices.sort(key=lambda p:p["code"]!=exact_code)
            terms = PROCESS.findall(l.note + " " + q)
            safe = []
            indices = []
            for j, p in enumerate(choices):
                indices.append(j)
                safe.append(
                    [
                        p["name"],
                        p["spec"],
                        p["unit"],
                        q == p["name"],
                        bool(l.spec and l.spec == p["spec"]),
                        l.unit == p["unit"],
                        prior[p["code"]],
                        p["code"] == l.code,
                    ]
                )
            term = q if safe else ""
            # Only skip ranking for an unambiguous, priced match in the original unit.
            if (o.source=="扫描" and exact_code and choices and choices[0]["code"]==exact_code
                    and choices[0].get("price_cents") is not None and not terms):
                safe=[]
            if safe and term:
                prompts.append([i, term, terms, safe])
            rows.append(
                dict(
                    index=i, exact=exact_code,
                    choices=choices,
                    indices=indices,
                    history={
                        p["code"]: prior[p["code"]] for p in choices if prior[p["code"]]
                    },
                )
            )
    jobs = [
        pool.submit(decisions, prompts[k : k + 12]) for k in range(0, len(prompts), 12)
    ]
    answers = {}
    if o.source=="扫描" and jobs:
        from concurrent.futures import wait
        done,pending_jobs=wait(jobs,timeout=5)
        for job in pending_jobs:
            job.cancel()
        jobs=done
    for job in jobs:
        answers.update(job.result())
    for row in rows:
        i = row["index"]
        l = o.lines[i]
        options = row["choices"]
        indices = row.pop("indices")
        exact=row.pop("exact")
        row.update(
            ai=i in answers, level="none", reason="未找到可靠商品，请手动搜索", pick=-1
        )
        if not options:
            continue
        if i in answers:
            idx, uncertain = answers[i]
            if idx < 0:
                continue
            j = indices[idx]
        else:
            j, uncertain = 0, True
        if o.source=="扫描" and not l.code and not PROCESS.search(l.note+" "+l.name):
            if not l.spec and matching.clean(options[0]["name"])==scan_term(l.name) and options[j]["name"]!=options[0]["name"]:
                j=0
                row["ai"]=False
            if options[0]["code"]==exact and options[j]["unit"]!=l.unit:
                j=0
                row["ai"]=False
        p = options[j]
        row["pick"] = j
        conflicts = []
        if l.unit != p["unit"] or not l.unit:
            conflicts.append("核对单位")
        if l.spec and l.spec != p["spec"]:
            conflicts.append("规格不同")
        if l.qty <= 0:
            conflicts.append("数量待补")
        if l.code and l.code != p["code"]:
            conflicts.append("建议更换编码")
        if l.name != p["name"] or re.search("[?？]", l.raw):
            conflicts.append("品名需确认")
        if re.search("不要|不需|不用|不能|不要切|不切|不去|不带", l.note) or any(
            t not in p["name"] for t in PROCESS.findall(l.note)
        ):
            conflicts.append("核实加工要求")
        if not l.spec and not exact and sum(x["name"] == l.name for x in options) > 1:
            conflicts.append("同名多规格")
        if re.search("待辨认|不确定|模糊|疑似|重复|待确认|待核对",l.note):
            conflicts.append("识别存疑")
        if not row["ai"]:
            if not (exact==p["code"] and (l.spec or p.get("price_cents") is not None)) and (not l.code or l.code != p["code"] or not l.spec):
                conflicts.append("本地候选，需复核")
        elif uncertain:
            conflicts.append("模型存疑")
        row.update(
            level="check" if conflicts else "high",
            reason="、".join(conflicts) or "品名与单位一致，未发现规格冲突",
        )
    return sorted(
        rows, key=lambda r: ({"none": 0, "check": 1, "high": 2}[r["level"]], r["index"])
    )
