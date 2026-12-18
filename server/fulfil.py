"""Server-owned fulfilment history. All mutations share the order version lock."""

import hashlib
import json
import re
import unicodedata
from collections import Counter
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from . import accounts
from .catalog import db, products
from .matching import clean, ranked, variants
from .operations import _parse_day_slot, first_batch, batch_qty, scheduled_lines
from .privacy import alias, product_view

router = APIRouter()
CN = timezone(timedelta(hours=8))


def init():
    with db() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS availability(
          code TEXT PRIMARY KEY, qty REAL, featured INTEGER, rev INTEGER, updated TEXT, unit TEXT)""")


def need(ok, msg, status=400):
    if not ok:
        raise HTTPException(status, msg)


def now():
    return datetime.now(CN).isoformat(timespec="seconds")


def plan_time(text, precise=False):
    s = text.strip().replace("T", " ")
    formats = ["%Y-%m-%d %H:%M", "%Y-%m-%d %H:%M:%S"]
    if not precise:
        formats.append("%Y-%m-%d")
    for fmt in formats:
        try:
            return datetime.strptime(s, fmt).strftime(
                "%Y-%m-%d %H:%M" if "%H" in fmt else "%Y-%m-%d"
            )
        except ValueError:
            continue
    raise HTTPException(400, "请填写计划送达日期和时间，如 2026-12-25 06:30")


def visible(o, user):
    return user["role"] == "admin" or o.get("assignee") == user["id"]


def visible_order(c, oid, user):
    row = c.execute("SELECT doc FROM orders WHERE id=?", (oid,)).fetchone()
    o = json.loads(row[0]) if row else None
    need(o and visible(o, user), "订单不可用，请刷新", 403)
    return o


class Request(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False, str_strip_whitespace=True)


class Balance(Request):
    code: str = Field(min_length=1, max_length=200)
    qty: float | None = Field(ge=0, le=1e9)
    featured: bool
    rev: int = Field(ge=0)
    unit: str
    spec: str


def unit_key(p):
    return json.dumps([p["unit"], p["spec"]],ensure_ascii=False)


def balance_from_row(row, p):
    if row:
        return dict(
            qty=row[0] if row[4] == unit_key(p) else None,
            featured=bool(row[1]),
            rev=row[2],
            updated=row[3],
        )
    return dict(qty=None, featured=False, rev=0, updated="")


def balance(c, p):
    row = c.execute(
        "SELECT qty,featured,rev,updated,unit FROM availability WHERE code=?",
        (p["code"],),
    ).fetchone()
    return balance_from_row(row, p)


@router.post("/api/balance")
def inventory(b: Balance, user=Depends(accounts.admin)):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        ps = products(c, code=b.code)
        need(ps and ps[0]["unit"] == b.unit and ps[0]["spec"]==b.spec, "商品或单位已变化，请重新选择")
        need(balance(c, ps[0])["rev"] == b.rev, "库存已变化，请刷新后重新盘点", 409)
        c.execute(
            "INSERT OR REPLACE INTO availability VALUES(?,?,?,?,?,?)",
            (b.code, b.qty, b.featured, b.rev + 1, now(), unit_key(ps[0])),
        )
        accounts.log(c, "更新可用库存与特色选品", b.code)
        return balance(c, ps[0])


WEIGHTS = {"g": 1, "克": 1, "斤": 500, "千克": 1000, "公斤": 1000, "kg": 1000}
PACK = {"袋", "包", "盒", "箱", "瓶", "桶", "罐", "件", "板", "份", "杯"}
GRAM = r"(\d+(?:\.\d+)?)\s*(千克|公斤|克|kg|g|斤)"


def grams(unit, spec):
    unit = unit.lower().strip()
    if unit in WEIGHTS:
        return Decimal(WEIGHTS[unit])
    if unit not in PACK:
        return None
    s = unicodedata.normalize("NFKC", spec).lower().strip()
    m = re.fullmatch(
        r"(?:净含量[:：]?\s*)?" + GRAM + r"(?:\s*[/／]\s*" + unit + r")?", s
    )
    if m:
        return Decimal(m[1]) * WEIGHTS[m[2]]
    return None


def family(s):
    return clean(re.sub(GRAM, "", unicodedata.normalize("NFKC", s).lower()))


def packs(line, p):
    # Only propose exact integer packs, never perform an automatic substitution.
    a, b = (
        grams(line["unit"], line["spec"] or line["name"]),
        grams(p["unit"], p["spec"]),
    )
    if not a or not b or p["unit"] not in PACK or line["qty"] <= 0:
        return None
    if not family(line["name"]) or family(p["name"]) not in variants(
        family(line["name"])
    ):
        return None
    total = a * Decimal(str(line["qty"]))
    count = total / b
    if (
        count <= 0
        or count > 100000
        or count != int(count)
        or a == b
        and p["unit"] == line["unit"]
    ):
        return None
    return int(count)


def in_units(line, p):
    if line["unit"] == p["unit"] and (
        p["unit"] not in PACK or line["spec"] == p["spec"]
    ):
        return line["qty"]
    a, b = grams(line["unit"], line.get("spec", "")), grams(p["unit"], p["spec"])
    if a and b:
        return float(Decimal(str(line["qty"])) * a / b)
    return None


def conflicts(c, o, user, day_orders=None):
    def effective(doc):
        d=doc.get("delivery") or {}
        if d.get("second"):
            return dict(doc,date=d["returnDate"],lines=[{**l,"qty":l["qty"]-q}
                   for l,q in zip(doc["lines"],d["accepted"]) if l["qty"]>q])
        return doc
    o=effective(o)
    customer, day = o["customer"].strip(), o["date"][:10]
    if not customer or not day or o["source"] not in ("菜单", "阳光平台"):
        return [], ""

    names = {customer, alias(customer)}
    hits, keys = [], []
    candidates = (
        day_orders
        if day_orders is not None
        else [
            json.loads(row)
            for (row,) in c.execute(
                "SELECT doc FROM orders WHERE id<>? AND (substr(json_extract(doc,'$.date'),1,10)=? OR substr(json_extract(doc,'$.delivery.returnDate'),1,10)=?)",
                (o["id"], day, day),
            )
        ]
    )
    for other in candidates:
        if other["id"] == o["id"]:
            continue
        other = effective(other)
        if other["date"][:10] != day:
            continue
        other_names = {other["customer"].strip(), alias(other["customer"].strip())}
        if not (names & other_names) or {o["source"], other["source"]} != {
            "菜单",
            "阳光平台",
        }:
            continue
        for i, l in enumerate(o["lines"]):
            for x in other["lines"]:
                if (l["code"] and l["code"] == x["code"]) or (
                    family(l["name"])
                    and family(x["name"]) in variants(family(l["name"]))
                ):
                    keys.append(
                        [
                            i,
                            l["name"],
                            l["qty"],
                            l["unit"],
                            l["code"],
                            l.get("spec"),
                            other["id"],
                            x["name"],
                            x["qty"],
                            x["unit"],
                            x["code"],
                            x.get("spec"),
                        ]
                    )
                    detail = (
                        f"{other['source']} {other['id'][:12]} · {x['qty']:g}{x['unit']}"
                        if visible(other, user)
                        else "另一来源订单，请联系管理员核查"
                    )
                    hits.append(f"第 {i + 1} 项 {l['name']} 与{detail}重合")
    fingerprint = (
        hashlib.sha256(
            json.dumps([o["id"],day,customer,sorted(keys)], ensure_ascii=False).encode()
        ).hexdigest()
        if keys
        else ""
    )
    return list(dict.fromkeys(hits)), fingerprint


def validate_confirmation(c, o, user):
    o.date = plan_time(o.date)
    o.point = (o.point or o.customer).strip() or o.customer.strip()
    hits, token = conflicts(c, o.model_dump(), user)
    need(
        not hits or (token == o.overlap and not any("请联系管理员核查" in h for h in hits)),
        "同日菜单与阳光订单有重合，请进入备货核对，删减重复行或确认独立需求",
    )
    if hits: accounts.log(c,"确认两来源独立需求 "+now(),o.id)
    o.overlap = token


@router.post("/api/supply")
def supply(o: dict, user=Depends(accounts.current)):
    from .main import Order
    from pydantic import ValidationError

    try:
        order = Order.model_validate(o["order"]).model_dump()
        i = int(o.get("index", 0))
        query = str(o.get("q", "")).strip()[:80]
    except (KeyError, ValueError, TypeError, ValidationError):
        raise HTTPException(400, "请先选择一项商品")
    with db() as c:
        existing=None
        if c.execute("SELECT 1 FROM orders WHERE id=?", (order["id"],)).fetchone():
            existing=visible_order(c, order["id"], user)
        hits, token = conflicts(c, order, user)
        if any("请联系管理员核查" in h for h in hits):
            if existing and existing["status"]=="已确认" and existing.get("overlap")==token:
                hits=[]
            token=""
        line = order["lines"][i] if 0 <= i < len(order["lines"]) else None
        term = query or (family(line["name"]) if line else "")
        history = Counter()
        if order["customer"].strip():
            for (row,) in c.execute(
                """SELECT doc FROM orders WHERE id<>? AND json_extract(doc,'$.customer')=?
                    AND json_extract(doc,'$.status')='已确认'""",
                (order["id"], order["customer"].strip()),
            ):
                prev = json.loads(row)
                if visible(prev, user):
                    history.update({l["code"] for l in prev["lines"] if l["code"]})
        result = ranked(c, term, ai=False) if term else None
        ranked_codes = result[0] if result else []
        ranked_set = set(ranked_codes)
        avail_rows = {
            r[0]: r[1:]
            for r in c.execute("SELECT code,qty,featured,rev,updated,unit FROM availability")
        }
        extra = [code for code, r in avail_rows.items() if r[1] or (r[0] is not None and r[0] > 0)]
        codes = list(ranked_codes)
        if not query and line and line["code"]:
            codes = [line["code"]] + codes
        codes = list(dict.fromkeys(codes + list(history) + extra))
        rank = {code: idx for idx, code in enumerate(codes)}
        term_variants = variants(clean(term)) if term else set()
        matches = []
        for code, doc in c.execute(
            "SELECT code,doc FROM goods WHERE active AND code IN (SELECT value FROM json_each(?))",
            (json.dumps(codes),),
        ):
            p = product_view(json.loads(doc))
            if (
                code not in ranked_set
                and not (line and not query and code == line["code"])
                and not (
                    term and any(v in clean(p["name"]) for v in term_variants)
                )
            ):
                continue
            stock = balance_from_row(avail_rows.get(code), p)
            qty = stock["qty"]
            times = history[code]
            count = packs(line, p) if line else None
            required = in_units(line, p) if line else None
            low = qty is not None and (
                qty == 0 or required is not None and qty < required
            )
            why = []
            if times:
                why.append(f"该客户已订 {times} 次")
            if stock["featured"]:
                why.append("特色商品")
            why.append(
                "库存未登记"
                if qty is None
                else f"可用 {qty:g}{p['unit']}" + (" · 不足" if low else "")
            )
            score = (
                low,
                not count,
                not times,
                -times,
                not stock["featured"],
                qty is None,
                rank[code],
            )
            matches.append(
                (
                    score,
                    dict(product=p, stock=stock, packs=count, reason=" · ".join(why)),
                )
            )
        matches.sort(key=lambda x: x[0])
        return dict(hits=hits, token=token, options=[x[1] for x in matches[:15]])


@router.get("/api/demand")
def demand(day: str, user=Depends(accounts.admin)):
    day = plan_time(day)[:10]
    totals = Counter()
    warnings = []
    with db() as c:
        day_orders = [
            with_legacy(json.loads(row))
            for (row,) in c.execute(
                "SELECT doc FROM orders WHERE substr(json_extract(doc,'$.date'),1,10)=? OR substr(json_extract(doc,'$.delivery.returnDate'),1,10)=?",
                (day, day),
            )
        ]
        target_orders = [
            o
            for o in day_orders
            if (o.get("delivery") or {}).get("returnDate", o["date"])[:10] == day
            and o["status"] == "已确认"
            and not (o.get("delivery") or {}).get("issued")
        ]
        needed_codes = sorted(
            {
                l["code"]
                for o in target_orders
                for l in scheduled_lines(o)
                if l.get("code")
            }
        )
        goods_map = (
            {
                code: product_view(json.loads(doc))
                for code, doc in c.execute(
                    "SELECT code,doc FROM goods WHERE active AND code IN (SELECT value FROM json_each(?))",
                    (json.dumps(needed_codes),),
                )
            }
            if needed_codes
            else {}
        )
        for o in target_orders:
            hits, token = conflicts(c, o, user, day_orders=day_orders)
            if hits and o.get("overlap") != token:
                warnings.extend(hits)
            for l in scheduled_lines(o):
                p = goods_map.get(l["code"])
                q = in_units(l, p) if p else None
                if q is None:
                    warnings.append(f"{o['customer']} · {l['name']} 单位或规格需核对")
                else:
                    totals[l["code"]] += q
        avail_map = (
            {
                r[0]: r[1:]
                for r in c.execute(
                    "SELECT code,qty,featured,rev,updated,unit FROM availability WHERE code IN (SELECT value FROM json_each(?))",
                    (json.dumps(list(totals)),),
                )
            }
            if totals
            else {}
        )
        rows = []
        for code, q in totals.items():
            p = goods_map[code]
            stock = balance_from_row(avail_map.get(code), p)
            qty = stock["qty"]
            rows.append(
                dict(
                    product=p,
                    stock=stock,
                    need=round(q, 4),
                    gap=None if qty is None else round(max(0, q - qty), 4),
                )
            )
        return dict(rows=rows, warnings=list(dict.fromkeys(warnings)))


class Move(Request):
    id: str
    version: int
    action: str
    date: str = Field(default="", max_length=40)
    point: str = Field(default="", max_length=120)
    driver: str = Field(default="", max_length=60)
    loader: int = Field(default=0, ge=0, le=1000)
    crew: int = Field(default=0, ge=0, le=1000)
    note: str = Field(default="", max_length=500)
    receiver: str = Field(default="", max_length=100)
    receipt: str = Field(default="", max_length=120)
    disposition: str = ""
    overlap: str = ""
    actual: list[float] = Field(default_factory=list, max_length=3000)


STEPS = {
    "待排班": {"安排配送": "待备货", "登记异常": "异常待跟进"},
    "待备货": {"安排配送": "待备货", "备货完成": "配送中", "登记异常": "异常待跟进"},
    "配送中": {
        "验收签收": "已签收",
        "短缺或拒收": "异常待跟进",
        "登记异常": "异常待跟进",
    },
    "异常待跟进": {"重新安排": "待备货"},
    "待再配送": {"安排再配送": "待备货"},
    "已签收": {},
}


def with_legacy(o):
    state=(o.get("transfer") or {}).get("state")
    if not o.get("delivery") and state in ("配送中","已签收"):
        o["delivery"]=dict(state=state,issued=True,history=[],accepted=[l["qty"] if state=="已签收" else 0 for l in o["lines"]])
    d=o.get("delivery")
    if d and d.get("state") in ("待发车","待验收"):
        d["state"]="配送中"
    return o


def receive(c,line,delta):
    ps=products(c,code=line["code"])
    need(ps, "请先核对调货商品状态")
    if balance(c,ps[0])["qty"] is None:
        return
    qty=in_units({**line,"qty":delta},ps[0])
    need(qty is not None,"请核对调货入库单位")
    c.execute("UPDATE availability SET qty=qty+?,rev=rev+1,updated=? WHERE code=?",
              (qty,now(),line["code"]))


def issue(c, o, d):
    d["deducted"]={}
    unknown = []
    for i, line in enumerate(o["lines"]):
        qty = batch_qty(o,d,i) - d["accepted"][i]
        if qty <= 0:
            continue
        ps = products(c, code=line["code"])
        need(ps, f"{line['name']} 已停用，请核对")
        p = ps[0]
        stock = balance(c, p)
        if stock["qty"] is None:
            unknown.append(p["name"])
            continue
        d["deducted"][str(i)]=unit_key(p)
        amount = in_units({**line, "qty": qty}, p)
        need(amount is not None, p["name"] + " 的库存单位与订单不一致，请核实")
        need(
            stock["qty"] + 1e-8 >= amount,
            p["name"] + " 库存不足，请调货并更新库存后再出库",
        )
        c.execute(
            "UPDATE availability SET qty=max(0,qty-?),rev=rev+1,updated=? WHERE code=?",
            (amount, now(), p["code"]),
        )
    return unknown


@router.post("/api/dispatch")
def dispatch(b: Move, user=Depends(accounts.current)):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        o = with_legacy(visible_order(c, b.id, user))
        need(o["version"] == b.version, "进度已更新，请刷新", 409)
        need(o["status"] == "已确认", "请先确认订单")
        d = o.get("delivery") or dict(
            state="待排班", history=[], accepted=[0] * len(o["lines"]), issued=False
        )
        dest = STEPS[d["state"]].get(b.action)
        need(dest, "不允许跳过配送步骤")
        t = o.get("transfer")
        stamp = now()
        event = dict(action=b.action, at=stamp, actor=user["name"], note=b.note)
        if b.action in ("安排配送","安排再配送","重新安排","备货完成"):
            if b.action in ("安排配送","安排再配送","重新安排"):
                date=plan_time(b.date,True)
                if b.action=="安排再配送":
                    need(t and t["state"]=="待配送", "请先到仓并联系客户，确认再配送")
                    need(date>=d["firstDate"],"再配送时间不能早于首批")
                    d["second"]=True
                if d.get("second"):
                    need(date>=d["firstDate"],"请核对再配送时间")
                    d["returnDate"]=date
                else:
                    o["date"]=date
            hits,token=conflicts(c,{**o,"delivery":d},user)
            if hits and o.get("overlap")!=token:
                need(token==b.overlap and not any("请联系管理员核查" in h for h in hits),"同日菜单与阳光订单重合，请核实后确认独立需求")
                event["note"]+=" · 已核对独立需求"
            o["overlap"]=token
        if b.action in ("安排配送", "安排再配送", "重新安排"):
            need(
                b.point and b.driver and b.crew > 0, "请填写地点、配送负责人及卸货人数"
            )

            planned=d.get("returnDate") or o["date"]
            o["point"] = b.point
            day, slot = _parse_day_slot(planned)
            d.update(driver=b.driver, loader=b.loader, crew=b.crew)
            event["note"] = (
                f"{planned} · {b.point} · {b.driver} · 装车 {b.loader} 人 · 卸货 {b.crew} 人 "
                + b.note
            )
            if user["role"] == "admin":
                current=c.execute("SELECT crew FROM ops_crew WHERE date=? AND point=? AND slot=?",(day,b.point,slot)).fetchone()
                need(not current or current[0] in (0,b.crew),"同一时段已排班，请先在卸货排班核对人数",409)
                c.execute(
                    "INSERT OR REPLACE INTO ops_crew(date,point,slot,crew) VALUES(?,?,?,?)",
                    (day, b.point, slot, b.crew),
                )
        elif b.action == "备货完成":
            need(
                first_batch(o,d) or not t or t["state"] not in ("调货中", "待跟进"),
                "请先完成调货到仓和客户跟进",
            )
            if not d["issued"]:
                unknown = issue(c, o, d)
                if unknown:
                    event["note"] += (
                        f" · {len(unknown)} 项未登记库存，按实物复核出库"
                    )
            d.update(issued=True, departed=stamp)
            if t and t["state"] == "待配送" and not first_batch(o,d):
                t.update(state="配送中", remind="")
        elif b.action == "登记异常":
            need(b.note, "请说明异常和跟进安排")
            # In-transit goods stay issued. Do not decrement a second time on redispatch.
            event["note"]+=" · 原货保留在途" if d["issued"] else ""
        else:
            need(b.receiver and b.receipt, "请登记验收人及签收单号或验收凭据")
            need(len(b.actual) == len(o["lines"]), "请逐项核对本次实收")
            totals = []
            for i,(old, actual, line) in enumerate(zip(d["accepted"], b.actual, o["lines"])):
                need(
                    0 <= actual and old + actual <= batch_qty(o,d,i) + 1e-8,
                    "实收数不能超过待收数",
                )
                totals.append(round(old + actual, 8))
            complete = all(
                abs(v - batch_qty(o,d,i)) < 1e-8 for i,v in enumerate(totals)
            )
            need(
                complete == (dest == "已签收"),
                "有缺口请登记短缺或拒收，全部收齐才可签收",
            )
            if not d.get("issued"):
                unknown = issue(c, o, d)
                if unknown:
                    event["note"] += f" · {len(unknown)} 项未登记库存，按实物复核出库"
                d.update(issued=True, departed=d.get("departed") or stamp)
            event.update(actual=b.actual, receiver=b.receiver, receipt=b.receipt)
            d.update(accepted=totals)
            if complete and first_batch(o,d):
                dest="待再配送"
                d.update(firstDate=o["date"],firstSigned=stamp,issued=False)
                event["note"]+=" · 首批签收，待再配送 "+t["item"]
                for key in ("departed","arrived"):
                    d.pop(key,None)
            elif complete:
                d.update(signed=stamp, receiver=b.receiver, receipt=b.receipt)
                if t and t["state"] in ("待配送", "配送中"):
                    t.update(
                        state="已签收",
                        remind="",
                        note=t["note"] + f"\n{stamp} {b.receiver} 签收 {b.receipt}",
                    )
            else:
                need(b.note, "请记录退补原因及后续安排")
                need(b.disposition in ("原货续送","退回可用库存","报损补货"),"请选择差额货物的处理方式")
                event["note"]+=" · "+b.disposition
                if b.disposition=="退回可用库存":
                    need(user["role"]=="admin","可用库存回库需管理员核验",403)
                    for i,line in enumerate(o["lines"]):
                        remaining=batch_qty(o,d,i)-totals[i]
                        if remaining<=0 or str(i) not in d.get("deducted",{}): continue
                        ps=products(c,code=line["code"])
                        need(ps and unit_key(ps[0])==d["deducted"][str(i)] and balance(c,ps[0])["qty"] is not None,"商品规格或库存变更，请先人工核实")
                        amount=in_units({**line,"qty":remaining},ps[0])
                        need(amount is not None,"库存单位待核实")
                        c.execute("UPDATE availability SET qty=qty+?,rev=rev+1,updated=? WHERE code=?",(amount,stamp,line["code"]))
                d.update(issued=b.disposition=="原货续送")
        d["state"] = dest
        d["history"].append(event)
        o.update(version=o["version"] + 1, delivery=d)
        c.execute(
            "UPDATE orders SET version=?,doc=? WHERE id=?",
            (o["version"], json.dumps(o, ensure_ascii=False), o["id"]),
        )
        accounts.log(c, b.action, b.id)
        return o


@router.get("/api/followups")
def followups(user=Depends(accounts.current)):
    out = []
    with db() as c:
        for (doc,) in c.execute(
            "SELECT doc FROM orders WHERE json_extract(doc,'$.transfer.state') IN ('调货中','待跟进','待配送')"
        ):
            o = json.loads(doc)
            if not visible(o, user):
                continue
            t = o["transfer"]
            try:
                due = datetime.fromisoformat(t["remind"]).astimezone(CN)
            except (ValueError, TypeError, KeyError):
                if t["state"] != "待跟进":
                    continue
                due = datetime.now(CN)
            overdue = int((datetime.now(CN) - due).total_seconds() // 60)
            out.append(
                dict(
                    id=o["id"],
                    customer=o["customer"],
                    item=t["item"],
                    owner=t["owner"],
                    overdue=overdue,
                    escalated=overdue >= 60,
                    due=due.isoformat(),
                )
            )
    return sorted(out, key=lambda x: x["due"])


class ServiceRequest(Request):
    id: str
    version: int
    action: str
    text: str = Field(min_length=1,max_length=500)


@router.post("/api/service")
def service(b: ServiceRequest, user=Depends(accounts.current)):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        o=with_legacy(visible_order(c,b.id,user))
        need(o["version"]==b.version,"订单已更新，请刷新",409)
        need((o.get("delivery") or {}).get("state")=="已签收","在途问题请进入配送单处理")
        flow=o.get("flow") or {"events":[]}
        prev=flow.get("state")
        dest={"登记售后":"待处理","开始处理":"处理中","结案":"已结案"}.get(b.action)
        need(dest and b.action in {"待处理":["开始处理","结案"],"处理中":["结案"]}.get(prev,["登记售后"]),"请按顺序处理售后")
        flow["events"].append(dict(action=b.action,text=b.text,actor=user["name"],at=now()))
        flow.update(state=dest,owner=user["name"])
        o.update(version=b.version+1,flow=flow)
        c.execute("UPDATE orders SET version=?,doc=? WHERE id=?",(o["version"],json.dumps(o,ensure_ascii=False),b.id))
        accounts.log(c,b.action,b.id)
        return o
