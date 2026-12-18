"""Desktop catalog. Keep the phone's small candidate endpoint separate."""

import hashlib
import io
import json
import sqlite3
import zipfile
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Response, UploadFile
from openpyxl import Workbook
from pydantic import BaseModel, Field

from .privacy import product_view
from .catalog import db, ingest

router = APIRouter(prefix="/api/directory")
demo = "code GLOB 'D00[1-8]'"
columns = (
    "code",
    "name",
    "spec",
    "unit",
    "category",
    "brand",
    "barcode",
    "origin",
    "active",
)
projection = """SELECT code,name,barcode,active,
    coalesce(nullif(json_extract(doc,'$.fields.商品类别'),''),'未分类'),
    json_extract(doc,'$.brand'),json_extract(doc,'$.spec'),json_extract(doc,'$.unit'),
    coalesce(json_extract(doc,'$.fields.产地'),'') FROM goods"""


def index_goods():
    with db() as c:
        c.executescript(f"""
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS directory(code TEXT PRIMARY KEY,name TEXT,barcode TEXT,
            active INTEGER,category TEXT,brand TEXT,spec TEXT,unit TEXT,origin TEXT);
        CREATE INDEX IF NOT EXISTS category_index ON directory(category,active);
        CREATE INDEX IF NOT EXISTS dir_lookup ON directory(active,name,unit,spec);
        CREATE INDEX IF NOT EXISTS dir_barcode ON directory(barcode) WHERE barcode<>'';
        CREATE INDEX IF NOT EXISTS dir_brand ON directory(brand) WHERE brand<>'';
        CREATE TRIGGER IF NOT EXISTS goods_insert AFTER INSERT ON goods BEGIN
            INSERT OR REPLACE INTO directory {projection} WHERE code=new.code; END;
        CREATE TRIGGER IF NOT EXISTS goods_update AFTER UPDATE ON goods BEGIN
            DELETE FROM directory WHERE code=old.code;
            INSERT OR REPLACE INTO directory {projection} WHERE code=new.code; END;
        CREATE TRIGGER IF NOT EXISTS goods_delete AFTER DELETE ON goods BEGIN
            DELETE FROM directory WHERE code=old.code; END;
        INSERT INTO directory {projection} WHERE NOT EXISTS(SELECT 1 FROM directory);
        COMMIT;
        """)


def filters(q, brand, status, category=""):
    conditions = [demo if status == "demo" else "NOT " + demo]
    args = []
    if status in ("on", "off"):
        conditions.append("active=?")
        args.append(int(status == "on"))
    if q.strip():
        from .matching import clean, variants

        words = sorted(variants(clean(q[:80])) - {""})
        conditions.append(
            "("
            + " OR ".join(
                ["instr(lower(name),?)"] * len(words)
                + [
                    "instr(lower(name),?)",
                    "instr(lower(code),?)",
                    "instr(lower(barcode),?)",
                    "instr(lower(brand),?)",
                    "instr(replace(lower(spec),' ',''),?)",
                ]
            )
            + ")"
        )
        args.extend(
            words + [q.strip().lower()] * 4 + [q.strip().lower().replace(" ", "")]
        )
    if brand:
        conditions.append("brand=?")
        args.append(brand)
    if category:
        conditions.append("category=?")
        args.append(category)
    return " AND ".join(conditions), args


def decode(doc, active):
    return dict(
        product_view(json.loads(doc)),
        active=bool(active),
        revision=hashlib.sha256(doc.encode()).hexdigest(),
    )


@router.get("")
def browse(
    q: str = "",
    category: str = "",
    brand: str = "",
    status: Literal["on", "off", "all", "demo"] = "on",
    sort: str = "code",
    desc: bool = False,
    page: int = Query(1, ge=1, le=100000),
    size: int = Query(20, ge=1, le=100),
):
    if sort not in columns:
        raise HTTPException(400, "无效排序")
    where, args = filters(q, brand, status)
    with db() as c:
        c.execute("BEGIN")
        categories = dict(
            c.execute(
                f"SELECT category,count(*) FROM directory WHERE {where} GROUP BY category ORDER BY count(*) DESC,category",
                args,
            )
        )
        total = categories.get(category, 0) if category else sum(categories.values())
        page = min(page, max(1, (total + size - 1) // size))
        where, args = filters(q, brand, status, category)
        order = sort + (" DESC" if desc else " ASC") + ",code"
        rows = c.execute(
            f"""SELECT doc,goods.active FROM
            (SELECT * FROM directory WHERE {where} ORDER BY {order} LIMIT ? OFFSET ?) AS slice
            JOIN goods USING(code) ORDER BY slice.{order.replace(",code", ",slice.code")}""",
            [*args, size, (page - 1) * size],
        )
        items = [decode(*r) for r in rows]
        brands = [
            x[0]
            for x in c.execute(
                "SELECT DISTINCT brand FROM directory WHERE brand<>'' ORDER BY brand"
            )
        ]
        return dict(
            items=items, brands=brands, categories=categories, total=total, page=page
        )


@router.post("/import")
def import_catalog(file: UploadFile):
    data = file.file.read(12_000_001)
    if len(data) > 12_000_000:
        raise HTTPException(413, "文件不能超过 12 MB")
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            if sum(i.file_size for i in z.infolist()) > 30_000_000:
                raise HTTPException(413, "请拆分为更小的表格")
        return dict(zip(("total", "active"), ingest(io.BytesIO(data), merge=True)))
    except HTTPException:
        raise
    except (ValueError, sqlite3.IntegrityError) as err:
        raise HTTPException(400, "请检查商品档案表头和重复编码") from err
    except Exception as err:
        raise HTTPException(400, "无法读取商品档案") from err


class Product(BaseModel):
    code: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,60}$")
    revision: str = ""
    name: str
    spec: str = ""
    unit: str
    brand: str = ""
    category: str = ""
    barcode: str = ""
    origin: str = ""
    price_cents: int | None = Field(default=None, ge=0, le=100000000)


@router.post("")
def edit(item: Product):
    for key in ("name", "spec", "unit", "brand", "category", "barcode", "origin"):
        setattr(item, key, getattr(item, key).strip())
    if not item.name or not item.unit:
        raise HTTPException(400, "请填写名称与单位")
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        if c.execute("SELECT ? GLOB 'D00[1-8]'", (item.code,)).fetchone()[0]:
            raise HTTPException(400, "基础商品编码保留")
        row = c.execute(
            "SELECT doc,active FROM goods WHERE code=?", (item.code,)
        ).fetchone()
        if (decode(*row)["revision"] if row else "") != item.revision:
            raise HTTPException(409, "编码已存在或商品已被修改，请刷新")
        fields = product_view(json.loads(row[0]))["fields"] if row else {}
        for key, label in zip(
            ("name", "code", "barcode", "unit", "spec", "brand", "category", "origin"),
            (
                "商品名称",
                "商品代码",
                "商品条码",
                "配送单位",
                "规格",
                "商品品牌",
                "商品类别",
                "产地",
            ),
        ):
            fields[label] = getattr(item, key)
        doc = item.model_dump(exclude={"revision", "category", "origin"})
        if row and "price_cents" not in item.model_fields_set:
            doc["price_cents"] = json.loads(row[0]).get("price_cents")
        fields.pop("参考单价", None)
        doc["fields"] = fields
        raw_doc = json.dumps(doc, ensure_ascii=False)
        active = row[1] if row else 1
        c.execute(
            "INSERT OR REPLACE INTO goods VALUES(?,?,?,?,?)",
            (
                item.code,
                item.name,
                item.barcode,
                active,
                raw_doc,
            ),
        )
        return decode(raw_doc, active)


@router.post("/export")
def download(
    codes: list[str],
    q: str = "",
    category: str = "",
    brand: str = "",
    status: str = "on",
):
    where, args = filters(q, brand, status, category)
    if codes:
        where = "code IN (SELECT value FROM json_each(?))"
        args = [json.dumps(codes)]
    wb = Workbook(write_only=True)
    ws = wb.create_sheet("商品明细")
    ws.append(
        "编码 商品名称 规格 配送单位 分类 品牌 条码 产地 状态 参考单价（元）".split()
    )
    from openpyxl.cell import WriteOnlyCell

    with db() as c:
        for row in c.execute(
            f"SELECT {','.join(columns)},(SELECT json_extract(doc,'$.price_cents') FROM goods WHERE goods.code=directory.code) FROM directory WHERE {where} ORDER BY code",
            args,
        ):
            cells = []
            for value in (*row[:-2], "可用" if row[-2] else "停用"):
                cell = WriteOnlyCell(ws, value=value)
                cell.data_type = "s"
                cells.append(cell)
            cells.append(None if row[-1] is None else row[-1] / 100)
            ws.append(cells)
    out = io.BytesIO()
    wb.save(out)
    return Response(
        out.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


class Disable(BaseModel):
    revisions: dict[str, str]


@router.post("/disable")
def disable(batch: Disable):
    check = batch.revisions
    if not check or len(check) > 500:
        raise HTTPException(400, "每次请选择 1 至 500 个可用商品")
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        for code, version in check.items():
            row = c.execute(
                "SELECT doc,active FROM goods WHERE code=? AND active=1 AND code NOT GLOB 'D00[1-8]'",
                (code,),
            ).fetchone()
            if not row or decode(*row)["revision"] != version:
                raise HTTPException(409, "商品已变化，未停用任何商品，请刷新核查")
            doc = json.loads(row[0])
            doc["fields"]["停售"] = "是"
            doc["fields"]["本地停用"] = "是"
            c.execute(
                "UPDATE goods SET active=0,doc=? WHERE code=?",
                (json.dumps(doc, ensure_ascii=False), code),
            )
    return {"count": len(check)}


@router.post("/restore")
def restore(item: Disable):
    if len(item.revisions) != 1:
        raise HTTPException(400, "请选择单个本地停用商品")
    code, version = next(iter(item.revisions.items()))
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        row = c.execute(
            "SELECT doc,active FROM goods WHERE code=? AND active=0", (code,)
        ).fetchone()
        if not row or decode(*row)["revision"] != version:
            raise HTTPException(409, "请刷新后重试")
        doc = json.loads(row[0])
        if doc["fields"].pop("本地停用", None) != "是":
            raise HTTPException(400, "不能启用原档案已停用商品")
        doc["fields"]["停售"] = "否"
        c.execute(
            "UPDATE goods SET active=1,doc=? WHERE code=?",
            (json.dumps(doc, ensure_ascii=False), code),
        )
    return {"count": 1}
