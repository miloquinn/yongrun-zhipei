"""Typed business lookups. Model output is never executed as SQL."""

import difflib
import json
import math
import re
from collections import Counter, defaultdict

from . import matching, operations
from .chat_plan import today

_CN_DIGITS = "零一二三四五六七八九"


def _int_to_cn(n: int) -> str:
    if n < 0 or n > 99:
        return str(n)
    if n < 10:
        return _CN_DIGITS[n]
    tens, ones = divmod(n, 10)
    if tens == 1:
        return "十" + (_CN_DIGITS[ones] if ones else "")
    return _CN_DIGITS[tens] + "十" + (_CN_DIGITS[ones] if ones else "")


def norm_customer(s: str) -> str:
    text = re.sub(r"[\s\-_·（）()]+", "", str(s or "").strip().lower())
    return re.sub(r"\d{1,2}", lambda m: _int_to_cn(int(m.group(0))), text)


def trim(s, limit=80):
    return " ".join(str(s or "").split())[:limit]


def scope(user):
    if user["role"] == "admin":
        return "1", []
    return "json_extract(o.doc,'$.assignee')=?", [user["id"]]


def goods(c, p, user):
    if not p.product:
        n = c.execute("SELECT count(*) FROM goods WHERE active").fetchone()[0]
        return f"在售档案有 {n} 款商品。请告诉我想查的商品名、规格或编码。"
    hits = matching.ranked(c, p.product, ai=False)
    if not hits or not hits[0]:
        return f"在售档案里没有找到「{p.product}」，可以换个品名或编码。"
    inventory = (
        user["role"] == "admin"
        and c.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='availability'"
        ).fetchone()
    )
    rows = []
    for code in hits[0][:8]:
        g = json.loads(
            c.execute(
                "SELECT doc FROM goods WHERE code=? AND active", (code,)
            ).fetchone()[0]
        )
        price = g.get("price_cents")
        unit = g.get("unit") or "单位未填"
        value = f"¥{price / 100:.2f}/{unit}" if price is not None else "未定价"
        stock = ""
        if inventory:
            # The stock module validates unit and package jointly.
            from .fulfil import balance

            qty = balance(c, g)["qty"]
            if qty is not None:
                stock = f" · 可用 {qty:g}{unit}"
        rows.append(f"{trim(g['name'])} {trim(g.get('spec'))} · {value}{stock}")
    return "在售商品 · 按档案参考价，未标明库存的商品需核实余量\n" + "\n".join(rows)


def order_day(raw):
    day = operations._parse_day_slot(raw or "")[0]
    if m := re.fullmatch(r"(\d{1,2})[./月-](\d{1,2})日?(?:\s+.*)?", day):
        return f"{today().year}-{int(m[1]):02d}-{int(m[2]):02d}"
    return day


def resolve(c, p, user, dependencies):
    where, args = scope(user)
    if p.customer:
        exact = c.execute(
            f"""SELECT json_extract(o.doc,'$.customer') AS customer,min(o.id) FROM orders o
           WHERE {where} AND instr(lower(json_extract(o.doc,'$.customer')),lower(?))>0
           GROUP BY customer ORDER BY length(customer),customer LIMIT 9""",
            args + [p.customer],
        ).fetchall()
        if not exact:
            # Normalize Arabic <-> Chinese numerals (e.g. 实验小学6 == 实验小学六) & fuzzy fallback
            all_custs = c.execute(
                f"""SELECT json_extract(o.doc,'$.customer') AS customer,min(o.id) FROM orders o
                WHERE {where} AND json_extract(o.doc,'$.customer') IS NOT NULL
                GROUP BY customer ORDER BY length(customer),customer""",
                args,
            ).fetchall()
            q_norm = norm_customer(p.customer)
            norm_hits = [
                row for row in all_custs if q_norm and q_norm in norm_customer(row[0])
            ]
            if norm_hits:
                exact_norm = [row for row in norm_hits if norm_customer(row[0]) == q_norm]
                exact = exact_norm or norm_hits[:9]
            else:
                scored = []
                for row in all_custs:
                    cn = norm_customer(row[0])
                    ratio = difflib.SequenceMatcher(None, q_norm, cn).ratio()
                    if ratio >= 0.65:
                        scored.append((ratio, row))
                scored.sort(key=lambda x: -x[0])
                if scored:
                    best_ratio = scored[0][0]
                    top = [r for sc, r in scored if sc >= best_ratio - 0.08][:8]
                    exact = top
        if not exact:
            return f"当前可见订单中找不到「{p.customer}」。可以用姓名或学校名中的几个字再查。"
        dependencies.update(r[1] for r in exact[:8])
        if (
            len(exact) > 1
            and exact[0][0].casefold() != p.customer.casefold()
            and norm_customer(exact[0][0]) != norm_customer(p.customer)
        ):
            return (
                "找到多个相近客户，请补充完整名称再查，避免合并不同客户。\n"
                + "\n".join(trim(a[0]) for a in exact[:8])
            )
        p.customer = exact[0][0]
        where += " AND json_extract(o.doc,'$.customer')=?"
        args.append(p.customer)
    if p.owner:
        if p.owner in ("自己", "本人", "我"):
            where += " AND json_extract(o.doc,'$.assignee')=?"
            args.append(user["id"])
        else:
            where += " AND s.name=?"
            args.append(p.owner)
    if p.status == "待分派":
        where += " AND json_extract(o.doc,'$.assignee') IS NULL"
    elif p.status:
        where += " AND json_extract(o.doc,'$.status')=?"
        args.append(p.status)
    if p.source:
        where += " AND json_extract(o.doc,'$.source')=?"
        args.append(p.source)
    if p.order:
        where += " AND instr(lower(o.id),lower(?))>0"
        args.append(p.order)
    if p.start or p.end:
        c.create_function("delivery_day", 1, order_day)
        where += " AND delivery_day(json_extract(o.doc,'$.date')) BETWEEN ? AND ?"
        args.extend([p.start or "0001-01-01", p.end or "9999-12-31"])
    if p.tool == "transfer":
        where += " AND json_extract(o.doc,'$.transfer') IS NOT NULL"
    return where, args


def lines_for(c, p, where, args):
    # Restrict by employee, customer, item and dates in SQLite. For a list
    # of orders we only need line details for the first eight results.
    term = matching.clean(p.product)
    if p.product and not term:
        return []
    if term:
        variants = matching.variants(term)

        def matches(text):
            norm = matching.clean(text or "")
            return any(v in norm for v in variants)

        c.create_function("chat_match", 1, matches)
        if p.tool == "transfer":
            where += " AND chat_match(json_extract(o.doc,'$.transfer.item'))"
    tests = []
    if term and p.tool != "transfer":
        tests.append(
            "chat_match(json_extract(l.value,'$.name')||' '||coalesce(json_extract(l.value,'$.code'),'')||' '||coalesce(json_extract(l.value,'$.spec'),''))"
        )
    if p.tool == "notes":
        tests.append("length(json_extract(l.value,'$.note'))>0")
    lines = "json_extract(o.doc,'$.lines')"
    if tests:
        subset = f"FROM json_each(o.doc,'$.lines') l WHERE {' AND '.join(tests)}"
        where += f" AND EXISTS (SELECT 1 {subset})"
        lines = f"(SELECT json_group_array(json(l.value)) {subset})"
    if p.tool in ("customers", "transfer"):
        lines = "NULL"
    if p.tool in ("orders", "notes"):
        limit = 8 if p.tool == "orders" else 10
        lines = f"CASE WHEN row_number() OVER (ORDER BY delivery_day(json_extract(o.doc,'$.date')) DESC, json_extract(o.doc,'$.date') DESC,o.rowid DESC)<={limit} THEN {lines} END"
    transfer = "json_extract(o.doc,'$.transfer')" if p.tool == "transfer" else "NULL"
    c.create_function("delivery_day", 1, order_day)
    return [
        dict(
            id=oid,
            name=name,
            date=day,
            status=status,
            who=who or "未分派",
            lines=json.loads(items) if items else [],
            transfer=json.loads(t) if t else None,
        )
        for oid, name, day, status, who, items, t in c.execute(
            f"""
      SELECT o.id,json_extract(o.doc,'$.customer'),json_extract(o.doc,'$.date') delivery,
       json_extract(o.doc,'$.status'),s.name,{lines},{transfer}
      FROM orders o LEFT JOIN staff s ON s.id=json_extract(o.doc,'$.assignee')
      WHERE {where} ORDER BY delivery_day(delivery) DESC,delivery DESC,o.rowid DESC""",
            args,
        )
    ]


def schedule(c, p, user, day, rows):
    if p.tool == "pork":
        plan = c.execute(
            "SELECT heads,pork FROM ops_pork WHERE day=?", (day,)
        ).fetchone()
        text = [
            f"{day} 白条 · 已保存 {plan[0]} 头"
            if plan
            else f"{day} 白条 · 尚未保存采购计划"
        ]
        if plan:
            kg=plan[0]*operations.CARCASS_WHOLE_JIN/2
            text.append(f"白条加工 {kg:g} 公斤，按每人 {operations.KG_PER_PROCESSOR} 公斤，建议 {math.ceil(kg/operations.KG_PER_PROCESSOR)} 人")
        need = Counter()
        unknown = 0
        for r in rows:
            for line in r["lines"]:
                name = line["name"]
                cut = operations._match_pork_cut(name)
                if cut is None and (
                    not operations._PORK_HINT_RE.search(name)
                    or operations.OTHER.search(name)
                ):
                    continue
                kg = operations._line_weight_kg(line)
                if not cut or kg is None:
                    unknown += 1
                else:
                    need[cut] += 2 * kg
        amounts = {("五花肉" if i["name"] == "五花" else i["name"]): i for i in json.loads(plan[1])} if plan else {}
        for cut in dict.fromkeys([*need, *amounts]):
            info = amounts.get(cut, {})
            if need[cut] or info.get("stock") or info.get("arrival"):
                text.append(
                    f"{cut} 需求 {need[cut]:g} 斤，库存 {info.get('stock', 0):g} 斤，到货 {info.get('arrival', 0):g} 斤"
                )
        text.append(f"未归类或缺重量 {unknown} 项。")
        return "\n".join(text), rows
    crews = (
        {
            (n, t): v
            for n, t, v in c.execute(
                "SELECT point,slot,crew FROM ops_crew WHERE date=?", (day,)
            )
        }
        if user["role"] == "admin"
        else {}
    )
    where, args = scope(user)
    groups = defaultdict(Counter)
    matched = []
    for (doc,) in c.execute(
        f"SELECT o.doc FROM orders o WHERE {where} AND json_extract(o.doc,'$.status')<>'草稿' ORDER BY o.rowid DESC",
        args,
    ):
        o = json.loads(doc)
        scheduled = list(operations.scheduled_lines(o))
        if not scheduled:
            continue
        o_day, slot = operations._parse_day_slot((o.get("delivery") or {}).get("returnDate") or o.get("date", ""))
        if order_day(o_day) != day:
            continue
        point = (o.get("point") or o.get("customer") or "").strip() or "未知客户"
        key = point, slot
        g = groups[key]
        for line in scheduled:
            kg = operations._line_weight_kg(line)
            if kg is None:
                g["missing"] += 1
            else:
                g["kg"] += kg
        matched.append(
            dict(
                id=o["id"],
                name=o.get("customer", ""),
                date=o.get("date", ""),
                status=o.get("status", ""),
                who="",
                lines=scheduled,
                transfer=None,
            )
        )
    text = [f"{day} · {len(groups)} 个卸货安排"]
    for key, g in sorted(groups.items(), key=lambda item: (item[0][1] == "待定", item[0][1], item[0][0]))[:10]:
        kg = round(g["kg"], 3)
        text.append(
            f"{trim(key[0])} {key[1]} · {kg:g} kg"
            + (f" · 缺重量 {g['missing']} 项" if g["missing"] else "")
            + (f" · 已排 {crews.get(key, 0)} 人" if user["role"] == "admin" else "")
        )
    return "\n".join(text), matched


def sales(rows, tool):
    counts = Counter()
    quantities = defaultdict(float)
    for r in rows:
        seen = set()
        for l in r["lines"]:
            key = (
                trim(l["name"]),
                trim(l.get("spec")),
                trim(l.get("unit")),
                l.get("code", ""),
            )
            quantities[key] += l.get("qty") or 0
            seen.add(key)
        counts.update(sorted(seen))
    result = []
    for (name, spec, unit, code), n in counts.most_common(12):
        quantity = quantities[(name, spec, unit, code)]
        label = name + (" " + spec if spec and spec not in name else "")
        result.append(f"{label} · {n} 单 · 合计 {quantity:.8g}{unit}")
    if len(counts) > 12:
        result.append(f"共 {len(counts)} 款，列出下单次数最多的 12 款。")
    if tool == "preference":
        if max(counts.values(), default=0) < 2:
            result.append("没有足够的复购记录，暂时不能判断偏好。")
        else:
            result.append("按包含该商品的订单数排序，复购仅作为偏好线索。")
    return result


def lookup(c, p, user, question, dependencies, thinking="standard"):
    if p.tool == "help":
        return (
            p.reply
            or "我可以查客户购买记录、常购商品、订单、调货、参考价和卸货排班。试试问我「有哪些待审核订单？」",
            [],
        )
    if p.tool == "goods":
        return goods(c, p, user), []
    if p.tool in ("pork", "crew"):
        if p.tool == "pork" and user["role"] != "admin":
            return "白条测算仅管理员可查看。", []
        if p.start and p.end and p.start != p.end:
            return "排班和白条测算按单日统计，请指定一个配送日。", []
        day = p.start or p.end or str(today())
        p.start = p.end = day
        if p.tool == "pork":
            if p.customer or p.product or p.owner:
                return "白条采购按全日所有已确认订单计算，请单独指定配送日。", []
            p.status = "已确认"
    if p.tool == "crew":
        text, matched = schedule(c, p, user, day, [])
        dependencies.update(r["id"] for r in matched)
        return text, matched
    filters = resolve(c, p, user, dependencies)
    if isinstance(filters, str):
        return filters, []
    rows = lines_for(c, p, *filters)
    dependencies.update(r["id"] for r in rows)
    if p.tool == "pork":
        return schedule(c, p, user, day, [r for r in rows if r["status"] != "草稿"])
    title = [v for v in [p.customer, p.owner, p.source, p.product, p.order] if v]
    if p.start or p.end:
        title.append(
            p.start
            if p.start == p.end
            else (p.start or "最早") + " 至 " + (p.end or "至今")
        )
    pending = 0
    if p.tool in ("history", "preference", "customers") and not p.status:
        pending = sum(r["status"] == "待审核" for r in rows)
        confirmed_rows = [r for r in rows if r["status"] == "已确认"]
        if confirmed_rows or not re.search("热销|卖得最好|销量|排行", question):
            rows = confirmed_rows
            title.append("已确认")
        else:
            rows = [r for r in rows if r["status"] != "草稿"]
            title.append("含待审核")
            pending = 0

    elif p.status:
        title.append(p.status)
    if p.tool == "transfer" and not re.search("全部|历史|签收|取消|所有", question):
        rows = [r for r in rows if r["transfer"]["state"] not in ("已签收", "已取消")]
        title.append("未完成调货")
    if not rows:
        return " · ".join(title + ["当前可见范围内没有符合条件的订单。"]) + (
            f"另有 {pending} 单待审核，未计入。" if pending else ""
        ), []
    text = [" · ".join(title + [f"{len(rows)} 单"])]
    if pending:
        text.append(f"另有 {pending} 单待审核，未计入。")
    if p.tool in ("history", "preference"):
        text += sales(rows, p.tool)
    elif p.tool == "customers":
        text += [
            f"{trim(name)} · {n} 单"
            for name, n in Counter(r["name"] for r in rows).most_common(15)
        ]
    elif p.tool == "notes":
        text += [
            f"{trim(r['name'])} {trim(l['name'])} · {trim(l['note'], 120)}"
            for r in rows[:10]
            for l in r["lines"][:8]
        ][:12]
    elif p.tool == "transfer":
        for r in rows[:10]:
            t = r["transfer"]
            text.append(
                f"{trim(r['name'])} · {trim(t['item'])} · {trim(t['state'])} · 到货 {t['received']:g}/{t['needed']:g} · {trim(t['owner'] or r['who'])}"
            )
    else:
        status_cnt = Counter(r["status"] for r in rows)
        status_str = "，".join(f"{s} {n} 单" for s, n in status_cnt.items())
        unassigned = sum(1 for r in rows if r["who"] == "未分派")
        total_items = sum(len(r["lines"]) for r in rows)
        text[0] = f"**{' · '.join(title)}** 共 **{len(rows)} 单**（{status_str}，共 {total_items} 项明细）"
        if thinking == "fast":
            top_items = Counter(trim(l["name"]) for r in rows for l in r["lines"]).most_common(4)
            if top_items:
                text.append("- 主要涉及：" + "、".join(f"{n}({cnt}次)" for n, cnt in top_items))
            if unassigned:
                text.append(f"- 提醒：其中 **{unassigned} 单未分派**，建议尽快安排负责人。")
        else:
            for r in rows[:8]:
                items = "、".join(
                    f"{trim(l['name'])} {l['qty']:g}{trim(l['unit'])}"
                    for l in r["lines"][:4]
                )
                text.append(
                    f"- **{trim(r['name'])}**（{trim(r['date'])} · {r['status']} · {trim(r['who'])}）：{items}"
                    + (f" 等 {len(r['lines'])} 项" if len(r["lines"]) > 4 else "")
                )
            if thinking == "deep":
                top_items = Counter(trim(l["name"]) for r in rows for l in r["lines"]).most_common(5)
                insights = []
                if top_items:
                    insights.append("高频商品：" + "、".join(f"**{n}**({cnt}次)" for n, cnt in top_items))
                if status_cnt.get("待审核"):
                    insights.append(f"有 **{status_cnt['待审核']} 单待审核**，建议核对价格与规格后批量确认")
                if unassigned:
                    insights.append(f"有 **{unassigned} 单尚未分派** 负责人")
                if insights:
                    text.append("\n**深度分析与建议**")
                    text.extend(f"- {tip}" for tip in insights)
    return "\n".join(text)[:2600], rows
