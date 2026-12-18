"""在独立临时库内生成比赛演练场景。"""
import argparse
from datetime import date, timedelta
from getpass import getpass
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi.testclient import TestClient
from openpyxl import Workbook
import uvicorn


def seed(client, folder, password, preload):
    from server.ledger import COLUMNS

    def post(path, **data):
        response = client.post("/api/" + path, json=data)
        if response.is_error:
            raise RuntimeError(response.text)
        return response.json()

    post("setup", username="demo", name="张三", password=password)
    post("login", username="demo", password=password)
    tomorrow = (date.today() + timedelta(days=1)).isoformat()
    first = (date.today() - timedelta(days=2)).isoformat() + " 07:00"
    post("balance", code="D005", unit="袋", spec="5 kg", qty=6, featured=True, rev=0)
    order = post("orders", id="delivery", source="政企", status="已确认", customer="海市实验学校",
                 date=first, lines=[dict(name="土豆", code="D005", unit="袋", spec="5 kg", qty=10,
                                         raw="土豆10袋", resolved=True)],
                 transfer=dict(item="土豆", needed=4, received=0, owner="张三", location="", state="调货中", deferred=0))
    for action in ["安排配送", "备货完成", "验收签收"]:
        proof = dict(actual=[6], receiver="陈老师", receipt="A01") if action == "验收签收" else {}
        order = post("dispatch", id=order["id"], version=order["version"], date=first,
                     point="西门", driver="张三", crew=1, action=action, **proof)
    order["transfer"].update(location="A1", received=4, state="待跟进")
    order = post("orders", **order)
    order["transfer"].update(state="待配送", note="已联系，西门收货")
    post("orders", **order)
    post("orders", id="pork", source="政企", status="已确认", customer="清湾中学",
         date=tomorrow + " 06:30", lines=[dict(name="五花肉", code="D004", unit="斤", spec="散装",
                                              qty=40, raw="五花肉40斤", resolved=True)])
    book = Workbook()
    book.active.append(COLUMNS)
    for number, item in enumerate(["青菜", "西兰花", "黄瓜", "茄子", "山药", "洋葱", "冬瓜", "南瓜", "青椒", "西红柿"]):
        post("directory", code=f"VEG{number}", name=item, unit="斤", spec="散装", price_cents=220 + 10 * number)
        for school in range(1, 4):
            wrong = school == 3 and number == 0
            record = dict(流水号=f"20260{school}", 食堂="实验学校" + "一二三"[school - 1],
                          用餐对象="学生", 配送日期=tomorrow, 配送时间="06:30", 订单总价="345.01" if school == 3 else "345",
                          品种=item, 品种代码=f"VEG{number}", 单位="斤", 净含量="散装", 采购数量="10",
                          单价=f"3.{number}", 品种小计="30.01" if wrong else str(30 + number),
                          发货状态="待发货", 订单状态="正常")
            book.active.append([record.get(key, "") for key in COLUMNS])
    path = folder / "阳光订单.xlsx"
    book.save(path)
    if preload:
        client.post("/api/import", files={"file": (path.name, path.read_bytes())}).raise_for_status()
    return path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--preload", action="store_true", help="预先导入三单")
    parser.add_argument("--port", type=int, default=18796)
    args = parser.parse_args()
    dist = Path(__file__).resolve().parents[1] / "frontend" / "dist"
    if not (dist / "index.html").is_file():
        raise SystemExit("请先在 frontend 运行 npm run build")
    password = getpass("设置本次演练密码（6 至 128 位）")
    with TemporaryDirectory(prefix="orders-") as folder:
        os.environ.update(ORDER_DB=str(Path(folder) / "practice.sqlite"), ORDER_ALLOW_EXTERNAL="0", ORDER_SKIP_EXAMPLES="1")
        os.environ.pop("ORIGO_API_KEY", None)
        os.environ.pop("VOLC_ASR_API_KEY", None)
        os.environ["HF_HUB_OFFLINE"] = "1"
        from server.main import app
        with TestClient(app) as client:
            print("演练表格", seed(client, Path(folder), password, args.preload), flush=True)
        print(f"本地演练 http://127.0.0.1:{args.port}/#/home  工号 demo，退出后临时数据清除", flush=True)
        uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
