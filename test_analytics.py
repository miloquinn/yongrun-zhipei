import os
import secrets
import tempfile
import unittest
from unittest.mock import patch
from fastapi.testclient import TestClient


class AnalyticsTests(unittest.TestCase):
    def setUp(self):
        td = tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)
        env = patch.dict(os.environ, ORDER_DB=td.name + "/analytics.db")
        env.start()
        self.addCleanup(env.stop)
        from server import main, accounts, catalog, operations, directory, fulfil

        catalog.init()
        accounts.init_accounts()
        operations.init_ops()
        fulfil.init()
        directory.index_goods()
        with catalog.db() as conn:
            conn.execute("DELETE FROM orders")
        self.c = TestClient(main.app)
        self.admin_creds = dict(username="boss", name="张三", password=secrets.token_hex(12))
        self.c.post("/api/setup", json=self.admin_creds).raise_for_status()
        self.c.post("/api/login", json=self.admin_creds).raise_for_status()

        # Seed orders: 2 confirmed + 1 pending + 1 draft
        self.c.post(
            "/api/orders",
            json=dict(
                id="o1",
                source="政企",
                status="已确认",
                customer="实验学校食堂",
                date="2026-12-20 06:30",
                lines=[
                    dict(name="五花肉", code="D004", unit="斤", spec="散装", qty=40, raw="五花肉", note="挑精切块", resolved=True),
                    dict(name="土豆", code="D005", unit="袋", spec="5 kg", qty=5, raw="土豆", resolved=True),
                ],
            ),
        ).raise_for_status()
        self.c.post(
            "/api/orders",
            json=dict(
                id="o2",
                source="扫描",
                status="已确认",
                customer="园区职工食堂",
                date="2026-12-21 06:30",
                lines=[
                    dict(name="土豆", code="D005", unit="袋", spec="5 kg", qty=10, raw="土豆", resolved=True),
                    dict(name="无糖酸奶", code="D001", unit="箱", spec="200 g × 12 盒", qty=3, raw="酸奶", resolved=True),
                ],
            ),
        ).raise_for_status()
        self.c.post(
            "/api/orders",
            json=dict(
                id="o3",
                source="扫描",
                status="待审核",
                customer="实验学校食堂",
                date="2026-12-22 06:30",
                lines=[dict(name="五花肉", code="D004", unit="斤", spec="散装", qty=20, raw="五花肉", note="切小块", resolved=True)],
            ),
        ).raise_for_status()
        self.c.post(
            "/api/orders",
            json=dict(
                id="o4",
                source="政企",
                status="草稿",
                customer="测试草稿客户",
                date="2026-12-22 06:30",
                lines=[dict(name="土豆", code="D005", unit="袋", spec="5 kg", qty=99, raw="土豆", resolved=True)],
            ),
        ).raise_for_status()

    def test_sales_ranking_and_scope_filter(self):
        active = self.c.get("/api/analytics?scope=active").json()
        # Draft order excluded; 3 active orders included
        self.assertEqual(active["summary"]["orders"], 3)
        self.assertEqual(active["summary"]["confirmed"], 2)
        self.assertEqual(active["summary"]["customers"], 2)
        top = active["sales"]["topProducts"]
        self.assertEqual(top[0]["code"], "D004")  # 五花肉 2 orders, 60 jin (higher amount) or D005 2 orders
        by_code = {p["code"]: p for p in top}
        self.assertEqual(by_code["D005"]["orderCount"], 2)
        self.assertEqual(by_code["D005"]["totalQty"], 15)
        self.assertEqual(by_code["D005"]["customerCount"], 2)
        self.assertEqual(by_code["D004"]["totalQty"], 60)

        confirmed = self.c.get("/api/analytics?scope=confirmed").json()
        self.assertEqual(confirmed["summary"]["orders"], 2)
        by_code_c = {p["code"]: p for p in confirmed["sales"]["topProducts"]}
        self.assertEqual(by_code_c["D004"]["totalQty"], 40)

    def test_customer_mindmap_and_relation_graph(self):
        data = self.c.get("/api/analytics?scope=active").json()
        custs = {c["name"]: c for c in data["preferences"]["customers"]}
        school = custs["实验学校食堂"]
        self.assertEqual(school["orders"], 2)
        pork_cat = next(c for c in school["topCategories"] if c["name"] == "生鲜肉禽")
        pork_item = pork_cat["items"][0]
        self.assertEqual(pork_item["name"], "五花肉")
        self.assertEqual(pork_item["count"], 2)
        self.assertIn("挑精切块", pork_item["notes"])

        graph = data["preferences"]["graph"]
        self.assertTrue(any(n["label"] == "实验学校食堂" for n in graph["customers"]))
        self.assertTrue(any(n["label"] == "土豆" for n in graph["products"]))
        self.assertTrue(any(e["kind"] == "cust-cat" for e in graph["edges"]))
        self.assertTrue(any(e["kind"] == "cat-prod" for e in graph["edges"]))
        self.assertTrue(any(e["kind"] == "cust-prod" for e in graph["edges"]))

    def test_staff_visibility_isolation(self):
        staff_pwd = secrets.token_hex(12)
        self.c.post("/api/staff", json=dict(username="s1", name="李四", role="staff", password=staff_pwd)).raise_for_status()
        self.c.post("/api/logout", json={}).raise_for_status()
        self.c.post("/api/login", json=dict(username="s1", password=staff_pwd)).raise_for_status()
        # Staff has no assigned orders yet
        res = self.c.get("/api/analytics?scope=active").json()
        self.assertEqual(res["summary"]["orders"], 0)
        self.assertEqual(res["sales"]["topProducts"], [])


if __name__ == "__main__":
    unittest.main()
