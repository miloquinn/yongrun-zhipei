"""Operations planning: unloading crew scheduling and pork cut yield estimation."""

import json
import os
import re
from datetime import datetime, timedelta
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from .accounts import admin, current
from .catalog import db

router = APIRouter()

# Sheet1 F/I. Purchase quotes are synthetic and independent of allocation factors.
CUTS = [
    ("前腿", 16.5, 1, 14.8), ("小排", 6.25, 1.4, 21.8),
    ("大排", 8.75, 1.1, 17.6), ("汤骨", 8.75, .8, 11.8),
    ("后腿", 22, 1, 14.2), ("五花肉", 14, 1, 17.8),
    ("籽排", 3.75, 2, 28.8), ("扇子骨", 1.25, .9, 12.8),
    ("精肉", 4, 1.15, 18.6), ("小里脊", 1.25, 1.27, 19.8),
    ("肥肉", 3, .35, 5.8), ("猪爪", 2.5, 1.2, 18.8),
    ("碎肉", 3, .1, 6.8),
]
DEFAULT_PORK_RATES = [(n, r) for n, r, _, _ in CUTS]
ALIASES = {"五花": "五花肉", "猪蹄": "猪爪", "猪脚": "猪爪", "仔排": "籽排",
           "子排": "籽排", "扇骨": "扇子骨", "猪瘦肉": "精肉", "猪肉末": "碎肉"}
OTHER = re.compile("牛|羊|鸡|鸭|鱼|虾|鹅|兔|素肉|火腿|香肠|腊肉|午餐肉|调味|罐头|酱料|肉松|肉丸|肉包|排骨味")
CARCASS_WHOLE_JIN = 160.0
KG_PER_PROCESSOR = 300
_ready_ops_dbs: set[str] = set()

_DATE_RE = re.compile(r"^\s*(\d{4}-\d{1,2}-\d{1,2})(?:\s+(\d{1,2}:\d{2}))?")
_WEIGHT_MULT_RE = re.compile(
    r"(\d+(?:\.\d+)?)\s*(公斤|千克|kg|斤|克|g)\s*(?:[×*xX]\s*(\d+(?:\.\d+)?))?",
    re.I,
)
_MULT_WEIGHT_RE = re.compile(
    r"(\d+(?:\.\d+)?)\s*[×*xX]\s*(\d+(?:\.\d+)?)\s*(公斤|千克|kg|斤|克|g)",
    re.I,
)
_PORK_HINT_RE = re.compile(r"(猪|肉|排|骨|蹄|肘|里脊|梅花|五花|前腿|后腿)")


class Base(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)


class CrewUpdate(Base):
    date: str = Field(min_length=1, max_length=32)
    point: str = Field(min_length=1, max_length=120)
    slot: str = Field(default="待定", max_length=32)
    crew: int = Field(ge=0, le=1000)


class PorkItemIn(Base):
    name: str = Field(min_length=1, max_length=40)
    stock: float = Field(default=0.0, ge=0, le=10000000)
    arrival: float = Field(default=0.0, ge=0, le=10000000)
    rate: float = Field(default=0.0, ge=0, le=100)


    price: float | None = Field(default=None, gt=0, le=100000)
    factor: float | None = Field(default=None, ge=0, le=100)


class Standard(Base):
    whole: float = Field(gt=0, le=100000)
    pork: list[PorkItemIn] = Field(min_length=13, max_length=13)


def reference():
    return {"whole": 11.8, "pork": [
        dict(name=n, rate=r, factor=f, price=v) for n, r, f, v in CUTS
    ]}


def standard(c):
    row = c.execute("SELECT doc FROM ops_cut_standard WHERE id=1").fetchone()
    return json.loads(row[0]) if row else reference()


@router.post("/api/pork-standard")
def set_standard(body: Standard, _user: dict = Depends(admin)):
    if ([i.name for i in body.pork] != [x[0] for x in CUTS]
            or any(i.price is None or i.factor is None for i in body.pork)
            or not 0 < sum(i.rate for i in body.pork) <= 100.00000001):
        raise HTTPException(400, "请核对 13 个部位、单价和比例，合计应大于 0 且不超过 100%")
    init_ops()
    with db() as c:
        c.execute("INSERT OR REPLACE INTO ops_cut_standard VALUES(1,?)",
                  (json.dumps(body.model_dump(exclude={"pork": {"__all__": {"stock", "arrival"}}}), ensure_ascii=False),))
    return {"ok": True}


class PorkUpdate(Base):
    whole: float | None = Field(default=None, gt=0, le=100000)
    manual: bool = True
    workers: int | None = Field(None,ge=0,le=100000)

    day: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    heads: float = Field(default=0, ge=0, le=100000)
    pork: list[PorkItemIn] = Field(default_factory=list)


def init_ops():
    path = str(os.getenv("ORDER_DB", ""))
    if path and path != ":memory:" and path in _ready_ops_dbs:
        return
    with db() as c:
        c.executescript(
            """
            CREATE TABLE IF NOT EXISTS ops_cut_standard(id INTEGER PRIMARY KEY, doc TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS ops_crew(
                date TEXT NOT NULL,
                point TEXT NOT NULL,
                slot TEXT NOT NULL,
                crew INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (date, point, slot)
            );
            CREATE TABLE IF NOT EXISTS ops_pork(
                day TEXT PRIMARY KEY,
                heads INTEGER NOT NULL DEFAULT 0,
                pork TEXT NOT NULL DEFAULT '[]'
            );
            """
        )
    if path and path != ":memory:":
        _ready_ops_dbs.add(path)


def _parse_day_slot(raw_date: str) -> tuple[str, str]:
    s = (raw_date or "").strip()
    m = _DATE_RE.match(s)
    if not m:
        return (s or "待定", "待定")
    y, mo, d = (int(x) for x in m.group(1).split("-"))
    day = f"{y:04d}-{mo:02d}-{d:02d}"
    if m.group(2):
        hh, mm = (int(x) for x in m.group(2).split(":"))
        slot = f"{hh:02d}:{mm:02d}"
    else:
        slot = "待定"
    return day, slot


def first_batch(o,d):
    return (o.get("transfer") or {}).get("deferred") is not None and not d.get("second")


def batch_qty(o,d,i):
    qty = o["lines"][i]["qty"]
    if first_batch(o,d) and o["transfer"]["deferred"]==i:
        qty-=o["transfer"]["needed"]
    return round(qty,8)



def scheduled_lines(o):
    """Only goods still due on this trip count toward demand and unloading."""
    d = o.get("delivery") or {}
    if d.get("state") in ("待再配送", "已签收"):
        return
    if not d and not first_batch(o, d):
        # Keep missing weights on legacy orders visible until dispatch.
        yield from o.get("lines") or []
        return
    accepted = d.get("accepted")
    for i, line in enumerate(o["lines"]):
        qty = round(batch_qty(o, d, i) - (accepted[i] if accepted else 0), 8)
        if qty > 0:
            yield {**line, "qty": qty}


def _unit_to_kg(unit: str) -> float | None:
    u = (unit or "").strip().lower()
    if u in ("kg", "公斤", "千克"):
        return 1.0
    if u == "斤":
        return 0.5
    if u in ("g", "克"):
        return 0.001
    return None


def _spec_to_kg(spec: str, unit: str = "") -> float | None:
    s = (spec or "").strip()
    if not s:
        return None
    s = re.sub(r"\s+", "", s).replace("／", "/")
    pair = re.fullmatch(r"(\d+(?:\.\d+)?)(公斤|千克|kg|斤|克|g)(?:/?([袋包盒瓶罐支杯桶]))?[×*xX](\d+)([袋包盒瓶罐支杯桶])?(?:/?([箱件筐]))?",s,re.I)
    if pair:
        val,u,before,n,after,out=pair.groups()
        if before and after and before!=after or not int(n):return None
        inner=before or after
        each=float(val)*_unit_to_kg(u)
        if unit in ("袋","包","盒","瓶","罐","支","杯","桶"):return each if inner in (None,unit) else None
        if not unit or unit in ("箱","件","筐") and out in (None,unit):return each*int(n)
        return None
    if re.search(r"/[袋包盒瓶罐支杯桶]", s) and unit in ("箱", "件", "筐"):
        return None
    if len(re.findall(r"[×*xX]",s)) > 1:
        return None
    m2 = _MULT_WEIGHT_RE.search(s)
    if m2:
        mult = float(m2.group(1))
        val = float(m2.group(2))
        factor = _unit_to_kg(m2.group(3))
        if factor is not None and mult > 0 and val > 0:
            return mult * val * factor
    m1 = _WEIGHT_MULT_RE.search(s)
    if m1:
        val = float(m1.group(1))
        factor = _unit_to_kg(m1.group(2))
        mult = float(m1.group(3)) if m1.group(3) else 1.0
        if factor is not None and mult > 0 and val > 0:
            return val * factor * mult
    return None


def _line_weight_kg(line: dict) -> float | None:
    qty = float(line.get("qty") or 0)
    if qty <= 0:
        return None
    factor = _unit_to_kg(line.get("unit", ""))
    if factor is not None:
        return qty * factor
    per_pkg = _spec_to_kg(line.get("spec", ""), (line.get("unit") or "").strip())
    if per_pkg is not None and per_pkg > 0:
        return qty * per_pkg
    return None


def _match_pork_cut(name: str) -> str | None:
    n = (name or "").strip()
    if not n:
        return None
    if OTHER.search(n) or re.search("腿[棒筒]?骨|腿排|脚姜|猪爪姜|红烧|卤制|熟食|调理|肉馅饼|肉粽|酱猪|卤猪", n):
        return None
    hits = {cut for cut, _ in DEFAULT_PORK_RATES if cut in n}
    hits.update(cut for alias, cut in ALIASES.items() if alias in n)
    return hits.pop() if len(hits) == 1 else None


def _default_day(orders: list[dict]) -> str:
    confirmed_days = []
    for o in orders:
        if o.get("status") != "已确认":
            continue
        day, _ = _parse_day_slot(o.get("date", ""))
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", day):
            confirmed_days.append(day)
    if confirmed_days:
        return min(confirmed_days)
    return (datetime.now().astimezone() + timedelta(days=1)).strftime("%Y-%m-%d")


@router.get("/api/ops")
def get_ops(
    day: str | None = Query(default=None),
    user: dict = Depends(current),
):
    init_ops()
    if day is not None and day.strip():
        day = day.strip()
        try:
            datetime.strptime(day, "%Y-%m-%d")
        except ValueError as e:
            raise HTTPException(400, "日期格式须为 YYYY-MM-DD") from e
    else:
        day = None

    is_admin = user.get("role") == "admin"
    uid = user.get("id")

    with db() as c:
        if is_admin:
            rows = c.execute("SELECT doc FROM orders ORDER BY rowid DESC").fetchall()
            all_orders = [json.loads(r[0]) for r in rows]
            crew_map = {
                (r[0], r[1], r[2]): int(r[3])
                for r in c.execute("SELECT date, point, slot, crew FROM ops_crew")
            }
            target_day = day or _default_day(all_orders)
            config = standard(c)
            pork_row = c.execute(
                "SELECT heads, pork FROM ops_pork WHERE day=?", (target_day,)
            ).fetchone()
            visible_orders = all_orders
        else:
            rows = c.execute(
                "SELECT doc FROM orders WHERE json_extract(doc,'$.assignee')=? ORDER BY rowid DESC",
                (uid,),
            ).fetchall()
            visible_orders = [json.loads(r[0]) for r in rows]
            all_orders = visible_orders
            crew_map = {}
            target_day = day or _default_day(visible_orders)
            config = None
            pork_row = None

    groups: dict[tuple[str, str, str], dict] = {}
    for o in visible_orders:
        if o.get("status") == "草稿":
            continue
        scheduled = list(scheduled_lines(o))
        if not scheduled:
            continue
        point = (o.get("point") or o.get("customer") or "").strip() or "未知客户"
        o_day, slot = _parse_day_slot((o.get("delivery") or {}).get("returnDate") or o.get("date", ""))
        key = (o_day, point, slot)
        g = groups.setdefault(
            key,
            {
                "date": o_day,
                "point": point,
                "slot": slot,
                "kg": 0.0,
                "missing": 0,
                "needed": 0,
                "crew": crew_map.get(key, 0) if is_admin else 0,
                "ids": [],
            },
        )
        oid = o.get("id", "")
        if oid and oid not in g["ids"]:
            g["ids"].append(oid)
        for line in scheduled:
            w = _line_weight_kg(line)
            if w is None:
                g["missing"] += 1
            else:
                g["kg"] += w

    unloading = []
    for g in groups.values():
        kg = round(g["kg"], 3)
        g["kg"] = kg
        # No weight-based unloading rule. Keep the legacy numeric field for older clients.
        unloading.append(g)

    unloading.sort(
        key=lambda x: (x["date"], x["slot"] == "待定", x["slot"], x["point"])
    )

    if not is_admin:
        return {
            "unloading": unloading,
            "pork": [],
            "heads": 0,
            "day": target_day,
            "unmapped": 0,
        }

    needs = {name: 0.0 for name, _ in DEFAULT_PORK_RATES}
    issues, sources = [], []
    confirmed = pending = 0
    for o in all_orders:
        if _parse_day_slot(o.get("date", ""))[0] != target_day:
            continue
        if o.get("status") != "已确认":
            pending += int(o.get("status") == "待审核")
            continue
        confirmed += 1
        for line in o.get("lines") or []:
            name = (line.get("name") or "").strip()
            cut = _match_pork_cut(name)
            if cut is None and (not _PORK_HINT_RE.search(name) or OTHER.search(name)):
                continue
            weight = _line_weight_kg(line)
            entry = dict(customer=o.get("customer", ""), name=name, cut=cut,
                         unit=line.get("unit"), qty=line.get("qty"))
            if not cut or weight is None:
                issues.append(entry)
                continue
            needs[cut] += weight * 2
            sources.append(dict(entry, jin=round(weight * 2, 3)))

    saved = {i["name"]: i for i in json.loads(pork_row[1])} if pork_row else {}
    if "五花" in saved:
        saved["五花肉"] = saved.pop("五花")
    legacy = bool(saved and len(saved) < len(CUTS))
    pork_list = []
    for default in config["pork"]:
        n = default["name"]
        item = saved.get(n, {})
        pork_list.append(dict(default, need=round(needs[n], 3),
                              stock=item.get("stock", 0), arrival=item.get("arrival", 0),
                              rate=default["rate"] if legacy else item.get("rate", default["rate"]),
                              price=item.get("price", default["price"]),
                              factor=item.get("factor", default["factor"])))
    raw_heads = float(pork_row[0]) if pork_row else 0.0
    heads_val = int(raw_heads) if raw_heads.is_integer() else round(raw_heads * 2) / 2
    return {
        "unloading": unloading, "pork": pork_list, "day": target_day,
        "workers": saved.get("前腿",{}).get("workers"), "kgPerProcessor":KG_PER_PROCESSOR,
        "heads": heads_val, "saved": bool(pork_row),
        "manual": saved.get("前腿", {}).get("manual", True), "legacy": legacy, "standard": config, "reference": reference(),
        "whole": pork_list and saved.get("前腿", {}).get("whole", config["whole"]),
        "unmapped": len(issues), "issues": issues, "sources": sources,
        "confirmed": confirmed, "pending": pending,
    }


@router.post("/api/crew")
def save_crew(body: CrewUpdate, _user: dict = Depends(admin)):
    init_ops()
    date = body.date.strip()
    point = body.point.strip()
    slot = body.slot.strip() or "待定"
    if not date or not point:
        raise HTTPException(400, "请填写日期和卸货点")
    with db() as c:
        c.execute(
            "INSERT OR REPLACE INTO ops_crew(date, point, slot, crew) VALUES(?,?,?,?)",
            (date, point, slot, body.crew),
        )
    return {"ok": True, "date": date, "point": point, "slot": slot, "crew": body.crew}


@router.post("/api/pork")
def save_pork(body: PorkUpdate, _user: dict = Depends(admin)):
    init_ops()
    try:
        datetime.strptime(body.day, "%Y-%m-%d")
    except ValueError as e:
        raise HTTPException(400, "日期格式须为 YYYY-MM-DD") from e

    if abs(body.heads * 2 - round(body.heads * 2)) > 1e-6:
        raise HTTPException(400, "采购头数须按半头（0.5）递增")
    heads_val = round(body.heads * 2) / 2
    heads_store = int(heads_val) if heads_val.is_integer() else heads_val
    by_name = {("五花肉" if i.name == "五花" else i.name): i for i in body.pork}
    with db() as c:
        config = standard(c)
        normalized = []
        for default in config["pork"]:
            name = default["name"]
            item = by_name.get(name)
            normalized.append(dict(
                default, manual=body.manual, workers=body.workers, whole=body.whole or config["whole"],
                rate=item.rate if item else default["rate"],
                stock=item.stock if item else 0, arrival=item.arrival if item else 0,
                price=item.price if item and item.price else default["price"],
                factor=item.factor if item and item.factor is not None else default["factor"],
            ))
        if sum(x["rate"] for x in normalized) > 100.00000001:
            raise HTTPException(400, "总出成比例不可超过100%")
        c.execute(
            "INSERT OR REPLACE INTO ops_pork(day, heads, pork) VALUES(?,?,?)",
            (body.day, heads_store, json.dumps(normalized, ensure_ascii=False)),
        )
    return {"ok": True, "day": body.day, "heads": heads_store, "pork": normalized}
