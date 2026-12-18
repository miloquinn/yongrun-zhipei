import io
import os
import sqlite3
import unittest
from contextlib import closing
from unittest.mock import patch

from fastapi import HTTPException, UploadFile
from openpyxl import Workbook
from PIL import Image

from server import menu


def workbook(*rows):
    book = Workbook()
    for row in rows:
        book.active.append(row)
    out = io.BytesIO()
    book.save(out)
    out.seek(0)
    return UploadFile(out, filename="menu.xlsx")


class MenuTests(unittest.TestCase):
    def test_excel(self):
        file = workbook(
            ["午餐"],
            ["菜品", "食材", "人均用量（克）", "净料率"],
            ["红烧肉", "五花肉", 80, "90%"],
            [None, "土豆", 60, 0.85],
            ["青菜", None, None, None],
        )
        with patch("server.menu.request_model") as ai:
            rows = menu.read_menu(file).rows
            ai.assert_not_called()
        self.assertEqual(
            (rows[1].dish, rows[1].grams, rows[1].yield_pct), ("红烧肉", 60, 85)
        )
        self.assertIsNone(rows[2].grams)

    def test_meals_and_portions(self):
        file = workbook(
            ["日期", "餐次", "菜名", "份数", "原料", "克/人", "净料率", "加工要求"],
            ["2026-12-18", "午餐", "红烧肉", 70, "五花肉", 80, "90%", "切块"],
            [None, None, None, None, "土豆", 50, 0.8, "带皮"],
            [None, "晚餐", "炒肉", 30, "五花肉", 60, 1, "切片"],
            ["2026-12-19", "早餐", "面条", None, "五花肉", 10, 90, None],
        )
        a, b, c, d = menu.read_menu(file).rows
        self.assertEqual(
            (a.servings, b.servings, c.servings, d.servings), (70, 70, 30, None)
        )
        self.assertEqual((b.day, b.meal, b.prep), ("2026-12-18", "午餐", "带皮"))
        self.assertEqual((c.meal, c.prep, c.yield_pct), ("晚餐", "切片", 100))

    def test_standard_percentages_do_not_need_ai(self):
        f = workbook(
            ["菜名", "原料", "克/人", "净料率"],
            ["蒸蛋", "鸡蛋", 40, 1],
            ["炒蛋", "鸡蛋", 45, 0.9],
        )
        with patch("server.menu.request_model") as ai:
            r = menu.read_menu(f, ai=True, approved=True)
            ai.assert_not_called()
            self.assertEqual([x.yield_pct for x in r.rows], [100, 90])

    def test_no_cross_meal_inheritance(self):
        file = workbook(
            ["餐次", "菜名", "原料"], ["午餐", "蒸蛋", "鸡蛋"], ["晚餐", None, "肉末"]
        )
        with self.assertRaises(HTTPException):
            menu.read_menu(file)

    def test_ai_requires_permission(self):
        with (
            patch("server.menu.request_model") as ai,
            patch("server.menu.read_document") as vision,
        ):
            for file in (
                workbook(["午餐"]),
                UploadFile(io.BytesIO(b""), filename="pic.png"),
            ):
                with self.assertRaises(HTTPException) as err:
                    menu.read_menu(file, ai=True)
                self.assertEqual(err.exception.status_code, 403)
            ai.assert_not_called()
            vision.assert_not_called()

    def test_external_response_with_synthetic_image_and_table(self):
        buf = io.BytesIO()
        Image.new("RGB", (24, 24), "white").save(buf, "PNG")
        buf.seek(0)
        with (
            patch.dict(os.environ, ORDER_ALLOW_EXTERNAL="1", ORIGO_API_KEY="dummy"),
            patch("server.vision.httpx.Client") as client,
        ):
            post = client.return_value.__enter__.return_value.post
            post.return_value.json.return_value = {
                "choices": [
                    {"message": {"content": '{"rows":[{"dish":"清炒上海青"}]}'}}
                ]
            }
            for f in [
                UploadFile(buf, filename="menu.png"),
                workbook(["午餐"], ["清炒上海青"]),
            ]:
                result = menu.read_menu(f, ai=True, approved=True)
                self.assertEqual(result.rows[0].dish, "清炒上海青")
                self.assertIsNone(result.rows[0].grams)
            self.assertEqual(post.call_count, 2)

    def test_missing_or_invalid(self):
        for f in [
            workbook(["金额"], [12]),
            workbook(["菜名", "净料率"], ["鸡蛋", 120]),
            workbook(["菜名", "原料"], ["", "豆腐"]),
        ]:
            with self.assertRaises(HTTPException) as err:
                menu.read_menu(f)
            self.assertEqual(err.exception.status_code, 422)

    def test_draft_only_prefills_unique_kilogram_sku(self):
        from types import SimpleNamespace

        line = SimpleNamespace(
            code="", unit="公斤", resolved=False, name="鸡蛋", spec=""
        )
        with closing(sqlite3.connect(":memory:")) as c:
            c.execute("create table goods(code,name,active,doc)")
            c.executemany(
                "insert into goods values(?,?,?,?)",
                [
                    ("a", "鸡蛋", 1, '{"unit":"斤"}'),
                    ("b", "鸡蛋", 1, '{"unit":"公斤"}'),
                ],
            )
            menu.match_draft(c, [line])
            self.assertEqual(line.code, "b")
            self.assertFalse(line.resolved)
            line.code = ""
            c.execute("update goods set doc=? where code='a'", ('{"unit":"公斤"}',))
            menu.match_draft(c, [line])
            self.assertFalse(line.code)

    def test_prefilled_sku_price_and_safe_synonyms(self):
        with (
            closing(sqlite3.connect(":memory:")) as c,
            patch("server.menu.db", return_value=c),
        ):
            c.execute("create table goods(name,active,doc)")
            c.executemany(
                "insert into goods values(?,?,?)",
                [
                    ("五花肉", 1, '{"unit":"斤","price_cents":1100}'),
                    ("五花肉", 1, '{"unit":"公斤","price_cents":2800}'),
                    ("西红柿", 1, '{"unit":"斤","price_cents":350}'),
                    ("生抽", 1, '{"unit":"斤","price_cents":500}'),
                ],
            )
            self.assertEqual(
                menu.prices(["番茄", "五花肉", "老抽"]), {"番茄": 7, "五花肉": 28}
            )

    def test_mass_prices(self):
        with (
            closing(sqlite3.connect(":memory:")) as c,
            patch("server.menu.db", return_value=c),
        ):
            c.execute("create table goods(name,active,doc)")
            c.executemany(
                "insert into goods values(?,?,?)",
                [
                    ("豆腐", 1, '{"unit":"斤","price_cents":350}'),
                    ("豆腐", 0, '{"unit":"公斤","price_cents":10}'),
                    ("鸡蛋", 1, '{"unit":"箱","price_cents":1100}'),
                    ("米", 1, '{"unit":"KG","price_cents":600}'),
                ],
            )
            self.assertEqual(menu.prices(["豆腐", "鸡蛋", "米"]), {"豆腐": 7, "米": 6})
            parsed = menu.parse([("菜名", "原料", "克/人", "净料率", "份数"), ("清炒土豆丝", "土豆", 100, 80, "200.0")])
            self.assertEqual(parsed.rows[0].servings, 200)
