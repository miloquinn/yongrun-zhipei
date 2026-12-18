import unittest, os, tempfile, io, sys
from pathlib import Path
from fastapi.testclient import TestClient
from openpyxl import load_workbook, Workbook

tmp = tempfile.TemporaryDirectory()
os.environ["ORDER_DB"] = str(Path(tmp.name) / "test.sqlite")
from server.main import app

client = TestClient(app)
auth = dict(username="admin", name="测试管理", password="test-only-123")
client.post("/api/setup", json=auth).raise_for_status()
client.post("/api/login", json=auth).raise_for_status()


class TestOrders(unittest.TestCase):
    def test_directory(self):
        url = "/api/directory"
        for i in range(3):
            item = dict(
                code=f"00{i}",
                name=f"苹果{i}",
                unit="袋",
                brand="样例",
                category="鲜果" if i else "果汁",
            )
            self.assertEqual(client.post(url, json=item).status_code, 200)
        self.assertEqual(client.post(url, json=item).status_code, 409)
        a = client.get(
            url, params=dict(q="苹果", brand="样例", category="鲜果", page=2, size=1)
        ).json()
        self.assertEqual((a["total"], a["items"][0]["code"]), (2, "002"))
        self.assertEqual(a["categories"], {"鲜果": 2, "果汁": 1})
        item.update(revision=a["items"][0]["revision"], name="青苹果")
        self.assertEqual(client.post(url, json=item).status_code, 200)
        self.assertEqual(client.post(url, json=item).status_code, 409)
        self.assertEqual(client.get("/api/products/002").json()["name"], "青苹果")
        xlsx = client.post(url + "/export", json=["002"]).content
        ws = load_workbook(io.BytesIO(xlsx)).active
        self.assertEqual((ws.max_row, ws["A2"].value), (2, "002"))
        self.assertEqual(client.get(url + "?status=demo").json()["total"], 8)

    def test_directory_merge(self):
        wb = Workbook()
        ws = wb.active
        ws.append(["档案"])
        ws.append([])
        ws.append(["商品名称", "商品代码", "基本单位", "停售"])
        ws.append(["鲜鸡蛋", "09091", "盒", "是"])
        buf = io.BytesIO()
        wb.save(buf)
        r = client.post(
            "/api/directory/import", files={"file": ("导入.xlsx", buf.getvalue())}
        )
        self.assertEqual(r.json(), {"total": 1, "active": 0})
        self.assertEqual(
            client.get("/api/directory?status=off&q=09091").json()["total"], 1
        )
        self.assertEqual(client.get("/api/products/09091").status_code, 404)

    def test_image(self):
        from unittest.mock import patch
        from server.vision import decode

        sheet = decode("@12.21\n鸡蛋|30|斤\n!不要了\n@12.22\n苹果|?|箱|模糊")
        photo = {"file": ("demo.jpg", b"synthetic")}
        with patch("server.main.read_sheet", return_value=sheet) as read:
            self.assertEqual(client.post("/api/vision", files=photo).status_code, 403)
            read.assert_not_called()
            result = client.post("/api/vision?approved=true", files=photo).json()
            self.assertEqual(result["crossed"], ["不要了"])
            self.assertEqual(len(result["groups"]), 2)
            row = result["groups"][1]["lines"][0]
            self.assertEqual(row["qty"], 0)
            self.assertFalse(row["resolved"])

    def test_confirm(self):
        o = next(o for o in client.get("/api/orders").json() if o["id"] == "example-0")
        o["status"] = "已确认"
        post = lambda: client.post("/api/orders", json=o)
        self.assertEqual(post().status_code, 400)
        o["lines"][1].update(
            name="无糖酸奶",
            spec="200 g × 12 盒",
            code="D001",
            resolved=True,
            note="=1+1",
        )
        self.assertEqual(post().status_code, 200)
        self.assertEqual(post().status_code, 409)
        f = client.get("/api/export/example-0")
        self.assertEqual(
            load_workbook(io.BytesIO(f.content)).active["H3"].data_type, "s"
        )

    def test_transfer(self):
        o = next(o for o in client.get("/api/orders").json() if o["id"] == "example-2")
        o.update(id="test-transfer", version=0)

        def advance(state, n, status=200):
            o["transfer"].update(state=state, received=n)
            res = client.post("/api/orders", json=o)
            self.assertEqual(res.status_code, status, res.text)
            if status == 200:
                o.update(res.json())

        advance("调货中", 0)
        advance("调货中", 2)
        advance("待跟进", 2, 400)
        advance("待跟进", 4)
        advance("已签收", 4, 400)
        advance("待配送", 4)
        advance("配送中", 4, 400)
        advance("已签收", 4, 400)

    def test_parse(self):
        ls = client.post("/api/parse", json={"text": "土豆2袋，酸奶10箱"}).json()
        self.assertEqual(ls[1]["qty"], 10)
        self.assertFalse(ls[1]["resolved"])
        self.assertEqual(ls[1]["code"], "")

    def test_parse_note(self):
        for text in ("五花肉 40斤 其中5斤不要切", "五花肉40斤，其中5斤不要切"):
            ls = client.post("/api/parse", json={"text": text + "\n土豆2袋"}).json()
            self.assertEqual([x["qty"] for x in ls], [40, 2])
            self.assertEqual(ls[0]["note"], "其中5斤不要切")
        l, = client.post("/api/parse", json={"text": "里脊 3公斤 切丝"}).json()
        self.assertEqual((l["qty"], l["unit"], l["note"]), (3, "公斤", "切丝"))
        l, = client.post("/api/parse", json={"text": "10箱酸奶"}).json()
        self.assertEqual((l["name"], l["qty"], l["note"]), ("酸奶", 10, ""))

    def test_parse_keeps_goods(self):
        def names(text):
            return [(x["name"], x["qty"], x["note"]) for x in client.post("/api/parse", json={"text": text}).json()]
        self.assertEqual([x[:2] for x in names("土豆5斤，切片面包2袋，切达芝士3盒，其余白菜5斤")],
                         [("土豆", 5), ("切片面包", 2), ("切达芝士", 3), ("其余白菜", 5)])
        self.assertEqual(names("土豆（要求新鲜）5斤"), [("土豆", 5, "要求新鲜")])
        self.assertEqual(names("土豆（带皮）40斤"), [("土豆（带皮）", 40, "")])
        self.assertEqual(names("五花肉40斤，切丁，其余5斤切块"), [("五花肉", 40, "切丁，其余5斤切块")])

    def test_food_search(self):
        from server.catalog import db
        from server.matching import lookup
        from server.privacy import alias
        from unittest.mock import patch
        import json

        self.assertEqual(alias(alias("某某学校")), alias("某某学校"))
        self.assertEqual(alias("海市第一实验学校"), "海市第一实验学校")
        with db() as c:
            for i, name in enumerate(
                ["鲜香菇", "鲜香菇（带根）", "鲜香菇（去根）", "ABC牛奶", "马铃薯"]
            ):
                k = "M" + str(i)
                p = dict(
                    code=k,
                    name=name,
                    spec="250 ml",
                    unit="包",
                    public_food=i != 2,
                    fields={},
                    price_cents=520,
                )
                c.execute(
                    "insert into goods values(?,?,?,?,?)",
                    (k, name, "", 1, json.dumps(p)),
                )
            self.assertTrue(lookup(c, "ABC"))
            self.assertTrue(lookup(c, "250ml"))
            self.assertIn("马铃薯", [p["name"] for p in lookup(c, "土豆")])
            with (
                patch.dict(os.environ, ORDER_ALLOW_EXTERNAL="1", ORIGO_API_KEY="test"),
                patch("server.matching.httpx.post") as call,
            ):
                call.return_value.json.return_value = {
                    "choices": [{"message": {"content": '{"ids":[1,1,-1,999]}'}}]
                }
                rows = lookup(c, "鲜?香菇", wait=True)
                self.assertNotIn(
                    "去根", call.call_args.kwargs["json"]["messages"][1]["content"]
                )
                self.assertEqual(rows[0]["name"], "鲜香菇")
                self.assertEqual(
                    [x["code"] for x in rows if x.get("recommended")], ["M1"]
                )
                self.assertEqual(rows[0]["fields"]["参考单价"], "¥5.20/包")

    def test_price_and_reimport(self):
        url = "/api/directory"
        item = dict(code="price1", name="绿茶", unit="杯", price_cents=366)
        client.post(url, json=item).raise_for_status()
        wb = Workbook()
        wb.active.append(["商品"])
        wb.active.append([])
        wb.active.append(["商品代码", "商品名称", "基本单位", "进货价"])
        wb.active.append(["price1", "绿茶", "杯", 789])
        buf = io.BytesIO()
        wb.save(buf)
        from server.catalog import ingest, db

        with db() as c:
            c.execute(
                """update goods set active=0,doc=json_set(doc,'$.fields.本地停用','是') where code='price1'"""
            )
        ingest(io.BytesIO(buf.getvalue()), merge=True)
        row = client.get(url, params={"q": "price1", "status": "off"}).json()["items"][
            0
        ]
        self.assertEqual(row["price_cents"], 366)
        self.assertNotIn("进货价", row["fields"])
        file = client.post(url + "/export", json=["price1"])
        sheet = load_workbook(io.BytesIO(file.content)).active
        self.assertEqual(sheet["J2"].value, 3.66)

    def test_preview_and_confirm(self):
        import datetime, json

        wb = Workbook()
        wb.active.append(
            "流水号 食堂 配送日期 配送时间 品种 采购数量 单位 发货状态 订单状态".split()
        )
        for serial, n in [("alpha", "山药"), ("alpha", "豆腐"), ("beta", "洋芋")]:
            wb.active.append(
                [
                    serial,
                    "海市第一实验学校",
                    datetime.date(2026, 12, 25),
                    datetime.time(6, 30),
                    n,
                    4,
                    "斤",
                    "待发货",
                    "正常",
                ]
            )
        buf = io.BytesIO()
        wb.save(buf)
        files = {"file": ("test.xlsx", buf.getvalue())}

        def preview():
            return client.post("/api/import/preview", files=files).json()

        def confirm(picks):
            return client.post(
                "/api/import/confirm",
                files=files,
                data={"selection": json.dumps(picks)},
            )

        before = client.get("/api/orders").json()
        a, b = preview()["orders"]
        self.assertEqual(a["date"], "2026-12-25 06:30:00")
        self.assertEqual(before, client.get("/api/orders").json())
        self.assertEqual(confirm([]).status_code, 400)
        a["lines"].reverse()
        self.assertEqual(confirm([b, a]).status_code, 400)
        self.assertFalse(preview()["duplicates"])
        a["lines"].reverse()
        a["lines"][0]["qty"] = 2.5
        a["lines"][1]["note"] = "切块"
        a["status"] = "已确认"
        self.assertEqual(confirm([a]).json()["created"], 1)
        self.assertEqual(confirm([a]).json()["created"], 0)
        self.assertEqual(preview()["duplicates"], [a["id"]])
        after = {o["id"]: o for o in client.get("/api/orders").json()}
        self.assertNotIn(b["id"], after)
        self.assertEqual(after[a["id"]]["status"], "待审核")
        self.assertEqual(after[a["id"]]["lines"][0]["qty"], 2.5)
        self.assertEqual(after[a["id"]]["lines"][1]["note"], "切块")

    def test_excel(self):
        if os.getenv("SUN_FILE"):
            content = Path(os.environ["SUN_FILE"]).read_bytes()
            counts = (29, 34, 286)
        else:
            wb = Workbook()
            wb.active.append(
                "流水号 食堂 配送日期 品种 采购数量 单位 发货状态 订单状态".split()
            )
            for state in ["待发货", "已发货"]:
                wb.active.append(
                    ["001", "食堂", "明天", "苹果", 3, "箱", state, "正常"]
                )
            buf = io.BytesIO()
            wb.save(buf)
            content = buf.getvalue()
            counts = (1, 1, 2)

        def send():
            return client.post(
                "/api/import", files={"file": ("sun.xlsx", content)}
            ).json()

        self.assertEqual(send(), dict(created=counts[0], skipped=counts[1]))
        self.assertEqual(send(), dict(created=0, skipped=counts[2]))

    def test_parse_early_note_and_chinese_numerals(self):
        from server.main import number
        with self.assertRaises(ValueError):
            number("一二")
        self.assertEqual(number("十五"), 15.0)
        res = client.post("/api/parse", json={"text": "土豆（备注洗净）5kg 2袋\n白菜 一二斤"})
        self.assertEqual(res.status_code, 200)
        lines = res.json()
        self.assertEqual(lines[0]["name"], "土豆")
        self.assertEqual(lines[0]["spec"], "5kg")
        self.assertEqual(lines[0]["qty"], 2)
        self.assertEqual(lines[0]["unit"], "袋")
        self.assertEqual(lines[0]["note"], "备注洗净")
        self.assertEqual(lines[1]["qty"], 0)

    def test_strip_zero_spec_and_checks_preload(self):
        from server.ledger import strip_zero_spec
        self.assertEqual(strip_zero_spec("1.005kg"), "1.005kg")
        self.assertEqual(strip_zero_spec("5.00kg"), "5kg")
        res = client.get("/api/checks")
        self.assertEqual(res.status_code, 200)
        self.assertIsInstance(res.json(), dict)


if __name__ == "__main__":
    unittest.main()
