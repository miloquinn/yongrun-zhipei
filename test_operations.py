import json
import os
import sys
import tempfile
import types
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from fastapi import FastAPI, Header, HTTPException
from fastapi.testclient import TestClient


def _build_test_app():
    tmp = tempfile.TemporaryDirectory()
    os.environ["ORDER_DB"] = str(Path(tmp.name) / "test_ops.sqlite")

    from server import catalog

    catalog.init()

    def setup_dependencies():
        stub = types.ModuleType("server.accounts")
        users = {
            "admin-token": {
                "id": 1,
                "username": "admin",
                "name": "管理员",
                "role": "admin",
                "active": True,
            },
            "staff-token": {
                "id": 2,
                "username": "staff1",
                "name": "张员工",
                "role": "staff",
                "active": True,
            },
            "staff2-token": {
                "id": 3,
                "username": "staff2",
                "name": "李员工",
                "role": "staff",
                "active": True,
            },
        }

        def current(x_session: str | None = Header(default=None, alias="X-Session")):
            if not x_session or x_session not in users:
                raise HTTPException(401, "未登录")
            return users[x_session]

        def admin(x_session: str | None = Header(default=None, alias="X-Session")):
            u = current(x_session)
            if u.get("role") != "admin":
                raise HTTPException(403, "需要管理员权限")
            return u

        from server import accounts

        app.dependency_overrides[accounts.current] = current
        app.dependency_overrides[accounts.admin] = admin

    from server.operations import init_ops, router

    init_ops()
    app = FastAPI()
    setup_dependencies()
    app.include_router(router)
    return tmp, catalog, TestClient(app)


class TestOperations(unittest.TestCase):
    def setUp(self):
        from unittest.mock import patch

        env = patch.dict(os.environ)
        env.start()
        self.addCleanup(env.stop)
        self.tmp, self.catalog, self.client = _build_test_app()
        with self.catalog.db() as c:
            c.execute("DELETE FROM orders")
            orders = [
                # Confirmed order on 2026-12-20 06:30 assigned to staff 2
                {
                    "id": "ord-1",
                    "customer": "东区示范食堂",
                    "date": "2026-12-20 06:30",
                    "source": "手工",
                    "status": "已确认",
                    "version": 1,
                    "assignee": 2,
                    "lines": [
                        {
                            "raw": "五花肉 40 斤",
                            "name": "五花肉",
                            "spec": "散装",
                            "code": "D004",
                            "unit": "斤",
                            "qty": 40,
                            "resolved": True,
                        },
                        {
                            "raw": "土豆 2 袋",
                            "name": "土豆",
                            "spec": "5 kg",
                            "code": "D005",
                            "unit": "袋",
                            "qty": 2,
                            "resolved": True,
                        },
                        {
                            "raw": "鲜鸡蛋 2 盒",
                            "name": "鲜鸡蛋",
                            "spec": "30 枚",
                            "code": "D006",
                            "unit": "盒",
                            "qty": 2,
                            "resolved": True,
                        },
                    ],
                },
                # Same customer + slot, different order -> merged into same unloading group
                {
                    "id": "ord-2",
                    "customer": "东区示范食堂",
                    "date": "2026-12-20 06:30",
                    "source": "手工",
                    "status": "待审核",
                    "version": 1,
                    "assignee": 3,
                    "lines": [
                        {
                            "raw": "胡萝卜 280 公斤",
                            "name": "胡萝卜",
                            "spec": "散装",
                            "code": "D007",
                            "unit": "公斤",
                            "qty": 280,
                            "resolved": True,
                        },
                        {
                            "raw": "无糖酸奶 10 箱",
                            "name": "无糖酸奶",
                            "spec": "200 g × 12 盒",
                            "code": "D001",
                            "unit": "箱",
                            "qty": 10,
                            "resolved": True,
                        },
                    ],
                },
                # Confirmed order on 2026-12-21 without slot -> slot 待定; includes pork cuts + ambiguous pork
                {
                    "id": "ord-3",
                    "customer": "南区示范食堂",
                    "date": "2026-12-21",
                    "source": "手工",
                    "status": "已确认",
                    "version": 1,
                    "assignee": 2,
                    "lines": [
                        {
                            "raw": "前腿肉 10 公斤",
                            "name": "前腿肉",
                            "spec": "",
                            "code": "",
                            "unit": "kg",
                            "qty": 10,
                            "resolved": True,
                        },
                        {
                            "raw": "小排 5000 克",
                            "name": "小排",
                            "spec": "",
                            "code": "",
                            "unit": "g",
                            "qty": 5000,
                            "resolved": True,
                        },
                        {
                            "raw": "猪蹄 5 斤",
                            "name": "猪蹄",
                            "spec": "",
                            "code": "",
                            "unit": "斤",
                            "qty": 5,
                            "resolved": True,
                        },
                        {
                            "raw": "后腿肉 0 斤",
                            "name": "后腿肉",
                            "spec": "",
                            "code": "",
                            "unit": "斤",
                            "qty": 0,
                            "resolved": True,
                        },
                    ],
                },
                # Draft order should be excluded from unloading
                {
                    "id": "ord-draft",
                    "customer": "草稿食堂",
                    "date": "2026-12-20 08:00",
                    "source": "手工",
                    "status": "草稿",
                    "version": 1,
                    "assignee": 2,
                    "lines": [
                        {
                            "raw": "大白菜 100 公斤",
                            "name": "大白菜",
                            "spec": "",
                            "code": "",
                            "unit": "公斤",
                            "qty": 100,
                            "resolved": False,
                        },
                    ],
                },
            ]
            for o in orders:
                c.execute(
                    "INSERT INTO orders(id, version, doc) VALUES(?,?,?)",
                    (o["id"], o["version"], json.dumps(o, ensure_ascii=False)),
                )

    def tearDown(self):
        self.tmp.cleanup()

    def test_auth_and_staff_isolation(self):
        self.assertEqual(self.client.get("/api/ops").status_code, 401)
        res = self.client.get("/api/ops", headers={"X-Session": "staff-token"})
        self.assertEqual(res.status_code, 200)
        data = res.json()
        # Staff does not receive global pork settings
        self.assertEqual(data["pork"], [])
        self.assertEqual(data["heads"], 0)
        # Staff only sees orders assigned to id=2 (ord-1, ord-3; ord-draft excluded)
        all_ids = [oid for u in data["unloading"] for oid in u["ids"]]
        self.assertEqual(set(all_ids), {"ord-1", "ord-3"})
        # Staff cannot update crew or pork
        self.assertEqual(
            self.client.post(
                "/api/crew",
                headers={"X-Session": "staff-token"},
                json={
                    "date": "2026-12-20",
                    "point": "东区示范食堂",
                    "slot": "06:30",
                    "crew": 2,
                },
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/api/pork",
                headers={"X-Session": "staff-token"},
                json={"day": "2026-12-20", "heads": 3, "pork": []},
            ).status_code,
            403,
        )

    def test_admin_unloading_merge_and_crew(self):
        # Save crew first
        r = self.client.post(
            "/api/crew",
            headers={"X-Session": "admin-token"},
            json={
                "date": "2026-12-20",
                "point": "东区示范食堂",
                "slot": "06:30",
                "crew": 2,
            },
        )
        self.assertEqual(r.status_code, 200)

        data = self.client.get("/api/ops", headers={"X-Session": "admin-token"}).json()
        # Default day is earliest confirmed order day: 2026-12-20
        self.assertEqual(data["day"], "2026-12-20")
        self.assertEqual(len(data["unloading"]), 2)

        east = next(u for u in data["unloading"] if u["point"] == "东区示范食堂")
        # ord-1: 40斤(20kg) + 2袋*5kg(10kg) + 鲜鸡蛋(missing=1)
        # ord-2: 280kg + 10箱*(200g*12=2.4kg -> 24kg) = 304kg
        # total kg = 334.0, unloading is scheduled manually
        self.assertEqual(east["slot"], "06:30")
        self.assertEqual(east["kg"], 334.0)
        self.assertEqual(east["missing"], 1)
        self.assertEqual(east["needed"], 0)
        self.assertEqual(east["crew"], 2)
        self.assertEqual(set(east["ids"]), {"ord-1", "ord-2"})

        south = next(u for u in data["unloading"] if u["point"] == "南区示范食堂")
        self.assertEqual(south["slot"], "待定")
        # 10kg + 5000g(5kg) + 5斤(2.5kg) = 17.5kg; qty=0 counts as missing=1
        self.assertEqual(south["kg"], 17.5)
        self.assertEqual(south["missing"], 1)
        self.assertEqual(south["needed"], 0)

        # Staff cannot see admin crew count
        staff_data = self.client.get(
            "/api/ops", headers={"X-Session": "staff-token"}
        ).json()
        staff_east = next(
            u for u in staff_data["unloading"] if u["point"] == "东区示范食堂"
        )
        self.assertEqual(staff_east["crew"], 0)

    def test_pork_needs_rates_and_save(self):
        # Day 2026-12-20 has 五花肉 40 斤
        d1 = self.client.get(
            "/api/ops?day=2026-12-20", headers={"X-Session": "admin-token"}
        ).json()
        pork_map = {x["name"]: x for x in d1["pork"]}
        self.assertEqual([x["rate"] for x in d1["pork"]], [16.5,6.25,8.75,8.75,22,14,3.75,1.25,4,1.25,3,2.5,3])
        self.assertEqual(sum(i["rate"] for i in d1["pork"]), 95)
        self.assertEqual(pork_map["五花肉"]["need"], 40.0)
        self.assertEqual(pork_map["五花肉"]["rate"], 14.0)
        self.assertEqual(d1["unmapped"], 0)

        # Save pork params on 2026-12-21 (has 前腿 10kg=20斤, 小排 5000g=10斤, 猪蹄 mapped, 后腿 qty=0 unmapped)
        save_res = self.client.post(
            "/api/pork",
            headers={"X-Session": "admin-token"},
            json={
                "day": "2026-12-21",
                "heads": 5,
                "pork": [
                    {"name": "前腿", "stock": 12.5, "arrival": 8, "rate": 19},
                    {"name": "五花", "stock": 3, "arrival": 0, "rate": 14},
                ],
            },
        )
        self.assertEqual(save_res.status_code, 200)

        d2 = self.client.get(
            "/api/ops?day=2026-12-21", headers={"X-Session": "admin-token"}
        ).json()
        self.assertEqual(d2["heads"], 5)
        self.assertEqual(d2["unmapped"], 1)
        p2 = {x["name"]: x for x in d2["pork"]}
        self.assertEqual(
            {k:v for k,v in p2["前腿"].items() if k not in ("price","factor")},
            {"name": "前腿", "rate": 19.0, "need": 20.0, "stock": 12.5, "arrival": 8.0},
        )
        self.assertEqual(
            {k:v for k,v in p2["小排"].items() if k not in ("price","factor")},
            {"name": "小排", "rate": 6.25, "need": 10.0, "stock": 0.0, "arrival": 0.0},
        )

        self.assertEqual(p2["猪爪"]["need"], 5)
        self.assertEqual(p2["五花肉"]["stock"], 3)

        # Half-head step (0.5) accepted; invalid fraction rejected
        half = self.client.post(
            "/api/pork",
            headers={"X-Session": "admin-token"},
            json={"day": "2026-12-21", "heads": 1.5, "pork": []},
        )
        self.assertEqual(half.status_code, 200)
        self.assertEqual(half.json()["heads"], 1.5)
        d3 = self.client.get("/api/ops?day=2026-12-21", headers={"X-Session": "admin-token"}).json()
        self.assertEqual(d3["heads"], 1.5)
        bad = self.client.post(
            "/api/pork",
            headers={"X-Session": "admin-token"},
            json={"day": "2026-12-21", "heads": 1.3, "pork": []},
        )
        self.assertEqual(bad.status_code, 400)

    def test_standard_and_legacy(self):
        h = {"X-Session": "admin-token"}
        day = "2026-12-20"
        read = lambda: self.client.get("/api/ops?day="+day, headers=h).json()
        config = read()["standard"]
        config["whole"] = 9
        post = lambda: self.client.post("/api/pork-standard", headers=h, json=config)
        self.assertEqual(self.client.post("/api/pork-standard", headers={"X-Session":"staff-token"}, json=config).status_code,403)
        self.assertEqual(post().status_code,200)
        self.assertEqual(read()["whole"],9)
        config["pork"][0]["rate"] = 30
        self.assertEqual(post().status_code,400)
        with self.catalog.db() as c:
            c.execute("INSERT INTO ops_pork VALUES(?,?,?)", (day,2,json.dumps([dict(name="五花", rate=14, stock=4),dict(name="前腿",rate=18)])))
        data = read()
        self.assertTrue(data["legacy"])
        self.assertEqual(data["pork"][5]["stock"],4)
        self.assertEqual(data["pork"][0]["rate"],16.5)

    def test_cuts_and_packs(self):
        from server.operations import CUTS, _match_pork_cut, _line_weight_kg
        for name,*_ in CUTS:
            self.assertEqual(_match_pork_cut(name),name)
        for name in ("猪前腿骨","猪后腿骨","猪脚姜","牛前腿","鸡爪","五花肉小排","猪排骨"):
            self.assertIsNone(_match_pork_cut(name))
        for unit,kg in (("箱",5),("包",.5)):
            self.assertEqual(_line_weight_kg(dict(unit=unit,spec="500g/包×10包/箱",qty=1)),kg)
        self.assertAlmostEqual(_line_weight_kg(dict(unit="杯",spec="100 g × 24 杯",qty=1)),0.1)
        self.assertAlmostEqual(_line_weight_kg(dict(unit="箱",spec="1 kg × 6 桶",qty=1)),6.0)

    def test_default_day_tomorrow_when_no_confirmed_orders(self):
        with self.catalog.db() as c:
            c.execute("DELETE FROM orders")
        data = self.client.get("/api/ops", headers={"X-Session": "admin-token"}).json()
        expected = (datetime.now().astimezone() + timedelta(days=1)).strftime(
            "%Y-%m-%d"
        )
        self.assertEqual(data["day"], expected)
        self.assertEqual(data["unloading"], [])


if __name__ == "__main__":
    unittest.main()
