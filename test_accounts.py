import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient


class TestAccounts(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        db_path = str(Path(self.tmp.name) / "test_accounts.sqlite")
        env = patch.dict(os.environ, {"ORDER_DB": db_path})
        env.start()
        self.addCleanup(env.stop)

        from server import accounts, catalog, directory, main, operations

        catalog.init()
        accounts.init_accounts()
        directory.index_goods()
        operations.init_ops()

        self.app = main.app
        self.admin_creds = {
            "username": "admin1",
            "name": "测试管理员",
            "password": "AdminPass123!",
        }
        self.client = TestClient(self.app)
        self.client.post("/api/setup", json=self.admin_creds).raise_for_status()
        res = self.client.post("/api/login", json=self.admin_creds)
        res.raise_for_status()
        self.admin_token = res.json()["token"]
        self.admin_headers = {"X-Session": self.admin_token}

    def _create_staff(self, username, name, password, role="staff"):
        r = self.client.post(
            "/api/staff",
            headers=self.admin_headers,
            json={
                "username": username,
                "name": name,
                "role": role,
                "password": password,
            },
        )
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def _login(self, username, password):
        c = TestClient(self.app)
        r = c.post("/api/login", json={"username": username, "password": password})
        return c, r

    def test_sunny_source_fidelity_and_workbook_permissions(self):
        from io import BytesIO
        from openpyxl import Workbook, load_workbook

        source = Workbook()
        source.active.append(
            "流水号 食堂 配送日期 品种 采购数量 单位 发货状态 订单状态 单价 订单备注 详情备注 指标说明".split()
        )
        source.active.append(
            [
                "fake-987",
                "虚构甲小学",
                "2026-12-18",
                "土豆",
                15,
                "斤",
                "待发货",
                "正常",
                9876.54,
                "虚构甲小学送达",
                "去皮",
                "单价9876.54元",
            ]
        )
        buf = BytesIO()
        source.save(buf)
        files = {"file": ("test.xlsx", buf.getvalue())}
        for expected in (1, 0):
            result = self.client.post("/api/import", files=files)
            result.raise_for_status()
            self.assertEqual(result.json()["created"], expected)
        order = next(
            o
            for o in self.client.get("/api/orders").json()
            if o["source"] == "阳光平台"
        )
        self.assertIn("详情备注：去皮", order["lines"][0]["note"])
        ids = [order["id"]]
        result = self.client.post("/api/workbook", json=ids)
        result.raise_for_status()
        book = load_workbook(BytesIO(result.content))
        self.assertEqual(book.sheetnames, ["订单汇总", "商品明细", "阳光对账"])
        self.assertEqual(book["阳光对账"]["A2"].value,"fake-987")
        self.assertEqual(order["customer"],"虚构甲小学")
        self.assertEqual(order["original"][0]["订单备注"],"虚构甲小学送达")
        self.assertEqual(book["阳光对账"]["B2"].value,"虚构甲小学")
        self.assertEqual(book["阳光对账"]["U2"].value,9876.54)
        self._create_staff("demo_staff", "测试员工", "test-password")
        staff, login = self._login("demo_staff", "test-password")
        login.raise_for_status()
        self.assertEqual(staff.post("/api/import", files=files).status_code, 403)
        self.assertEqual(staff.post("/api/workbook", json=ids).status_code, 403)

    def test_setup_and_login_flow(self):
        # 重复初始化应被拒绝
        r = self.client.post("/api/setup", json=self.admin_creds)
        self.assertEqual(r.status_code, 409)

        # 未登录访问受保护接口应返回 401
        anon = TestClient(self.app)
        self.assertEqual(anon.get("/api/me").status_code, 401)
        self.assertEqual(anon.get("/api/orders").status_code, 401)

        # 错误密码登录应返回 401
        _, bad = self._login("admin1", "WrongPass123!")
        self.assertEqual(bad.status_code, 401)

        # 登录后可访问 /api/me，登出后原 token 失效
        c, ok = self._login("admin1", self.admin_creds["password"])
        self.assertEqual(ok.status_code, 200)
        token = ok.json()["token"]
        self.assertEqual(
            c.get("/api/me", headers={"X-Session": token}).status_code, 200
        )
        self.assertEqual(
            c.post("/api/logout", headers={"X-Session": token}).status_code, 200
        )
        self.assertEqual(
            c.get("/api/me", headers={"X-Session": token}).status_code, 401
        )

    def test_isolation_and_privilege_guards(self):
        s1 = self._create_staff("staff_a", "员工甲", "StaffPassA1!")
        s2 = self._create_staff("staff_b", "员工乙", "StaffPassB1!")

        c1, r1 = self._login("staff_a", "StaffPassA1!")
        c2, r2 = self._login("staff_b", "StaffPassB1!")
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r2.status_code, 200)
        h1 = {"X-Session": r1.json()["token"]}
        h2 = {"X-Session": r2.json()["token"]}

        # 普通员工不可越权管理员工、分派订单、修改目录或排班
        self.assertEqual(
            c1.post(
                "/api/staff",
                headers=h1,
                json={
                    "username": "x",
                    "name": "越权",
                    "role": "staff",
                    "password": "Password123!",
                },
            ).status_code,
            403,
        )
        self.assertEqual(
            c1.patch(
                f"/api/staff/{s2['id']}", headers=h1, json={"name": "改名"}
            ).status_code,
            403,
        )
        self.assertEqual(
            c1.post(
                "/api/assign", headers=h1, json={"ids": ["o1"], "assignee": s2["id"]}
            ).status_code,
            403,
        )
        self.assertEqual(
            c1.post(
                "/api/directory",
                headers=h1,
                json={"code": "T001", "name": "测试", "unit": "箱"},
            ).status_code,
            403,
        )
        self.assertEqual(
            c1.post(
                "/api/crew",
                headers=h1,
                json={
                    "date": "2026-12-20",
                    "point": "东区食堂",
                    "slot": "06:30",
                    "crew": 2,
                },
            ).status_code,
            403,
        )

        # 员工甲创建并确认订单，仅甲和管理员可见；乙不可读写或导出
        order_payload = {
            "id": "ord-iso-1",
            "customer": "测试食堂",
            "date": "2026-12-20 06:30",
            "source": "扫描",
            "status": "已确认",
            "version": 0,
            "lines": [
                {
                    "raw": "土豆 2 袋",
                    "name": "土豆",
                    "spec": "5 kg",
                    "code": "D005",
                    "unit": "袋",
                    "qty": 2,
                    "resolved": True,
                }
            ],
        }
        saved = c1.post("/api/orders", headers=h1, json=order_payload)
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()["assignee"], s1["id"])

        self.assertEqual(
            [o["id"] for o in c1.get("/api/orders", headers=h1).json()], ["ord-iso-1"]
        )
        self.assertEqual(c2.get("/api/orders", headers=h2).json(), [])
        self.assertIn(
            "ord-iso-1",
            [
                o["id"]
                for o in self.client.get(
                    "/api/orders", headers=self.admin_headers
                ).json()
            ],
        )

        # 员工乙尝试覆盖或导出甲的订单应被拒绝
        tamper = saved.json()
        tamper["customer"] = "越权修改"
        self.assertEqual(
            c2.post("/api/orders", headers=h2, json=tamper).status_code, 403
        )
        self.assertEqual(c2.get("/api/export/ord-iso-1", headers=h2).status_code, 403)

        # 管理员分派给员工乙后，乙可见且甲不再可见
        assign_res = self.client.post(
            "/api/assign",
            headers=self.admin_headers,
            json={"ids": ["ord-iso-1"], "assignee": s2["id"]},
        )
        self.assertEqual(assign_res.status_code, 200)
        self.assertEqual(c1.get("/api/orders", headers=h1).json(), [])
        self.assertEqual(
            [o["id"] for o in c2.get("/api/orders", headers=h2).json()], ["ord-iso-1"]
        )

    def test_deactivate_handover_and_password_change(self):
        s1 = self._create_staff("staff_hand1", "交接甲", "HandPass1!")
        s2 = self._create_staff("staff_hand2", "交接乙", "HandPass2!")

        c1, r1 = self._login("staff_hand1", "HandPass1!")
        self.assertEqual(r1.status_code, 200)
        h1 = {"X-Session": r1.json()["token"]}

        # 交接甲创建已确认且带进行中调货的订单
        order_payload = {
            "id": "ord-hand-1",
            "customer": "交接测试食堂",
            "date": "2026-12-21 06:30",
            "source": "政企",
            "status": "已确认",
            "version": 0,
            "lines": [
                {
                    "raw": "无糖酸奶 10 箱",
                    "name": "无糖酸奶",
                    "spec": "200 g × 12 盒",
                    "code": "D001",
                    "unit": "箱",
                    "qty": 10,
                    "resolved": True,
                }
            ],
            "transfer": {
                "item": "无糖酸奶",
                "needed": 4,
                "received": 0,
                "location": "",
                "owner": "交接甲",
                "state": "调货中",
                "note": "发起调货",
            },
        }
        self.assertEqual(
            c1.post("/api/orders", headers=h1, json=order_payload).status_code, 200
        )

        # 停用仍有未完结任务的员工时未指定接收人应返回 409
        no_target = self.client.patch(
            f"/api/staff/{s1['id']}",
            headers=self.admin_headers,
            json={"active": False},
        )
        self.assertEqual(no_target.status_code, 409)

        # 指定接收人停用后：任务与调货跟进人移交，且原员工会话立即失效、不可再登录
        deact = self.client.patch(
            f"/api/staff/{s1['id']}",
            headers=self.admin_headers,
            json={"active": False, "transferTo": s2["id"]},
        )
        self.assertEqual(deact.status_code, 200, deact.text)
        self.assertFalse(deact.json()["active"])
        self.assertEqual(c1.get("/api/me", headers=h1).status_code, 401)
        _, relogin = self._login("staff_hand1", "HandPass1!")
        self.assertEqual(relogin.status_code, 401)

        c2, r2 = self._login("staff_hand2", "HandPass2!")
        self.assertEqual(r2.status_code, 200)
        h2 = {"X-Session": r2.json()["token"]}
        orders_s2 = c2.get("/api/orders", headers=h2).json()
        self.assertEqual(len(orders_s2), 1)
        self.assertEqual(orders_s2[0]["assignee"], s2["id"])
        self.assertEqual(orders_s2[0]["transfer"]["owner"], "交接乙")

        # 修改密码后旧会话全部失效，必须使用新密码登录
        bad_pw = c2.post(
            "/api/password",
            headers=h2,
            json={"old": "WrongOld1!", "password": "NewPass222!"},
        )
        self.assertEqual(bad_pw.status_code, 400)
        ok_pw = c2.post(
            "/api/password",
            headers=h2,
            json={"old": "HandPass2!", "password": "NewPass222!"},
        )
        self.assertEqual(ok_pw.status_code, 200)
        self.assertEqual(c2.get("/api/me", headers=h2).status_code, 401)
        _, old_login = self._login("staff_hand2", "HandPass2!")
        self.assertEqual(old_login.status_code, 401)
        _, new_login = self._login("staff_hand2", "NewPass222!")
        self.assertEqual(new_login.status_code, 200)

    def test_deactivate_ignores_signed_off_delivery(self):
        s3 = self.client.post(
            "/api/staff",
            headers=self.admin_headers,
            json={"username": "staff_done", "name": "已完结", "password": "DonePass1!", "role": "staff"},
        ).json()
        c3, r3 = self._login("staff_done", "DonePass1!")
        h3 = {"X-Session": r3.json()["token"]}
        order = {
            "id": "ord-signed-off",
            "customer": "东区食堂",
            "date": "2026-12-20 06:30",
            "source": "政企",
            "status": "已确认",
            "version": 0,
            "lines": [{"raw": "土豆 2袋", "name": "土豆", "spec": "5 kg", "code": "D005", "unit": "袋", "qty": 2, "resolved": True}],
            "transfer": None,
        }
        saved = c3.post("/api/orders", headers=h3, json=order).json()
        from server import catalog
        with catalog.db() as db:
            saved["delivery"] = {"state": "已签收", "issued": True, "accepted": [2], "history": []}
            db.execute("UPDATE orders SET doc=? WHERE id=?", (json.dumps(saved, ensure_ascii=False), saved["id"]))
        res = self.client.patch(
            f"/api/staff/{s3['id']}",
            headers=self.admin_headers,
            json={"active": False},
        )
        self.assertEqual(res.status_code, 200, res.text)
        self.assertFalse(res.json()["active"])
