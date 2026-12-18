import json, os, sqlite3, sys, re
from contextlib import contextmanager
from pathlib import Path
from .privacy import product_view
from openpyxl import load_workbook

ROOT = Path(__file__).resolve().parents[1]
_wal_dbs: set[str] = set()


@contextmanager
def db():
    path = str(os.getenv("ORDER_DB", ROOT / "local.sqlite"))
    conn = sqlite3.connect(path, timeout=15)
    try:
        if path not in _wal_dbs and path != ":memory:":
            try:
                conn.execute("PRAGMA journal_mode=WAL")
                _wal_dbs.add(path)
            except sqlite3.OperationalError:
                pass
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA temp_store=MEMORY")
        with conn:
            yield conn
    finally:
        conn.close()


def init():
    with db() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS goods(code TEXT PRIMARY KEY,name TEXT,barcode TEXT,active INTEGER,doc TEXT);
        CREATE INDEX IF NOT EXISTS names ON goods(name);
        CREATE INDEX IF NOT EXISTS goods_active_barcode ON goods(active,barcode) WHERE barcode<>'';
        CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,version INTEGER,doc TEXT);
        CREATE INDEX IF NOT EXISTS orders_status ON orders(json_extract(doc,'$.status'));
        """)
        for code, name, spec, unit in [
            ("D001", "无糖酸奶", "200 g × 12 盒", "箱"),
            ("D002", "原味酸奶", "100 g × 24 杯", "箱"),
            ("D003", "原味酸奶", "1 kg × 6 桶", "箱"),
            ("D004", "五花肉", "散装", "斤"),
            ("D005", "土豆", "5 kg", "袋"),
            ("D006", "鲜鸡蛋", "30 枚", "盒"),
            ("D007", "胡萝卜", "散装", "公斤"),
            ("D008", "大白菜", "散装", "公斤"),
        ]:
            doc = dict(
                code=code,
                name=name,
                spec=spec,
                unit=unit,
                brand="",
                barcode="",
                fields={"基本单位": unit},
            )
            c.execute(
                "INSERT OR IGNORE INTO goods VALUES(?,?,?,1,?)",
                (code, name, "", json.dumps(doc, ensure_ascii=False)),
            )


def products(c, q="", code=None):
    if code is not None:
        rows = c.execute("SELECT doc FROM goods WHERE code=? AND active=1", (code,))
    elif q.strip():
        from .matching import lookup

        return lookup(c, q)
    else:
        rows = c.execute(
            """SELECT doc FROM goods WHERE active=1
        ORDER BY code GLOB 'D00[1-8]' DESC,length(name),code LIMIT 30"""
        )
    return [product_view(json.loads(row[0])) for row in rows]


def ingest(path, merge=False):
    init()
    wb = load_workbook(path, read_only=True, data_only=True)
    try:
        sheet = wb.active
        sheet.reset_dimensions()
        it = sheet.iter_rows(min_row=3, values_only=True)
        keys = next(it)
        if not {"商品名称", "商品代码", "基本单位"} <= set(keys):
            raise ValueError("请使用企业商品档案导出表")
        total = active = 0
        with db() as c:
            c.execute("BEGIN IMMEDIATE")
            if not merge:
                c.execute("DELETE FROM goods WHERE code NOT GLOB 'D00[1-8]'")
            seen = set()
            for row in it:
                d = {k: str(v).strip() for k, v in zip(keys, row) if k and v is not None}
                code, name = d.get("商品代码"), d.get("商品名称")
                if not code or not name:
                    continue
                if code in seen or code in {f"D00{i}" for i in range(1, 9)}:
                    raise ValueError("重复编码")
                seen.add(code)
                usable = not any(d.get(k) == "是" for k in ("是否淘汰", "停售", "休眠标记"))
                doc = dict(
                    code=code,
                    name=name,
                    spec=d.get("规格", ""),
                    unit=d.get("配送单位") or d.get("基本单位", ""),
                    brand=d.get("商品品牌", ""),
                    barcode=d.get("商品条码", ""),
                    fields={
                        k: v
                        for k, v in d.items()
                        if not re.search("创建人|价格|价$|毛利|税|仓储位置", k)
                    },
                )
                if merge:
                    old = c.execute(
                        "select doc,active from goods where code=?", (code,)
                    ).fetchone()
                    if old:
                        saved = json.loads(old[0])
                        if saved.get("price_cents") is not None:
                            doc["price_cents"] = saved["price_cents"]
                        if not old[1] and saved["fields"].get("本地停用") == "是":
                            usable = False
                            doc["fields"].update({"本地停用": "是", "停售": "是"})
                c.execute(
                    "INSERT OR REPLACE INTO goods VALUES(?,?,?,?,?)",
                    (
                        code,
                        name,
                        doc["barcode"],
                        usable,
                        json.dumps(product_view(doc), ensure_ascii=False),
                    ),
                )
                total += 1
                active += usable
            if not total:
                raise ValueError("商品档案为空")
        return total, active
    finally:
        wb.close()


if __name__ == "__main__":
    print(ingest(sys.argv[1]))
