import json
import os
import tempfile
import unittest
from unittest.mock import patch, Mock
from uuid import uuid4
from fastapi.testclient import TestClient


class ChatTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        env = patch.dict(
            os.environ, ORDER_DB=tmp.name + "/orders.db", ORDER_ALLOW_EXTERNAL="0"
        )
        env.start()
        self.addCleanup(env.stop)
        from server import main, accounts, catalog, chat, operations, directory

        catalog.init()
        accounts.init_accounts()
        operations.init_ops()
        directory.index_goods()
        chat.init_chat()
        self.web = TestClient(main.app)
        self.phone = TestClient(main.app)
        self.outsider = TestClient(main.app)
        self.t = str(uuid4())
        info = dict(name="王涛", username="testadmin", password=uuid4().hex)
        self.web.post("/api/setup", json=info).raise_for_status()
        self.web.post("/api/login", json=info).raise_for_status()
        token = self.phone.post("/api/login", json=info).json()["token"]
        self.phone.cookies.clear()
        self.phone.headers["X-Session"] = token
        with catalog.db() as c:
            c.execute("delete from orders")
            for oid, customer, status, uid, qty in [
                ("a1", "嘉豪", "已确认", 2, 3),
                ("a2", "嘉豪", "已确认", 2, 5),
                ("a3", "嘉豪", "待审核", 3, 100),
                ("b1", "嘉禾", "已确认", 3, 9),
            ]:
                l = dict(
                    name="青苹果",
                    code="A01",
                    spec="小果",
                    qty=qty,
                    unit="斤",
                    raw="手机号不外发",
                    note="去皮",
                )
                doc = dict(
                    id=oid,
                    customer=customer,
                    assignee=uid,
                    date="2026-12-16",
                    status=status,
                    source="扫描",
                    lines=[l, l],
                    version=1,
                )
                c.execute("INSERT INTO orders VALUES(?,1,?)", (oid, json.dumps(doc)))

    def ask(self, q, after=0, client=None, tid=None):
        return (client or self.web).post(
            "/api/chat/ask", json=dict(id=tid or self.t, question=q, after=after)
        )

    def test_cross_device(self):
        self.assertEqual(
            self.outsider.post("/api/chat/search", json={}).status_code, 401
        )
        t = self.ask("嘉豪买过什么").json()["turns"][0]
        self.assertIn("合计 16斤", t["answer"])
        self.assertIn("另有 1 单待审核", t["answer"])
        self.assertEqual(len(t["refs"]), 2)
        self.assertEqual(self.phone.get("/api/chat/" + self.t).json()["turns"][0], t)
        follow = self.ask("那他最常买什么？", t["seq"], self.phone).json()["turns"][-1]
        self.assertIn("嘉豪", follow["answer"])
        self.assertIn("2 单", follow["answer"])
        self.assertEqual(self.ask("还有呢", t["seq"]).status_code, 409)
        self.assertEqual(
            self.web.post("/api/chat/search", json={"q": "青苹果"}).json()["items"][0][
                "seq"
            ],
            follow["seq"],
        )
        self.assertEqual(
            self.phone.delete(
                "/api/chat/" + self.t + "?after=" + str(t["seq"])
            ).status_code,
            409,
        )
        self.phone.delete(
            "/api/chat/" + self.t + "?after=" + str(follow["seq"])
        ).raise_for_status()
        self.assertEqual(self.web.get("/api/chat/" + self.t).status_code, 404)

    def test_staff_transfer(self):
        from server.catalog import db

        info = dict(username="other", name="李四", role="staff", password=uuid4().hex)
        self.web.post("/api/staff", json=info).raise_for_status()
        self.outsider.post("/api/login", json=info).raise_for_status()
        self.ask("嘉禾买过什么").raise_for_status()
        self.assertEqual(self.outsider.get("/api/chat/" + self.t).status_code, 404)
        self.assertFalse(self.outside_search())
        res = self.ask("嘉豪喜欢买什么", client=self.outsider).json()["turns"][0]
        self.assertNotIn("待审核", res["answer"])
        self.assertEqual({x["id"] for x in res["refs"]}, {"a1", "a2"})
        self.assertTrue(self.outside_search())
        with db() as c:
            c.execute(
                """UPDATE orders SET doc=json_set(doc,'$.assignee',3) WHERE id='a2'"""
            )
        self.assertFalse(self.outside_search())
        self.assertEqual(self.outsider.get("/api/chat/" + self.t).status_code, 404)
        self.assertEqual(self.web.get("/api/chat/" + self.t).status_code, 200)

    def outside_search(self):
        return self.outsider.post("/api/chat/search", json={}).json()["items"]

    def test_bounded_model_input(self):
        from server import chat_plan

        r = self.ask("嘉豪买过什么").json()["turns"][0]
        resp = Mock()
        resp.json.return_value = {
            "choices": [
                {
                    "message": {
                        "content": '{"tool":"preference","customer":"上轮customer"}'
                    }
                }
            ]
        }
        with (
            patch.dict(os.environ, ORDER_ALLOW_EXTERNAL="1", ORIGO_API_KEY="stub"),
            patch.object(chat_plan.httpx, "post", return_value=resp) as post,
        ):
            t = self.ask("他最常买什么？", r["seq"]).json()["turns"][-1]
            self.assertTrue(t["ai"])
            self.assertIn("嘉豪", t["answer"])
            msgs = post.call_args.kwargs["json"]["messages"]
            self.assertEqual(len(msgs), 2)
            for term in ["嘉豪", "青苹果", "去皮", "手机号不外发", "合计 16斤"]:
                self.assertNotIn(term, str(msgs))

    def test_tools(self):
        from server.chat_plan import Plan

        for tool, term in [
            ("goods", "土豆"),
            ("orders", "嘉豪"),
            ("notes", "去皮"),
            ("crew", "公斤"),
            ("pork", "白条"),
            ("transfer", "没有"),
            ("customers", "嘉豪"),
        ]:
            with (
                self.subTest(tool),
                patch(
                    "server.chat_plan.infer",
                    return_value=Plan(
                        tool=tool,
                        start="2026-12-16",
                        product="土豆" if tool == "goods" else "",
                    ),
                ),
            ):
                t = self.ask("查询", tid=str(uuid4())).json()["turns"][-1]
                self.assertIn(term if tool != "crew" else "卸货", t["answer"])

    def test_pages_and_ambiguity(self):
        r = self.ask("嘉买过什么").json()["turns"][0]
        self.assertIn("多个", r["answer"])
        self.assertNotIn("青苹果", r["answer"])
        for _ in range(21):
            page = self.ask("待审核订单", r["seq"]).json()
            r = page["turns"][-1]
        self.assertTrue(page["more"])
        self.assertEqual(len(page["turns"]), 20)
        first = page["turns"][0]["seq"]
        prev = self.phone.get("/api/chat/" + self.t + "?before=" + str(first)).json()
        self.assertEqual(len(prev["turns"]), 2)
        self.assertFalse(prev["more"])

    def test_fallback_respects_named_customer_item_and_transfer(self):
        from server.catalog import db
        from server.chat_plan import Plan

        with db() as c:
            c.execute(
                """UPDATE orders SET doc=json_set(doc,'$.customer','青松小学') WHERE id='a1'"""
            )
            c.execute(
                """UPDATE orders SET doc=json_set(doc,'$.transfer',json(?)) WHERE id='a1'""",
                (
                    json.dumps(
                        dict(
                            item="酸奶",
                            needed=5,
                            received=0,
                            state="调货中",
                            owner="李四",
                        )
                    ),
                ),
            )
        for q in ["青松小学待审核订单", "青松小学买了多少土豆？"]:
            result = self.ask(q, tid=str(uuid4())).json()["turns"][0]
            self.assertFalse(result["refs"], q)
            self.assertNotIn("青苹果", result["answer"])
        with patch(
            "server.chat_plan.infer",
            return_value=Plan(tool="transfer", product="青苹果"),
        ):
            self.assertFalse(
                self.ask("青苹果的调货", tid=str(uuid4())).json()["turns"][0]["refs"]
            )

    def test_search_focus_and_version(self):
        old = self.ask("嘉豪买过什么").json()
        self.assertEqual(
            self.phone.get("/api/chat/" + self.t + "/version").json()["version"],
            old["version"],
        )
        nextpage = self.ask("有哪些待审核订单", old["turns"][0]["seq"]).json()
        self.assertNotEqual(old["version"], nextpage["version"])
        match = self.phone.post("/api/chat/search", json={"q": "合计 16斤"}).json()[
            "items"
        ][0]
        self.assertNotEqual(match["latest"], match["seq"])
        focus = self.phone.get(
            "/api/chat/" + self.t + "?before=" + str(match["seq"] + 1)
        ).json()
        self.assertEqual(focus["turns"], old["turns"])

    def test_plan_month_and_schedule_point(self):
        from server import catalog
        from server.chat_plan import fallback, today
        p = fallback("上海青本月买过多少", {})
        cur = today()
        self.assertEqual(p.start, str(cur.replace(day=1)))
        self.assertEqual(p.end, str(cur))
        with catalog.db() as db:
            db.execute(
                "INSERT OR REPLACE INTO ops_crew VALUES(?,?,?,?)",
                ("2026-12-16", "西门", "06:30", 4),
            )
            doc = json.loads(db.execute("SELECT doc FROM orders WHERE id='a1'").fetchone()[0])
            doc["point"] = "西门"
            doc["date"] = "2026-12-16 06:30"
            db.execute("UPDATE orders SET doc=? WHERE id='a1'", (json.dumps(doc, ensure_ascii=False),))
        from server.chat_plan import Plan
        with patch("server.chat_plan.infer", return_value=Plan(tool="crew", start="2026-12-16")):
            ans = self.ask("12月16日卸货排班", tid=str(uuid4())).json()["turns"][-1]["answer"]
            self.assertIn("西门", ans)
            self.assertIn("已排 4 人", ans)

    def test_numeral_fuzzy_customer_and_thinking(self):
        from server import catalog
        with catalog.db() as db:
            doc = dict(
                id="s6",
                customer="实验小学六",
                assignee=2,
                date="2026-12-18 07:25",
                status="待审核",
                source="阳光平台",
                lines=[dict(name="黄瓜", code="G1", spec="散装", qty=4, unit="斤", raw="黄瓜", note="")],
                version=1,
            )
            db.execute("INSERT INTO orders VALUES('s6',1,?)", (json.dumps(doc, ensure_ascii=False),))
        res = self.web.post(
            "/api/chat/ask",
            json=dict(id=str(uuid4()), question="实验小学6的订单有哪些？", after=0, thinking="deep"),
        )
        res.raise_for_status()
        turn = res.json()["turns"][0]
        self.assertIn("实验小学六", turn["answer"])
        self.assertIn("黄瓜", turn["answer"])
        self.assertEqual(turn["refs"][0]["id"], "s6")
