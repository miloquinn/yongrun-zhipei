"""用合成订单复现视频，失败时返回非零退出码。"""
from datetime import date, timedelta
from decimal import Decimal
from io import BytesIO
import json
import os
from pathlib import Path
import secrets
from tempfile import TemporaryDirectory

from fastapi.testclient import TestClient
from openpyxl import load_workbook

from .rehearse import seed


def require(ok, detail):
    if not ok:
        raise AssertionError(detail)


def verify(client, path):
    def orders():
        return client.get("/api/orders").raise_for_status().json()

    def post(endpoint, data):
        return client.post("/api/" + endpoint, json=data).raise_for_status().json()

    parsed = post("parse", {"text": "土豆2袋\n胡萝卜5公斤\n大白菜10公斤"})
    require([(line["code"], line["qty"], line["unit"]) for line in parsed] ==
            [("D005", 2, "袋"), ("D007", 5, "公斤"), ("D008", 10, "公斤")], "文字转单不一致")
    files = {"file": (path.name, path.read_bytes())}
    before = orders()
    preview = client.post("/api/import/preview", files=files).raise_for_status().json()["orders"]
    require(before == orders(), "预览不应写单")
    require(len(preview) == 3 and all(len(order["lines"]) == 10 for order in preview), "流水号分组错误")
    require(all(len(row) == 24 and row["用餐对象"] == "学生" and row["流水号"] == order["serial"]
                for order in preview for row in order["original"]), "原表凭据不完整")
    selection = {"selection": json.dumps(preview)}

    def upload():
        return client.post("/api/import/confirm", files=files, data=selection).raise_for_status().json()["created"]

    created = upload()
    require(created == 3 and upload() == 0 and len(orders()) == len(before) + 3, "重复导入异常")
    checks = client.get("/api/checks").raise_for_status().json()
    pending = [order for order in orders() if order.get("serial")]
    eligible = [order for order in pending if checks[order["id"]].get("priceReview")]
    require({order["serial"] for order in eligible} == {"202601", "202602"}, "核价分流错误")
    exception = next(order for order in pending if order["serial"] == "202603")
    row = exception["original"][0]
    difference = Decimal(row["品种小计"]) - Decimal(row["采购数量"]) * Decimal(row["单价"])
    require(difference == Decimal("0.01"), "尾差未保留")
    rejected = client.post("/api/orders", json={**exception, "status": "已确认"})
    require(rejected.status_code == 400, "尾差未核实就通过了审核")
    for order in eligible:
        route = "orders?price_review=" + checks[order["id"]]["priceReview"]
        saved = post(route, order)
        require(saved["status"] == "已确认" and saved["receipts"]["diff"] == "0", "核准金额不一致")
        require(client.post("/api/" + route, json=order).status_code == 409, "旧版本重复提交")
    require(upload() == 0, "重新上传不应覆盖已核订单")
    require(next(item for item in orders() if item["id"] == exception["id"]) == exception, "尾差单被改动")
    export = client.post("/api/workbook", json=[order["id"] for order in eligible]).raise_for_status()
    sheet = load_workbook(BytesIO(export.content), data_only=True)["阳光对账"]
    headers, *rows = sheet.values
    vouchers = [dict(zip(headers, values)) for values in rows]
    require(len(vouchers) == 20 and all(item["审核人"] and item["调整原因"] == "按平台单价"
            and item["核准金额"] == item["品种小计"] for item in vouchers), "导出凭据不完整")
    amount = sum(Decimal(str(item["核准金额"])) for item in vouchers)
    require(amount == 690, "导出金额不对平")

    tomorrow = (date.today() + timedelta(days=1)).isoformat()
    plan = client.get("/api/ops", params={"day": tomorrow}).raise_for_status().json()
    pork = next(item for item in plan["pork"] if item["name"] == "五花肉")
    require(pork["need"] == 40 and plan["kgPerProcessor"] == 300, "白条需求或加工口径不一致")
    delivery = next(item for item in before if item["id"] == "delivery")
    require(delivery["delivery"]["accepted"] == [6], "首批实收错误")
    for action in ("安排再配送", "备货完成", "验收签收"):
        payload = dict(id=delivery["id"], version=delivery["version"], action=action,
                       date=tomorrow + " 07:00", point="西门", driver="张三", crew=1)
        if action == "验收签收":
            payload.update(receiver="陈老师", receipt="B02", actual=[4])
            require(client.post("/api/dispatch", json={**payload, "actual": [10]}).status_code == 400,
                    "不应接受重复配送的数量")
        delivery = post("dispatch", payload)
    receipts = [event for event in delivery["delivery"]["history"] if event.get("receipt")]
    require([event["receipt"] for event in receipts] == ["A01", "B02"]
            and delivery["delivery"]["accepted"] == [10] and delivery["transfer"]["state"] == "已签收",
            "再配送未闭环")
    return {"文字匹配行数": len(parsed), "新增订单": created, "重复新增": 0,
            "按平台价核准行数": len(vouchers), "核准合计元": str(amount), "留审尾差元": str(difference),
            "五花肉需求斤": pork["need"], "分次实收袋数": [event["actual"][0] for event in receipts],
            "调货状态": delivery["transfer"]["state"]}


def main():
    with TemporaryDirectory() as tmp:
        folder = Path(tmp)
        os.environ.update(ORDER_DB=str(folder / "check.sqlite"), ORDER_SKIP_EXAMPLES="1",
                          ORDER_ALLOW_EXTERNAL="0", HF_HUB_OFFLINE="1")
        from server.main import app
        with TestClient(app) as client:
            path = seed(client, folder, secrets.token_hex(16), False)
            print(json.dumps(verify(client, path), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
