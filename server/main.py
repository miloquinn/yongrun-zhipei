import io, json, re, hashlib, zipfile, os
from datetime import datetime, timedelta
from fastapi import Form, FastAPI, HTTPException, UploadFile, Response
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import TypeAdapter, BaseModel, Field, ConfigDict
from typing import Literal
from openpyxl import Workbook, load_workbook
from .extract import extract
from .vision import read_sheet
from .directory import router, index_goods
from .catalog import ROOT, db, init, products

from . import accounts
from .privacy import alias, redact

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(GZipMiddleware, minimum_size=500)
app.middleware("http")(accounts.guard)
app.include_router(accounts.router)
init()
accounts.init_accounts()
from . import chat

chat.init_chat()
app.include_router(chat.router)
index_goods()
app.include_router(router)
from . import operations, menu, fulfil, ledger, analytics

fulfil.init()
app.include_router(fulfil.router)

operations.init_ops()
app.include_router(operations.router)
app.include_router(menu.router)
app.include_router(analytics.router)


class Base(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)


class Line(Base):
    raw: str
    name: str
    spec: str = ""
    code: str = ""
    unit: str = ""
    note: str = ""
    qty: float = Field(default=0, ge=0)
    resolved: bool = False
    doubt: str = Field(default="", max_length=200)  # 推荐商品的存疑原因，人工核对后清空
    charge: ledger.Charge | None = None


class Transfer(Base):
    deferred: int | None = Field(None,ge=0)
    item: str
    needed: float = Field(gt=0)
    received: float = Field(ge=0)
    location: str
    owner: str
    state: Literal["调货中", "待跟进", "待配送", "配送中", "已签收", "已取消"]
    arrived: str = ""
    remind: str = ""
    note: str = ""


class Order(Base):
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,90}$")
    customer: str
    date: str
    source: str
    status: Literal["草稿", "待审核", "已确认"]
    assignee: int | None = None
    version: int = 0
    lines: list[Line]
    transfer: Transfer | None = None
    point: str | None = Field(default=None, max_length=120)
    delivery: dict | None = None
    original: list[dict[str,str]] = Field(default_factory=list)
    serial: str = ""
    flow: dict | None = None
    receipts: dict | None = None
    overlap: str | None = None


def check(ok, message, status=400):
    if not ok:
        raise HTTPException(status, message)


@app.post("/api/review")
def review_order(order: Order):
    from .review import review

    return review(order)


@app.get("/api/products")
def search(q: str = "", recommend: bool = False):
    with db() as c:
        if recommend and q.strip():
            from .matching import lookup

            return lookup(c, q, wait=True)
        return products(c, q)


@app.get("/api/products/{code}")
def product(code: str):
    with db() as c:
        items = products(c, code=code)
        check(items, "商品不存在或已停用", 404)
        return items[0]


def find_line(c, raw, name, qty, unit, note="", spec=""):
    matches = c.execute(
        "SELECT doc FROM goods WHERE name=? AND active=1 LIMIT 3", (name,)
    ).fetchall()
    p = json.loads(matches[0][0]) if len(matches) == 1 else {}
    if (
        name in ("酸奶", "肉", "猪肉", "水果", "苹果")
        or (spec and spec != p.get("spec"))
        or unit != p.get("unit")
    ):
        p = {}
    return Line(
        raw=raw,
        name=name,
        qty=qty,
        unit=unit,
        note=note,
        spec=spec or p.get("spec", ""),
        code=p.get("code", ""),
    )


def number(s):
    if not s:
        return 0
    digits = "零一二三四五六七八九"
    if "十" in s:
        a, b = s.split("十", 1)
        return number(a or "一") * 10 + number(b)
    return digits.index(s) if len(s) == 1 and s in digits else float(s)


@app.post("/api/vision")
def vision(file: UploadFile, approved: bool = False, model: str = "glm-5.3-flashx"):
    check(approved, "请确认图片已获得外部识别许可", 403)
    image = file.file.read(12_000_001)
    check(len(image) <= 12_000_000, "图片不能超过 12 MB")
    result = read_sheet(image, model)
    groups = []
    with db() as c:
        for g in result.groups:
            lines = [
                find_line(c, x.raw, x.name or "待辨认", x.qty, x.unit, x.note, x.spec)
                for x in g.items
            ]
            if lines:
                groups.append(dict(date=g.date, lines=lines))
    return dict(groups=groups, crossed=result.crossed)


class VoiceParseBody(Base):
    text: str = Field(min_length=1, max_length=12000)
    model: str = "glm-5.3-flashx"


@app.post("/api/voice")
def voice_transcribe(file: UploadFile):
    from .voice import transcribe_audio

    data = file.file.read(25_000_001)
    return transcribe_audio(data, file.filename or "recording.webm")


@app.post("/api/voice/parse")
def voice_parse(body: VoiceParseBody):
    from .voice import extract_voice_order

    res = extract_voice_order(body.text, body.model)
    if res["lines"]:
        with db() as c:
            lines = [
                find_line(c, x["raw"], x["name"], x["qty"], x["unit"], x["note"], x["spec"])
                for x in res["lines"]
            ]
    else:
        lines = parse({"text": body.text, "model": body.model})
    return {"customer": res.get("customer", ""), "date": res.get("date", ""), "lines": lines}


UNITS = "公斤|千克|kg|斤|箱|桶|杯|瓶|个|袋|包|盒|份|克|g|件|板|颗|只"


@app.post("/api/parse")
def parse(body: dict):
    text = str(body.get("text", "")).strip()
    check(0 < len(text) <= 20000, "请输入订单内容")
    lines = []
    extracted = extract(text, body.get("model", ""))
    with db() as c:
        if extracted:
            return [
                find_line(c, x.raw, x.name, x.qty, x.unit, x.note, x.spec)
                for x in extracted
            ]
        for raw in re.split("[，,；;、。\\n]+", text):
            raw = raw.strip()
            if not raw:
                continue
            # 「其中5斤不要切」是上一项的加工要求，其中的数量不是订货量
            amount = re.search(r"\d\s*(?:%s)" % UNITS, raw, re.I)
            process = re.search("切|去|剁|绞|留|整块|小块|大块", raw)
            if lines and (
                re.match("其中|备注|要求", raw)
                or (re.match("其余|剩余|剩下", raw) and (process or not amount))
                or (re.match("不要|不切", raw) and not amount)
                or re.fullmatch("切成?[大小中细]?[丝丁片块碎段条末]", raw)
            ):
                last = lines[-1]
                last.raw += "，" + raw
                last.note = "，".join(filter(None, [last.note, raw]))
                continue
            # 数量之前的括号要求只摘出内容，数量之后的要求整段作为备注
            early = re.match(r"^([^\d（(]+)[（(]((?:其中|备注|要求)[^）)]*)[）)](.*)$", raw)
            order, note = (early[1] + early[3], early[2]) if early else (raw, "")
            extra = re.search(r"(?<=\S)\s*[（(]?(?:其中|其余|剩余|剩下|备注|要求)", order)
            if extra and re.search(r"\d\s*(?:%s)" % UNITS, order[: extra.start()], re.I):
                note = "，".join(filter(None, [note, order[extra.start() :].strip(" （()）")]))
                order = order[: extra.start()]
            tokens = list(
                re.finditer(
                    r"(\d+(?:\.\d+)?|[零一二两三四五六七八九十]{1,3})\s*(%s)" % UNITS,
                    order,
                    re.I,
                )
            )
            m = tokens[-1] if tokens else None
            try:
                qty = number(m[1].replace("两", "二")) if m else 0
            except ValueError:
                qty = 0
            spec = ""
            name = raw
            if m:
                name = order[: tokens[0].start()].strip()
                tail = order[m.end() :].strip()
                if name:
                    note = "，".join(filter(None, [tail, note]))
                else:
                    name = tail
                if len(tokens) > 1:
                    spec = order[tokens[0].start() : m.start()].strip(" /×*")
                    if order[m.start() - 1] in "×*" or len(tokens) > 2:
                        qty = 0
            name = re.sub(
                "^(?:请|帮我|明天|需要|再来|要|来|送|订|加|一下|早上|早送|\\s)+",
                "",
                name,
            )
            lines.append(
                find_line(c, raw, name or raw, qty, m[2] if m else "", note, spec)
            )
    return lines


def insert(c, o):
    o.version += 1
    c.execute(
        "INSERT OR REPLACE INTO orders VALUES(?,?,?)",
        (o.id, o.version, o.model_dump_json()),
    )
    return o


@app.get("/api/orders")
def orders():
    user = accounts.current()
    with db() as c:
        return [
            fulfil.with_legacy(json.loads(x[0]))
            for x in c.execute(
                "SELECT doc FROM orders "
                + (
                    ""
                    if user["role"] == "admin"
                    else "WHERE json_extract(doc,'$.assignee')=? "
                )
                + "ORDER BY rowid DESC",
                () if user["role"] == "admin" else (user["id"],),
            )
        ]


@app.get("/api/checks")
def checks():
    user = accounts.current()
    with db() as c:
        rows = c.execute(
            "SELECT doc FROM orders WHERE json_extract(doc,'$.status')<>'已确认'"
            + ("" if user["role"] == "admin" else " AND json_extract(doc,'$.assignee')=?"),
            () if user["role"] == "admin" else (user["id"],),
        ).fetchall()
        parsed = [Order.model_validate_json(doc) for (doc,) in rows]
        goods_map = ledger.load_goods_map(
            c, [l.code for o in parsed for l in o.lines if l.code]
        )
        result = {}
        for o in parsed:
            try:
                found = ledger.order_check(c, o, goods_map=goods_map)
            except HTTPException as e:  # 单张坏数据不影响其他订单
                found = dict(lines=[], general=[str(e.detail)], warn="")
            result[o.id] = dict(version=o.version, **found)
        return result


@app.post("/api/reconcile")
def reconcile(o: Order):
    with db() as c:
        prior = Order.model_validate(fulfil.visible_order(c,o.id,accounts.current()))
        check(o.version == prior.version,"订单已更新，请刷新",409)
        if prior.status=="已确认":
            return prior.receipts
        ledger.preserve(o, prior)
        return ledger.checkbook(c,o)


@app.post("/api/orders")
def save(o: Order, price_review: str | None = None):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        row = c.execute("SELECT version,doc FROM orders WHERE id=?", (o.id,)).fetchone()
        user = accounts.current()
        assigned = json.loads(row[1]).get("assignee") if row else user["id"]
        accounts.require(user["role"] == "admin" or assigned == user["id"])
        if not row and user["role"] == "admin" and o.assignee is not None:
            check(
                c.execute(
                    "SELECT 1 FROM staff WHERE id=? AND active", (o.assignee,)
                ).fetchone(),
                "请选择在职员工",
            )
            assigned = o.assignee
        o.assignee = assigned
        check(
            o.version == (row[0] if row else 0), "订单已被更新，请刷新后重新核对", 409
        )
        old = Order.model_validate_json(row[1]) if row else None
        if price_review is not None:
            check(old and old.original and price_review, "请选择阳光待审核单")
            preview = ledger.order_check(c, old)
            check(preview.get("priceReview") == price_review, "价差已变化，请刷新后重新核价", 409)
            o = old.model_copy(deep=True)
            for entry in preview["lines"]:
                o.lines[entry["i"]].charge = ledger.Charge(why="按平台单价")
            for line in o.lines:
                line.resolved = True
            o.status = "已确认"
        o.delivery = old.delivery if old else None
        ledger.preserve(o,old)
        goods_map = ledger.load_goods_map(c, [l.code for l in o.lines if l.code])
        if o.original and old.status != "已确认":
            for line in o.lines:
                if line.charge:
                    line.charge.checked = ""
            receipt = ledger.checkbook(
                c, o, confirm=o.status == "已确认", user=user, stamp=True, goods_map=goods_map
            )  # 校验金额格式，并记下本次核准依据
            if o.status == "已确认":
                o.receipts = receipt
        if old and old.id.startswith("yg-"):
            o.source=old.source
        if old and old.status == "已确认":
            o.point = old.point
            o.overlap = old.overlap
            o.source = old.source
        if not old or old.status != "已确认":
            for line in o.lines:
                if line.resolved:
                    line.doubt = ""
        if not row and o.source == "菜单" and o.status == "草稿":
            menu.match_draft(c, o.lines)
        if old and old.status == "已确认":
            check(
                o.status == "已确认"
                and old.lines == o.lines
                and old.customer == o.customer
                and old.date == o.date,
                "已确认订单不可直接覆盖明细",
            )
        elif o.status == "已确认":
            check(o.customer.strip() and o.lines, "请补充客户与商品")
            fulfil.validate_confirmation(c, o, user)
            for line in o.lines:
                valid = goods_map.get(line.code)
                check(
                    line.resolved
                    and line.qty > 0
                    and line.unit.strip()
                    and valid
                    and valid["name"] == line.name.strip(),
                    "请逐行核对有效商品、数量和单位",
                )
        t = o.transfer
        prev = old.transfer if old else None
        if o.delivery and o.delivery["state"] in ("配送中", "待验收", "已签收"):
            check(t == prev, "出库配送后请在配送单中登记验收或异常")
        if t and t.state in ("配送中", "已签收"):
            check(prev and t.state == prev.state, "请从配送单统一出库和签收")
        if prev:
            check(t and t.deferred==prev.deferred,"不能更改已有调货的配送批次")
        if prev and prev.deferred is not None:
            if prev.state=="待跟进" and t.state=="待配送":
                check(o.delivery and o.delivery.get("firstSigned"),"请先完成首批验收，再联系安排再配送")
            check(t and prev.item==t.item and prev.deferred==t.deferred and t.state!="已取消",
                  "分批调货不能取消或改品，请核实原单")
        if not prev and t and t.deferred is not None:
            idx=t.deferred
            check(idx<len(o.lines) and o.lines[idx].name==t.item and t.needed<=o.lines[idx].qty,
                  "请从原单选取缺货商品并核对数量")
            check(len(o.lines)>1 or t.needed<o.lines[idx].qty,"整单缺货请按整单调货")
            check(not o.delivery or (not o.delivery.get("issued") and o.delivery["state"] in ("待排班","待备货","待发车") and not any(o.delivery["accepted"])),
                  "已出库的订单不能再拆分首批")
        if prev:
            check(t, "调货记录不可丢失")
            if prev.state in ("配送中","已签收"): check(t==prev,"请在配送单完成验收")
            transitions = {
                "调货中": ["待跟进"],
                "待跟进": ["待配送"],
                "待配送": ["配送中"],
                "配送中": ["已签收"],
            }
            check(
                t.state == prev.state
                or t.state in transitions.get(prev.state, [])
                or (prev.state in transitions and t.state == "已取消"),
                "请按顺序更新调货进度",
            )
            check(
                t.received >= prev.received and t.needed == prev.needed, "调货数量不符"
            )
            if prev.state in ("已签收", "已取消"):
                check(t == prev, "已结束的调货不可修改")
        if t:
            if not o.assignee and t.state not in ("已签收", "已取消"):
                o.assignee = user["id"]
            if o.assignee and t.state not in ("已签收", "已取消"):
                t.owner = c.execute(
                    "SELECT name FROM staff WHERE id=?", (o.assignee,)
                ).fetchone()[0]
            check(
                o.status == "已确认" and t.owner.strip() and t.item.strip(),
                "请确认订单并指定调货商品和负责人",
            )
            check(prev or t.state in ("调货中", "待跟进"), "新调货须从调货或到仓开始")
            check(t.received <= t.needed, "到货数量超出调货量")
            if t.deferred is not None:
                delta=t.received-(prev.received if prev else 0)
                if delta>0:
                    fulfil.receive(c,o.lines[t.deferred].model_dump(),delta)
            if t.state != "已取消":
                check(
                    (t.state == "调货中") == (t.received < t.needed),
                    "请核对调货状态和实收数量",
                )
                if t.state != "调货中":
                    check(t.location.strip(), "请填写存放位置")
                    t.arrived = (
                        prev and prev.arrived if prev and prev.state != "调货中" else ""
                    ) or datetime.now().astimezone().isoformat(timespec="seconds")
                    if t.state == "待跟进" and not t.remind:
                        t.remind = (
                            datetime.fromisoformat(t.arrived) + timedelta(minutes=30)
                        ).isoformat(timespec="seconds")
            else:
                check(t.note.strip(), "请记录取消原因")
        if t and t.state == "调货中" and not t.remind:
            t.remind = (datetime.now().astimezone() + timedelta(minutes=30)).isoformat(
                timespec="seconds"
            )
        if t and t.state in ("调货中", "待跟进", "待配送") and t.remind:
            try:
                check(
                    datetime.fromisoformat(t.remind).tzinfo is not None,
                    "提醒时间需包含时区",
                )
            except ValueError:
                check(False, "请核对提醒时间")
        accounts.log(c, "保存订单", o.id)
        return insert(c, o)


class ImportLine(Base):
    raw: str
    name: str
    qty: float = Field(gt=0)
    unit: str
    note: str = ""
    spec: str = ""


class ImportOrder(Base):
    id: str
    date: str
    customer: str
    lines: list[ImportLine]


@app.post("/api/import/preview")
def preview_upload(file: UploadFile):
    accounts.admin()
    return process_upload(file, preview=True)


@app.post("/api/import/confirm")
def confirm_upload(file: UploadFile, selection: str = Form(...)):
    accounts.admin()
    try:
        choices = TypeAdapter(list[ImportOrder]).validate_json(selection)
    except ValueError as e:
        raise HTTPException(400, "请检查选中订单的商品及数量") from e
    chosen = {o.id: o for o in choices}
    check(chosen and len(chosen) == len(choices), "请勾选需要导入的订单，不能重复选择")
    return process_upload(file, chosen=chosen)


@app.post("/api/import")
def upload(file: UploadFile):
    accounts.admin()
    # Existing native client submits a single multipart file.
    return process_upload(file)


def process_upload(file: UploadFile, preview=False, chosen=None):
    wb = None
    try:
        with zipfile.ZipFile(file.file) as z:
            check(
                sum(i.file_size for i in z.infolist()) < 30000000, "请拆分为更小的表格"
            )
        file.file.seek(0)
        wb = load_workbook(file.file, read_only=True, data_only=True)
        wb.active.reset_dimensions()
        rows = wb.active.values
        keys = next(rows)
        check(
            set("流水号 食堂 配送日期 品种 采购数量 单位 发货状态 订单状态".split())
            <= set(keys),
            "缺少阳光平台发货信息表头",
        )
        check(len(set(keys)) == len(keys), "原表列名重复")
        grouped = {}
        skipped = created = 0
        with db() as c:
            for values in rows:
                r = {
                    k: str(v).strip() if v is not None else ""
                    for k, v in zip(keys, values)
                }
                if r["发货状态"] != "待发货" or r["订单状态"] != "正常":
                    skipped += 1
                    continue
                check(r["流水号"] and r["品种"], "缺少流水号或品种")
                oid = "yg-" + hashlib.sha256(r["流水号"].encode()).hexdigest()[:24]
                if re.fullmatch(r"YG[A-Fa-f0-9]{24}", r["流水号"]):
                    oid = "yg-" + r["流水号"][2:].lower()
                check(r["食堂"], "缺少收货学校")
                customer = r["食堂"]
                source_row = ledger.source(r, customer, True)
                if not r["采购数量"] or ledger.value(r["采购数量"]) <= 0:
                    raise HTTPException(400, "请核实采购数量")
                day = r["配送日期"].replace("/", "-")
                clock = r.get("配送时间", "")
                if re.fullmatch(
                    r"\d{4}-\d{1,2}-\d{1,2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?", day
                ):
                    parts = day.replace("T", " ").split()
                    day = datetime.strptime(parts[0], "%Y-%m-%d").date().isoformat()
                    if not clock and len(parts) > 1 and parts[1] != "00:00:00":
                        clock = parts[1]
                if re.fullmatch(r"\d{1,2}:\d{2}(:\d{2})?", clock):
                    clock = clock.zfill(8 if clock.count(":") == 2 else 5)
                date = (day + " " + clock).strip()
                o = grouped.setdefault(
                    oid,
                    Order(
                        id=oid,
                        customer=customer,
                        date=date,
                        source="阳光平台",
                        serial=r["流水号"],
                        status="待审核",
                        lines=[],
                    ),
                )
                check(
                    (o.customer, o.date) == (customer, date),
                    "同一流水号包含不同收货对象或时间",
                )
                raw = "　".join(
                    r.get(k, "")
                    for k in "品种 品牌 规格等级 净含量 采购数量 单位".split()
                )
                note = "；".join(
                    dict.fromkeys(
                        k + "：" + r[k]
                        for k in ("订单备注", "详情备注", "指标说明")
                        if r.get(k)
                    )
                )
                line = find_line(
                    c,
                    raw,
                    r["品种"],
                    float(r["采购数量"]),
                    r["单位"],
                    note,
                    r.get("净含量", ""),
                )
                # Exact identity only. Do not infer approval from a fuzzy search.
                supplied = r.get("品种代码", "")
                spec = re.sub(r"\.00(?=[^0-9]|$)", "", r.get("净含量", ""))
                sku = c.execute(
                    "SELECT code FROM directory WHERE active AND name=? AND unit=? AND spec=? ORDER BY code=? DESC LIMIT 2",
                    (line.name, line.unit, spec, supplied),
                ).fetchall()
                if sku and (len(sku) == 1 or sku[0][0] == supplied):
                    line.code = sku[0][0]
                    line.spec = spec
                if not line.code:
                    clean_name = line.name.removesuffix("-自行备注克重")
                    matches = c.execute("SELECT code FROM directory WHERE active AND name=? AND unit=? AND spec=? LIMIT 2",
                                        (clean_name,line.unit,spec)).fetchall()
                    if len(matches)==1:
                        line.name,line.code,line.spec=clean_name,matches[0][0],spec
                o.lines.append(line)
                o.original.append(source_row)
            if preview:
                existing = {oid:json.loads(doc) for oid,doc in c.execute(
                    "SELECT id,doc FROM orders WHERE id IN (SELECT value FROM json_each(?))",
                    (json.dumps(list(grouped)),))}
                goods_map = ledger.load_goods_map(
                    c, [l.code for v in grouped.values() for l in v.lines if l.code]
                )
                return dict(
                    orders=list(grouped.values()),
                    duplicates=sorted(existing),
                    differences={k:ledger.difference(v.get("original"),grouped[k].original)
                                 for k,v in existing.items()},
                    bills={k:ledger.checkbook(c,v,goods_map=goods_map) for k,v in grouped.items()},
                    skipped=skipped,
                )
            if chosen is not None:
                check(chosen.keys() <= grouped.keys(), "选择与原文件不符，请重新预览")
                grouped = {k: grouped[k] for k in chosen}
            c.execute("BEGIN IMMEDIATE")
            for oid, o in grouped.items():
                if c.execute("SELECT 1 FROM orders WHERE id=?", (oid,)).fetchone():
                    skipped += len(o.lines)
                    continue
                if chosen is not None:
                    item = chosen[oid]
                    check(
                        item.customer.strip()
                        and item.date.strip()
                        and len(item.lines) == len(o.lines),
                        "请核对客户、配送时间及明细行数",
                    )
                    if item.customer.strip() != o.customer:
                        name = item.customer.strip()
                        check(bool(name) and len(name) <= 60, "请核对客户名称")
                        o.customer = name
                    o.date = item.date.strip()
                    check(
                        re.fullmatch(r"\d{4}-\d\d-\d\d( \d\d:\d\d(:\d\d)?)?", o.date),
                        "配送时间格式应为 年-月-日 时:分",
                    )
                    try:
                        datetime.fromisoformat(o.date)
                    except ValueError as e:
                        raise HTTPException(400, "请检查配送日期和时间是否有效") from e
                    for before, edit in zip(o.lines, item.lines):
                        check(
                            before.raw == edit.raw, "商品顺序或原文件已变化，请重新预览"
                        )
                        name, unit, spec, note = [
                            x.strip()
                            for x in (edit.name, edit.unit, edit.spec, edit.note)
                        ]
                        check(name and unit and len(unit) <= 16, "请补齐品名和单位")
                        if (name, unit, spec) != (
                            before.name,
                            before.unit,
                            before.spec,
                        ):
                            before.code = ""
                        (
                            before.name,
                            before.unit,
                            before.spec,
                            before.note,
                            before.qty,
                        ) = name, unit, spec, note, edit.qty
                        matches = c.execute(
                            "SELECT code FROM directory WHERE active AND name=? AND unit=? AND spec=? ORDER BY code=? DESC LIMIT 2",
                            (name, unit, spec, before.code),
                        ).fetchall()
                        before.code = (
                            matches[0][0]
                            if matches
                            and (len(matches) == 1 or matches[0][0] == before.code)
                            else ""
                        )
                        before.resolved = False
                insert(c, o)
                created += 1
        return dict(created=created, skipped=skipped)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(400, "无法读取表格，请核对格式和数量") from e
    finally:
        if wb is not None:
            wb.close()


@app.get("/api/export/{oid}")
def export(oid: str):
    with db() as c:
        row = c.execute("SELECT doc FROM orders WHERE id=?", (oid,)).fetchone()
    check(row, "订单不存在", 404)
    o = Order.model_validate_json(row[0])
    accounts.require(
        accounts.current()["role"] == "admin" or o.assignee == accounts.current()["id"]
    )
    check(o.status == "已确认", "请先确认订单")
    wb = Workbook()
    ws = wb.active
    ws.append("客户 配送时间 商品代码 商品名称 规格 数量 单位 备注 原单".split())
    for l in o.lines:
        ws.append(
            [o.customer, o.date, l.code, l.name, l.spec, l.qty, l.unit, l.note, l.raw]
        )
        for cell in ws[ws.max_row]:
            if cell.data_type == "f":
                cell.data_type = "s"
    for k in "ABCDEFGHI":
        ws.column_dimensions[k].width = 24
    ledger.append_sheet(wb,[o.model_dump()])
    out = io.BytesIO()
    wb.save(out)
    return Response(
        out.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="order-{o.id}.xlsx"'},
    )


@app.post("/api/workbook")
def workbook(ids: list[str]):
    u = accounts.current()
    with db() as c:
        items = [
            json.loads(x[0])
            for x in c.execute(
                "SELECT doc FROM orders WHERE id IN (SELECT value FROM json_each(?))",
                (json.dumps(ids),),
            )
        ]
        check(
            len(items) == len(set(ids))
            and all(
                u["role"] == "admin" or o.get("assignee") == u["id"] for o in items
            ),
            "无权导出",
            403,
        )
        names = dict(c.execute("SELECT id,name FROM staff"))
        accounts.log(c, "导出订单", len(items))
    wb = Workbook()
    a = wb.active
    a.title = "订单汇总"
    b = wb.create_sheet("商品明细")
    a.append("单号 客户 配送时间 来源 状态 负责人 明细行".split())
    b.append("单号 客户 配送时间 负责人 编码 品名 规格 数量 单位 备注".split())
    for o in items:
        head = [o.get("serial") or o["id"],o["customer"],o["date"]]
        name = names.get(o.get("assignee"), "未分派")
        a.append(head + [o["source"], o["status"], name, len(o["lines"])])
        for l in o["lines"]:
            b.append(
                head
                + [name]
                + [
                    l.get(k, "")
                    for k in ("code", "name", "spec", "qty", "unit", "note")
                ]
            )
    ledger.append_sheet(wb,items)
    for sheet in wb:
        sheet.freeze_panes = "A2"
        sheet.auto_filter.ref = sheet.dimensions
        for col in sheet.columns:
            sheet.column_dimensions[col[0].column_letter].width = 24
            for cell in col:
                if isinstance(cell.value, str):
                    cell.data_type = "s"
    buf = io.BytesIO()
    wb.save(buf)
    return Response(
        buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


def demo():
    now = datetime.now().astimezone()
    with db() as c:
        if c.execute("SELECT 1 FROM orders").fetchone():
            return

        def make(code, qty, raw, note=""):
            p = products(c, code=code)[0]
            return Line(
                **{k: p[k] for k in ["code", "name", "spec", "unit"]},
                qty=qty,
                raw=raw,
                note=note,
                resolved=not note,
            )

        for i, (name, lines) in enumerate(
            [
                (
                    "园区职工食堂",
                    [
                        make("D005", 2, "土豆 2 袋"),
                        Line(name="酸奶", unit="箱", qty=10, raw="酸奶 10 箱"),
                        make("D006", 2, "鸡蛋 2 盒"),
                        make("D007", 5, "胡萝卜 5 公斤"),
                        make("D008", 10, "大白菜 10 公斤"),
                    ],
                ),
                (
                    "实验学校食堂",
                    [
                        make(
                            "D004",
                            40,
                            "五花肉（切块）40 斤",
                            "其中5斤不要切，整块，其余切小块，挑精的",
                        )
                    ],
                ),
                ("科创园餐厅", [make("D001", 10, "无糖酸奶 10 箱")]),
            ]
        ):
            t = (
                Transfer(
                    item="无糖酸奶",
                    needed=4,
                    received=4,
                    location="冷藏区 A03",
                    owner="陈晓",
                    state="待跟进",
                    arrived=(now - timedelta(hours=2)).isoformat(timespec="seconds"),
                    note="原仓 6 箱，调入 4 箱",
                )
                if i == 2
                else None
            )
            insert(
                c,
                Order(
                    id=f"example-{i}",
                    customer=name,
                    date=(now + timedelta(days=1)).strftime("%Y-%m-%d 06:30"),
                    source=["扫描", "阳光平台", "政企"][i],
                    status="已确认" if t else "待审核",
                    lines=lines,
                    transfer=t,
                ),
            )


if os.getenv("ORDER_SKIP_EXAMPLES") != "1":
    demo()
frontend_dist = ROOT / "frontend" / "dist"
if (frontend_dist / "index.html").is_file():
    app.mount("/", StaticFiles(directory=frontend_dist, html=True))
else:
    @app.get("/")
    def frontend_not_built():
        raise HTTPException(503, "请在 frontend 目录执行 npm ci 和 npm run build，然后重启服务")
