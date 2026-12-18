import os, json, tempfile, unittest, secrets
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from fastapi.testclient import TestClient


class FulfilTests(unittest.TestCase):
    def setUp(self):
        td=tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)
        env=patch.dict(os.environ,ORDER_DB=td.name+"/flow.db")
        env.start()
        self.addCleanup(env.stop)
        from server import main,accounts,catalog,operations,directory,fulfil
        catalog.init()
        accounts.init_accounts()
        operations.init_ops()
        fulfil.init()
        directory.index_goods()
        self.db=catalog.db
        self.c=TestClient(main.app)
        creds=dict(username="planner",name="李四",password=secrets.token_hex(12))
        self.c.post("/api/setup",json=creds).raise_for_status()
        self.c.post("/api/login",json=creds).raise_for_status()
        self.o=dict(id="a",source="政企",status="已确认",customer="海市第一实验学校",date="2026-12-25 07:00",
                    lines=[dict(name="土豆",code="D005",unit="袋",spec="5 kg",qty=10,raw="土豆",resolved=True)])
        self.stock=dict(code="D005",unit="袋",spec="5 kg",qty=20,featured=True,rev=0)
        self.post("balance",self.stock)

    def post(self,path,data,status=200):
        r=self.c.post("/api/"+path,json=data)
        self.assertEqual(r.status_code,status,r.text[:240])
        return r.json()

    def move(self,action,status=200,**kw):
        b=dict(id="a",version=self.o["version"],date=self.o["date"],point="西门",driver="张三",crew=1,action=action)
        b.update(kw)
        res=self.post("dispatch",b,status)
        if status==200:self.o=res

    def start(self):
        self.o=self.post("orders",self.o)
        self.move("安排配送")

    def qty(self):
        with self.db() as c:return c.execute("SELECT qty FROM availability WHERE code='D005'").fetchone()[0]


    def test_split_redelivery(self):
        self.o["transfer"]=dict(item="土豆",needed=4,received=0,owner="李四",location="",state="调货中",deferred=0)
        self.start()
        def groups():
            return [g for g in self.c.get("/api/ops").json()["unloading"] if "a" in g["ids"]]
        def demand(day):
            return self.c.get("/api/demand?day=2026-12-"+day).json()["rows"]
        self.assertEqual(groups()[0]["kg"],30)
        self.assertEqual(demand("25")[0]["need"],6)
        self.move("备货完成")
        self.assertEqual(self.o["delivery"]["state"],"配送中")
        self.assertEqual(self.qty(),14)
        self.move("验收签收",400,actual=[10],receiver="陈",receipt="A")
        self.move("验收签收",actual=[6],receiver="陈",receipt="A")
        self.assertEqual(self.o["delivery"]["state"],"待再配送")
        self.assertEqual(groups(),[])
        self.assertEqual(demand("25"),[])
        self.move("安排再配送",400,date="2026-12-28 07:00")
        t=self.o["transfer"]
        t.update(location="A",received=1)
        self.o=self.post("orders",self.o)
        self.assertEqual(self.qty(),15)
        self.o["transfer"].update(received=4,state="待跟进")
        self.o=self.post("orders",self.o)
        self.assertEqual(self.qty(),18)
        self.o["transfer"].update(state="待配送",note="已联系客户")
        self.o=self.post("orders",self.o)
        self.assertEqual(self.qty(),18)
        self.move("安排再配送",date="2026-12-28 07:00")
        self.assertEqual(groups()[0]["kg"],20)
        self.assertEqual(groups()[0]["date"],"2026-12-28")
        self.assertEqual(demand("28")[0]["need"],4)
        self.move("备货完成")
        self.assertEqual(self.o["delivery"]["state"],"配送中")
        self.assertEqual(self.qty(),14)
        self.move("验收签收",actual=[4],receiver="陈",receipt="B")
        d=self.o["delivery"]
        self.assertEqual(d["state"],"已签收")
        self.assertEqual(d["accepted"],[10])
        self.assertEqual(d["returnDate"],"2026-12-28 07:00")
        self.assertEqual([e["receipt"] for e in d["history"] if "receipt" in e],["A","B"])
        for action in ("登记售后","开始处理","结案"):
            self.o=self.post("service",dict(id="a",version=self.o["version"],action=action,text="处理记录"))
        self.assertEqual(self.o["flow"]["state"],"已结案")
        self.assertEqual(len(self.o["flow"]["events"]),3)

    def test_immutable_split(self):
        self.o["transfer"]=dict(item="土豆",needed=10,received=0,owner="李四",location="",state="调货中")
        self.o=self.post("orders",self.o)
        self.o["transfer"]["deferred"]=0
        self.post("orders",self.o,400)

    def test_package_conversion(self):
        from io import BytesIO
        from openpyxl import Workbook
        from server.ledger import COLUMNS
        self.post("directory",dict(code="ZA400",name="杂粮包",unit="包",spec="400克",price_cents=2850))
        src = dict(流水号="HY800",食堂="实验学校",配送日期="2026-12-19",配送时间="06:30",
                   品种="杂粮包",单位="包",净含量="800.00克",采购数量="1",单价="57.25",
                   品种小计="57.25",订单总价="57.25",发货状态="待发货",订单状态="正常")
        book = Workbook()
        book.active.append(COLUMNS)
        book.active.append([src.get(key,"") for key in COLUMNS])
        buf = BytesIO()
        book.save(buf)
        self.c.post("/api/import",files={"file":("order.xlsx",buf.getvalue())}).raise_for_status()
        order = next(o for o in self.c.get("/api/orders").json() if o.get("serial")=="HY800")
        order["status"]="已确认"
        line = order["lines"][0]
        line.update(code="ZA400",spec="400克",resolved=True,charge=dict(price="57.25",factor="1",why="核对"))
        self.post("orders",order,400)
        line.update(qty=2,charge=dict(price="28.625",factor="2",why=""))
        self.post("orders",order,400)
        line["charge"]["why"]="确认换算，按平台价结算"
        saved = self.post("orders",order)
        self.assertEqual(saved["receipts"]["diff"],"0")
        self.assertEqual(saved["original"][0]["净含量"],"800.00克")
        self.assertEqual(saved["lines"][0]["charge"]["price"],"28.625")

    def test_voucher(self):
        from server.ledger import COLUMNS, difference
        from io import BytesIO
        from openpyxl import Workbook
        w=Workbook()
        w.active.append(COLUMNS)
        x=dict(流水号="00123333",食堂="实验学校二",用餐对象="学生",配送日期="2026-12-19",配送时间="06:30",
               品种="土豆",单位="袋",净含量="10 kg",采购数量="2",单价="11.025",品种小计="22.05",
               订单总价="22.05",发货状态="待发货",订单状态="正常")
        w.active.append([x.get(k,"") for k in COLUMNS])
        buf=BytesIO()
        w.save(buf)
        self.c.post("/api/import",files={"file":("i.xlsx",buf.getvalue())}).raise_for_status()
        o=next(o for o in self.c.get("/api/orders").json() if o.get("serial")=="00123333")
        r=o["original"][0]
        self.assertEqual(len(r),24)
        self.assertEqual(r["用餐对象"],"学生")
        self.assertFalse(difference([r,{**r,"品种":"姜"}],[{**r,"品种":"姜"},r]))
        r["单价"]="0"
        o["status"]="已确认"
        l=o["lines"][0]
        l.update(name="土豆",unit="袋",spec="5 kg",code="D005",qty=2,resolved=True,charge=dict(price="11.025",why="核实"))
        self.post("orders",o,400)
        l.update(qty=4,charge=dict(price="0",factor="2",why="核实",useSubtotal=True))
        self.post("orders",o,400)
        l["charge"].update(price="5.5125")
        saved=self.post("orders",o)
        self.assertEqual(saved["receipts"]["diff"],"0")
        self.assertEqual(saved["original"][0]["单价"],"11.025")
        self.assertTrue(saved["lines"][0]["charge"]["checked"])

    def sunny(self, serial, rows, total):
        from server.ledger import COLUMNS
        from io import BytesIO
        from openpyxl import Workbook
        w=Workbook()
        w.active.append(COLUMNS)
        base=dict(流水号=serial,食堂="实验学校二",用餐对象="学生",配送日期="2026-12-19",配送时间="06:30",
                  订单总价=total,发货状态="待发货",订单状态="正常")
        for r in rows:w.active.append([{**base,**r}.get(k,"") for k in COLUMNS])
        buf=BytesIO()
        w.save(buf)
        self.c.post("/api/import",files={"file":("i.xlsx",buf.getvalue())}).raise_for_status()
        return next(o for o in self.c.get("/api/orders").json() if o.get("serial")==serial)

    def check_of(self, o):
        return self.c.get("/api/checks").json()[o["id"]]

    def test_price_review(self):
        self.post("directory",dict(code="Y1",name="白菜",unit="斤",spec="500克",price_cents=216))
        row=dict(品种="白菜",单位="斤",净含量="500克",采购数量="10",单价="3.125",品种小计="31.25")
        order=self.sunny("7101",[row,row],"62.5")
        review=self.check_of(order)["priceReview"]
        path="orders?price_review="+review
        twin=self.sunny("7103",[row,row],"62.5")
        self.post(path,twin,409)
        mixed=self.sunny("7102",[row,row|dict(品种小计="31.26")],"62.51")
        self.assertNotIn("priceReview",self.check_of(mixed))
        self.post(path,mixed,409)
        with self.db() as conn:
            conn.execute("UPDATE goods SET doc=json_set(doc,'$.price_cents',240) WHERE code='Y1'")
        self.post(path,order,409)
        path="orders?price_review="+self.check_of(order)["priceReview"]
        order["lines"][0]["qty"]=1000
        saved=self.post(path,order)
        self.assertEqual(saved["receipts"]["total"],"62.5")
        self.assertEqual(saved["lines"][0]["qty"],10)
        self.assertTrue(all(line["charge"]["checked"]=="李四" for line in saved["lines"]))
        self.post(path,order,409)

    def test_checks(self):
        for code,name,cents in (("Y1","白菜",216),("Y2","扇骨",2230)):
            self.c.post("/api/directory",json=dict(code=code,name=name,unit="斤",spec="500克",price_cents=cents)).raise_for_status()
        row=lambda **k:dict(品种="白菜",单位="斤",净含量="500克",采购数量="10",单价="2.155",品种小计="21.55")|k
        # 单价 2.155 与档案 2.16 按分比较相同，可直接确认
        o=self.sunny("7001",[row()],"21.55")
        self.assertEqual(self.check_of(o)["lines"],[])
        o["status"]="已确认"
        for l in o["lines"]:l["resolved"]=True
        self.post("orders",o)
        self.assertNotIn(o["id"],self.c.get("/api/checks").json())
        # 三类可成批核准的异常，未核准前服务端拒绝确认
        o=self.sunny("7002",[row(品种小计="21.56"),row(单价="3",品种小计="30"),
                             row(品种="扇骨-自行备注克重",单价="22.3",品种小计="223")],"274.56")
        for l in o["lines"]:
            if not l["code"]:l.update(code="Y2",name="扇骨",spec="500克")
        o=self.post("orders",o)
        self.assertEqual([x["kind"] for x in self.check_of(o)["lines"]],["tail","price","rename"])
        bad=json.loads(json.dumps(o))
        bad["status"]="已确认"
        for l in bad["lines"]:l["resolved"]=True
        self.post("orders",bad,400)
        for l,charge in zip(o["lines"],(dict(useSubtotal=True,why="尾差按平台小计"),dict(why="按平台单价"),dict(why="已核实为同一商品"))):
            l["charge"]={**(l["charge"] or {}),**charge}
        o=self.post("orders",o)
        self.assertEqual(self.check_of(o)["lines"],[])
        o["status"]="已确认"
        for l in o["lines"]:l["resolved"]=True
        self.assertEqual(self.post("orders",o)["receipts"]["diff"],"0")

    def test_approval_basis(self):
        for code,name,cents in (("Z1","扇骨",2230),("Z2","茄子",500)):
            self.c.post("/api/directory",json=dict(code=code,name=name,unit="斤",spec="500克",price_cents=cents)).raise_for_status()
        row=dict(品种="扇骨-自行备注克重",单位="斤",净含量="500.00克",采购数量="10",单价="22.3",品种小计="223")
        o=self.sunny("7003",[row],"223")
        o["lines"][0].update(code="Z1",name="扇骨",spec="500克",charge=dict(why="已核实为同一商品"))
        o=self.post("orders",o)
        self.assertEqual(self.check_of(o)["lines"],[])
        # 核准后换商品或档案价变化，原核准失效
        swapped=json.loads(json.dumps(o))
        swapped["lines"][0].update(code="Z2",name="茄子",resolved=True)
        swapped["status"]="已确认"
        self.post("orders",swapped,400)
        with self.db() as c:
            c.execute("UPDATE goods SET doc=json_set(doc,'$.price_cents',100) WHERE code='Z1'")
        self.assertEqual(self.check_of(o)["lines"][0]["kind"],"amount")
        # 品名确实不同的不归入可成批核准
        o["lines"][0].update(code="Z2",name="茄子",charge=dict(price="22.3"))
        with self.db() as c:
            c.execute("UPDATE goods SET doc=json_set(doc,'$.price_cents',2230) WHERE code='Z2'")
        o=self.post("orders",o)
        self.assertEqual(self.check_of(o)["lines"][0]["kind"],"differ")
        o["lines"][0]["charge"]["price"]="abc"
        self.post("orders",o,400)

    def test_checks_survive_bad_order(self):
        o=self.sunny("7004",[dict(品种="土豆",单位="袋",净含量="5 kg",采购数量="1",单价="1",品种小计="1")],"1")
        with self.db() as c:
            c.execute("UPDATE orders SET doc=json_set(doc,'$.lines[0].charge',json('{\"price\":\"abc\"}')) WHERE id=?",(o["id"],))
        self.assertTrue(self.check_of(o)["general"])

    def test_doubt(self):
        o=self.post("orders",{**self.o,"id":"d","status":"待审核","lines":[
            dict(name="土豆",code="D005",unit="袋",spec="5 kg",qty=5,raw="不知名菜 5袋"),
            dict(name="土豆",code="D005",unit="袋",spec="5 kg",qty=5,raw="土豆5袋",doubt="规格不同")]})
        self.assertEqual([(x["level"],x["text"]) for x in self.check_of(o)["lines"]],
                         [("warn","原文与商品名不同"),("warn","规格不同")])

    def test_checks_plain(self):
        line=dict(name="土豆",code="D005",unit="公斤",spec="5 kg",qty=10,raw="土豆10公斤")
        o=self.post("orders",{**self.o,"id":"yg-old","status":"待审核","lines":[line,dict(name="未知",raw="未知",qty=1,unit="斤")]})
        found=self.check_of(o)
        self.assertEqual([x["level"] for x in found["lines"]],["warn","block"])
        self.assertTrue(found["warn"])
        # 没有原表凭据的旧单，补齐商品后可以直接确认
        o["lines"]=[{**line,"resolved":True}]
        o["status"]="已确认"
        self.assertEqual(self.post("orders",o)["status"],"已确认")

    def test_concurrent(self):
        self.start()
        b=dict(id="a",version=self.o["version"],action="备货完成")
        with ThreadPoolExecutor(2) as pool:
            result=list(pool.map(lambda _:self.c.post("/api/dispatch",json=b).status_code,range(2)))
        self.assertEqual(sorted(result),[200,409])
        self.assertEqual(self.qty(),10)

    def test_part(self):
        self.start()
        self.move("验收签收",400)
        self.move("备货完成")
        receipt=dict(actual=[6],receiver="甲乙",receipt="001",note="退四袋")
        self.move("验收签收",400,**receipt)
        self.move("短缺或拒收",400,**receipt)
        self.move("短缺或拒收",disposition="退回可用库存",**receipt)
        self.assertEqual(self.qty(),14)
        self.assertEqual(self.c.get("/api/demand?day=2026-12-25").json()["rows"][0]["need"],4)
        self.assertEqual(next(x for x in self.c.get("/api/ops").json()["unloading"] if "a" in x["ids"])["kg"],20)
        self.move("重新安排")
        self.move("备货完成")
        self.assertEqual(self.qty(),10)
        self.move("验收签收",receiver="验收组",receipt="002",actual=[4])
        self.assertEqual(self.o["delivery"]["accepted"],[10])
        self.move("安排配送",400)

    def test_delay(self):
        self.start()
        self.move("备货完成")
        self.move("登记异常",note="交通延误")
        self.move("重新安排")
        self.move("备货完成")
        self.assertEqual(self.qty(),10)
        self.post("balance",self.stock,409)

    def test_handoff(self):
        self.o["transfer"]=dict(item="土豆",needed=2,received=2,owner="李四",location="A",state="待跟进",remind="2025-01-01T10:00:00+08:00")
        self.o=self.post("orders",self.o)
        rows=self.c.get("/api/followups").json()
        self.assertTrue(next(r for r in rows if r["id"]=="a")["escalated"])
        self.move("安排配送")
        self.move("备货完成",400)
        self.o["transfer"]["state"]="待配送"
        self.o=self.post("orders",self.o)
        self.move("备货完成")
        self.move("验收签收",actual=[10],receiver="甲",receipt="003")
        self.assertEqual(self.o["transfer"]["state"],"已签收")

    def test_legacy_states(self):
        # Historical 待发车 (issued=False) & 待验收 (issued=True) normalize to 配送中
        self.start()
        with self.db() as c:
            row=json.loads(c.execute("SELECT doc FROM orders WHERE id='a'").fetchone()[0])
            row["delivery"]["state"]="待发车"
            row["delivery"]["issued"]=False
            c.execute("UPDATE orders SET doc=? WHERE id='a'",(json.dumps(row,ensure_ascii=False),))
        loaded=next(x for x in self.c.get("/api/orders").json() if x["id"]=="a")
        self.assertEqual(loaded["delivery"]["state"],"配送中")
        self.assertEqual(self.qty(),20)
        self.o=loaded
        self.move("验收签收",actual=[10],receiver="甲",receipt="L01")
        self.assertEqual(self.o["delivery"]["state"],"已签收")
        self.assertEqual(self.qty(),10)

        b={**self.o,"id":"b","version":1,"delivery":{"state":"待验收","issued":True,"history":[],"accepted":[0]}}
        with self.db() as c:
            c.execute("INSERT INTO orders(id,version,doc) VALUES(?,?,?)",("b",1,json.dumps(b,ensure_ascii=False)))
        loaded_b=next(x for x in self.c.get("/api/orders").json() if x["id"]=="b")
        self.assertEqual(loaded_b["delivery"]["state"],"配送中")
        res=self.post("dispatch",dict(id="b",version=1,action="验收签收",actual=[10],receiver="乙",receipt="L02"))
        self.assertEqual(res["delivery"]["state"],"已签收")
        # Legacy issued=True must not deduct stock a second time
        self.assertEqual(self.qty(),10)

    def test_cross(self):
        self.post("orders",{**self.o,"id":"sun","source":"阳光平台"})
        self.o["source"]="菜单"
        self.post("orders",self.o,400)
        r=self.post("supply",{"order":self.o})
        self.assertTrue(r["hits"])
        self.o["overlap"]=r["token"]
        self.post("orders",self.o)
        self.o.update(id="later",date="2026-12-26 06:00")
        l=self.post("orders",self.o)
        self.post("dispatch",dict(id="later",version=l["version"],action="安排配送",date="2026-12-25 07:00",point="东门",driver="王",crew=2),400)

    def test_product(self):
        from server.fulfil import packs
        p={"name":"五花肉","unit":"袋","spec":"400克"}
        self.assertEqual(packs(dict(p,unit="克",qty=800),p),2)
        self.assertEqual(packs(dict(p,spec="800g",qty=1),p),2)
        self.assertIsNone(packs(dict(p,spec="900g",qty=1),p))
        self.assertIsNone(packs(dict(p,spec="800g",qty=1,name="精肉"),p))
        self.post("orders",self.o)
        opt=self.post("supply",dict(order={**self.o,"id":"later"}))["options"][0]
        self.assertIn("已订 1 次",opt["reason"])
        self.assertIn("特色",opt["reason"])
        self.assertEqual(opt["stock"]["qty"],20)

    def test_weights(self):
        from server.operations import _spec_to_kg
        for spec in ("500克×12袋/箱","500克/袋×12袋/箱"):
            self.assertEqual(_spec_to_kg(spec,"袋"),.5)
            self.assertEqual(_spec_to_kg(spec,"箱"),6)
        self.assertAlmostEqual(_spec_to_kg("100 g × 24 杯","杯"),0.1)
        self.assertAlmostEqual(_spec_to_kg("1 kg × 6 桶","桶"),1.0)
        self.assertAlmostEqual(_spec_to_kg("1 kg × 6 桶","箱"),6.0)
        self.assertIsNone(_spec_to_kg("5升","瓶"))

    def test_paper(self):
        from server import vision
        page=vision.decode("@12.25\n五花肉｜２｜袋｜切片｜４００克\n!胡萝卜\n@12月25日\n五花肉|2.0|袋|切片|400克\n小葱|半|斤\n番茄|?|箱\n@12.26\n青菜3斤")
        with patch.object(vision,"read_document",return_value=page):
            result=vision.read_sheet(b"", "local")
        self.assertEqual(len(result.groups),2)
        self.assertEqual(result.crossed,["胡萝卜"])
        self.assertEqual([x.qty for x in result.groups[0].items],[2,2,.5,0])
        self.assertIn("重复",result.groups[0].items[1].note)
