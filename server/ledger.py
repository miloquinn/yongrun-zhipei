"""Keep the platform voucher separate from the editable internal order."""
from decimal import Decimal, ROUND_HALF_UP, localcontext
import hashlib
import json
import re
from fastapi import HTTPException
from pydantic import BaseModel, Field
from .catalog import products
from .privacy import product_view

COLUMNS = "流水号 食堂 配送商 用餐对象 配送日期 配送时间 订单总价 品类 品种 品种代码 品种类型 规格等级 指标说明 品牌 单位 保质期 净含量 订单备注 详情备注 采购数量 单价 品种小计 发货状态 订单状态".split()
MONEY = ("单价", "品种小计", "订单总价")


class Charge(BaseModel):
    price: str = Field("", max_length=30)
    factor: str = Field("", max_length=30)
    why: str = Field("", max_length=200)
    useSubtotal: bool = False
    checked: str = Field("", max_length=60)
    basis: str = Field("", max_length=600)  # 核准时的商品、价格与差异，变化后须重新核准


def value(v):
    if not re.fullmatch(r"\d{1,12}(?:\.\d{1,12})?", str(v)):
        raise HTTPException(400, "数量、换算率和金额须为非负数字，最多保留 12 位小数")
    return Decimal(v)


def txt(n):
    s = format(n, "f")
    return s.rstrip("0").rstrip(".") if "." in s else s


def source(row, customer, masked):
    r = {k: row.get(k,"") for k in COLUMNS}
    r["食堂"] = customer
    for key in MONEY:
        if r[key]:
            r[key] = txt(value(r[key]) * (1 if masked else Decimal("2.5")))
    return r


def strip_zero_spec(s):
    return re.sub(r"\.00(?=[^0-9]|$)", "", s or "")


def load_goods_map(c, codes):
    wanted = sorted({code for code in codes if code})
    if not wanted:
        return {}
    return {
        code: product_view(json.loads(doc))
        for code, doc in c.execute(
            "SELECT code,doc FROM goods WHERE active=1 AND code IN (SELECT value FROM json_each(?))",
            (json.dumps(wanted),),
        )
    }


def difference(old, new):
    if not old:
        return ["历史单缺少原表快照"]
    def ordered(rows):
        return sorted(rows,key=lambda r:tuple(r[k] for k in ["品种代码","品种","单位",*COLUMNS]))
    a, b = ordered(old), ordered(new)
    cols = [k for k in COLUMNS if any(x[k] != y[k] for x,y in zip(a,b))]
    return (["明细行数"] if len(old)!=len(new) else []) + cols


def preserve(o, old):
    o.original = old.original if old else []
    o.serial = old.serial if old else ""
    o.flow = old.flow if old else None
    o.receipts = old.receipts if old else None
    if not o.original:
        for line in o.lines:
            line.charge = None
        return
    o.source = old.source
    if [l.raw for l in o.lines] != [l.raw for l in old.lines]:
        raise HTTPException(400, "请在阳光对账中逐行映射，原始行不能增删或调序")
    for l,prev in zip(o.lines,old.lines):
        if l.charge is None:
            l.charge = prev.charge


def checkbook(c, o, confirm=False, user=None, stamp=False, goods_map=None):
    if not o.original:
        return None
    with localcontext() as ctx:
        ctx.prec = 60
        total = source_sum = Decimal(0)
        rows = []
        for i,(r,l) in enumerate(zip(o.original,o.lines)):
            charge = l.charge or Charge()
            if goods_map is not None:
                p = goods_map.get(l.code, {}) if l.code else {}
            else:
                goods = products(c,code=l.code) if l.code else []
                p = goods[0] if goods else {}
            ref = Decimal(p["price_cents"])/100 if isinstance(p.get("price_cents"),int) else None
            catalog = p.get("unit","")
            from .fulfil import grams, PACK
            net_spec = strip_zero_spec(r["净含量"])
            a,b=grams(r["单位"],r["净含量"]),grams(l.unit,l.spec)
            different = (r["单位"]!=l.unit or (a and b and a!=b) or
                         (l.unit in PACK and r["净含量"] and not (a and b)
                          and net_spec!=l.spec))
            unit_price = value(r["单价"] or "0")
            sub = value(r["品种小计"] or "0")
            original_qty = value(r["采购数量"])
            rate = value(charge.factor or "0") if different else Decimal(1)
            qty = Decimal(str(l.qty))
            price = value(charge.price) if charge.price else (unit_price if not different else Decimal(0))
            calculated = price * qty
            blocked, flags = [], []
            if not all(r[k] for k in MONEY):
                blocked.append("原表金额缺失")
            if not p or l.name!=p.get("name") or l.spec!=p.get("spec",""):
                blocked.append("请匹配档案")
            if not catalog or catalog != l.unit:
                blocked.append("档案单位为"+(catalog or "未知"))
            if different:
                flags.append("单位换算")
                if a and b and abs(rate*b-a)>Decimal("0.000001"):
                    blocked.append("包装总量不符")
                if not rate or not charge.price:
                    blocked.append("请填换算率和单价")
            if not price and sub:
                blocked.append("请核实单价")
            if abs(qty-rate*original_qty)>Decimal("0.00000001") or qty<=0:
                blocked.append("数量未对平")
            if l.name != r["品种"] or (r["净含量"] and net_spec != l.spec):
                flags.append("商品或规格变化")
            if ref is None:
                flags.append("无参考价")
            elif price.quantize(Decimal(".01"), ROUND_HALF_UP) != ref:
                flags.append("档案价不同")
            if unit_price != price*rate:
                flags.append("平台价不同")
            if unit_price*original_qty != sub:
                flags.append("原表尾差" if abs(unit_price*original_qty-sub)<=Decimal(".025") else "原表小计异常")
            why = charge.why.strip()
            if calculated != sub:
                flags.append("小计差异")
                if not charge.useSubtotal and (not why or abs(calculated - sub) == 0):
                    blocked.append("小计未对平")
                elif charge.useSubtotal and abs(calculated - sub) > Decimal(".025") and not why:
                    blocked.append("小计未对平")
            amount = sub if charge.useSubtotal else calculated
            source_sum += sub
            total += amount
            basis = "|".join([l.code, txt(price), "" if ref is None else txt(ref), *flags])
            if stamp and why and not charge.basis:
                charge.basis = basis
                l.charge = charge
            if charge.basis and charge.basis != basis:
                why = ""
            if flags and (not why or (why=="按平台单价" and flags!=["档案价不同"])):
                blocked.append("待人工复核")
            if confirm:
                if blocked:
                    raise HTTPException(400, f"第 {i+1} 行：" + "、".join(blocked))
                charge.checked = user["name"]
                charge.price = txt(price)
                l.charge = charge
            rows.append(dict(ref=None if ref is None else txt(ref), unit=catalog,
                price=txt(price), calculated=txt(calculated), diff=txt(calculated-sub),
                amount=txt(amount), flags=flags, blocked=blocked))
        expected = value(o.original[0]["订单总价"] or "0")
        consistent = source_sum==expected and all(r["订单总价"]==o.original[0]["订单总价"] for r in o.original)
        has_override = any(bool(l.charge and l.charge.why.strip()) for l in o.lines)
        if confirm and (not consistent or (total!=expected and not has_override)):
            raise HTTPException(400, "原表小计、订单总价与内部合计未对平，请复核原文件")
        return dict(rows=rows,total=txt(total), expected=txt(expected),sourceSum=txt(source_sum),
                    consistent=consistent, diff=txt(total-expected))


# 集中处理时按类型归并。尾差和名称差异可批量核准，其余须逐行处理。
def same_goods(r, l):
    """只认平台固定附注与规格小数写法，其余品名或规格差异逐行核对。"""
    name = re.sub(r"[-－]自行备注克重$", "", r["品种"].strip())
    spec = re.sub(r"(\d+)\.0+(?=\D|$)", r"\1", r["净含量"].strip())
    return name == l.name.strip() and (not spec or spec == l.spec.strip())


def exception_kind(flags, blocked):
    if not blocked:
        return ""
    if any(b.startswith(("请匹配档案", "档案单位为")) for b in blocked):
        return "unit" if "单位换算" in flags else "match"
    if "单位换算" in flags:
        return "unit"
    extra = set(blocked) - {"待人工复核", "小计未对平"}
    if extra:
        return "amount"
    if set(flags) == {"原表尾差", "小计差异"}:
        return "tail"
    if flags == ["商品或规格变化"]:
        return "rename"
    if flags == ["档案价不同"]:
        return "price"
    return "amount"


def order_check(c, o, goods_map=None):
    """列表、详情和批量确认共用的检查结果。block 必须处理，warn 看过即可确认。"""
    lines, general = [], []
    if not o.customer.strip():
        general.append("缺少客户")
    if not o.date.strip():
        general.append("缺少送达时间")
    if not o.lines:
        general.append("没有商品明细")
    bill = checkbook(c, o, goods_map=goods_map)
    if bill:
        for i, r in enumerate(bill["rows"]):
            kind = exception_kind(r["flags"], r["blocked"])
            if kind == "rename" and not same_goods(o.original[i], o.lines[i]):
                kind = "differ"
            if kind:
                if kind == "match" and not o.lines[i].code:
                    other = c.execute("SELECT json_extract(doc,'$.unit') FROM goods WHERE active AND name=? LIMIT 1",
                                      (o.lines[i].name,)).fetchone()
                    if other and other[0] != o.lines[i].unit:
                        kind = "unit"
                reasons = [f for f in r["flags"] if f != "小计差异" or len(r["flags"]) == 1]
                text = "、".join(reasons or r["blocked"])
                if kind == "unit":
                    text = "单位不同，平台按" + o.original[i]["单位"]
                elif kind == "match":
                    text = "待选档案商品"
                lines.append(dict(i=i, level="block", kind=kind, text=text,
                                  calculated=r["calculated"], diff=r["diff"], ref=r["ref"]))
        if not bill["consistent"]:
            general.append("原表小计与订单总价不符")
        result = dict(lines=lines, general=general, warn="")
        if (o.status == "待审核" and not general and lines and bill["diff"] == "0"
                and len(o.lines) == len(o.original)
                and all(not line.doubt and (not line.charge or line.charge == Charge()) for line in o.lines)
                and all((not row["flags"] and not row["blocked"]) or
                        (row["flags"] == ["档案价不同"] and row["blocked"] == ["待人工复核"])
                        for row in bill["rows"])):
            snapshot = [o.id, o.version, [line.code for line in o.lines], bill]
            result["priceReview"] = hashlib.sha256(json.dumps(snapshot, sort_keys=True).encode()).hexdigest()
        return result
    for i, l in enumerate(o.lines):
        if goods_map is not None:
            found_p = goods_map.get(l.code) if l.code else None
        else:
            found = products(c, code=l.code) if l.code else []
            found_p = found[0] if found else None
        text, level = "", "block"
        if not l.code:
            text = "待选商品"
        elif not found_p or found_p["name"] != l.name.strip():
            text = "商品已停用或改名"
        elif not l.qty > 0:
            text = "待填数量"
        elif not l.unit.strip():
            text = "待填单位"
        elif l.unit.strip() != found_p["unit"]:
            text, level = "原单按" + l.unit + "，档案按" + found_p["unit"], "warn"
        elif not l.resolved and l.doubt:
            text, level = l.doubt, "warn"
        elif not l.resolved and l.raw.strip() and l.name.replace(" ", "") not in l.raw.replace(" ", ""):
            text, level = "原文与商品名不同", "warn"
        elif not l.resolved and re.search("存疑|疑似|待核实|疑为|涂改|改写|[?？]", l.raw + l.note):
            text, level = "字迹存疑", "warn"
        if text:
            lines.append(dict(i=i, level=level, kind="line", text=text))
    missing = o.id.startswith("yg-")
    return dict(lines=lines, general=general, warn="旧单没有原表凭据，按系统内明细确认" if missing else "")


def append_sheet(wb, items):
    rows = [o for o in items if o.get("original")]
    if not rows:
        return
    ws = wb.create_sheet("阳光对账")
    ws.append(COLUMNS + "内部编码 内部商品 内部数量 内部单位 换算率 内部单价 核准金额 调整原因 审核人".split())
    for o in rows:
        for i,(r,l) in enumerate(zip(o["original"],o["lines"])):
            b=l.get("charge") or {}
            accepted=(o.get("receipts") or {}).get("rows",[])
            amount=Decimal(accepted[i]["amount"]) if accepted else None
            ws.append([Decimal(r[k]) if k in MONEY and r[k] else r[k] for k in COLUMNS]+
                      [l.get("code"),l["name"],l["qty"],l["unit"],b.get("factor"),b.get("price"),amount,b.get("why"),b.get("checked")])
            for cell in ws[ws.max_row]:
                if cell.data_type=="f":
                    cell.data_type="s"
    ws.freeze_panes="C2"
