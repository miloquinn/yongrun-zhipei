import json, unittest, os, tempfile, atexit
from unittest.mock import patch

# 先指向临时库再导入服务，避免触碰日常使用的 local.sqlite
_home = tempfile.TemporaryDirectory()
atexit.register(_home.cleanup)
os.environ.setdefault("ORDER_DB", _home.name + "/import.sqlite")

from server import review
from server.main import Order
from server.catalog import db, init
from server.directory import index_goods


class TestReview(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        env = patch.dict(os.environ, ORDER_DB=temp.name + "/review.sqlite")
        env.start()
        self.addCleanup(env.stop)
        init()
        index_goods()
        with db() as c:
            for code, name in [("A", "鲜香菇"), ("B", "鲜香菇片")]:
                d = dict(
                    name=name,
                    code=code,
                    spec="500克",
                    brand="",
                    barcode="",
                    unit="斤",
                    fields={},
                    public_food=True,
                )
                c.execute(
                    "insert into goods values(?,?,?,1,?)",
                    (code, name, "", json.dumps(d)),
                )
        self.o = Order(
            id="new",
            customer="客户隐私",
            date="明天",
            source="扫描",
            status="草稿",
            lines=[
                dict(name="鲜香菇", raw="原文隐私", qty=3, unit="斤", note="电话隐私"),
                dict(raw="已核对", name="鲜香菇", resolved=True),
            ],
        )

    def test_choice(self):
        with patch("server.review.decisions", return_value={0: (0, False)}) as calls:
            rows = review.review(self.o)
            self.assertNotIn("隐私", str(calls.call_args))
            self.assertEqual([r["level"] for r in rows], ["high"])
            self.assertFalse(self.o.lines[0].resolved)
            self.o.lines[0].unit = "袋"
            self.assertEqual(review.review(self.o)[0]["level"], "check")
        with db() as c:
            self.assertEqual(c.execute("select count(*) from orders").fetchone()[0], 0)

    def test_failure(self):
        with patch("server.review.decisions", return_value={}):
            self.assertEqual(review.review(self.o)[0]["level"], "check")
        with patch("server.review.decisions", return_value={0: (-1, True)}):
            self.assertEqual(review.review(self.o)[0]["pick"], -1)

    def test_schema(self):
        with (
            patch.dict(os.environ, ORIGO_API_KEY="fake", ORDER_ALLOW_EXTERNAL="1"),
            patch("server.review.httpx.post") as post,
        ):
            post.return_value.json.return_value = {
                "choices": [
                    {"message": {"content": '{"rows":[[1,999,0],[2,0,0],[3,0,0]]}'}}
                ]
            }
            self.assertEqual(
                review.decisions([[1, "a", [], [1]], [2, "b", [], [2]]]), {2: (0, False)}
            )

    def test_ownership(self):
        from fastapi import HTTPException

        self.o.assignee = 2
        self.o.version = 1
        with db() as c:
            c.execute(
                "insert into orders values(?,?,?)", ("new", 1, self.o.model_dump_json())
            )
        with patch(
            "server.review.accounts.current", return_value=dict(id=3, role="staff")
        ):
            with self.assertRaises(HTTPException) as e:
                review.review(self.o)
            self.assertEqual(e.exception.status_code, 403)
        self.o.version = 2
        with patch(
            "server.review.accounts.current", return_value=dict(id=2, role="staff")
        ):
            with self.assertRaises(HTTPException) as e:
                review.review(self.o)
            self.assertEqual(e.exception.status_code, 409)
