"""Sales rankings and customer preference graph analytics."""

import json
import re
from collections import Counter, defaultdict
from fastapi import APIRouter, Depends, Query

from . import accounts
from .catalog import db

router = APIRouter(prefix="/api/analytics")

_CATEGORY_HINTS = (
    ("生鲜肉禽", re.compile(r"猪|牛|羊|鸡|鸭|鹅|排|肉|骨|里脊|五花|前腿|后腿|蹄|爪|翅|腿")),
    ("水产海鲜", re.compile(r"鱼|虾|蟹|蛤|贝|鱿|带鱼|鲳|鲫|鲈|黄鱼|海鲜|墨鱼")),
    ("蔬菜菌菇", re.compile(r"菜|茄|豆角|土豆|萝卜|葱|姜|蒜|椒|瓜|菇|菌|笋|芹|菠|藕|薯|山药|西红柿|番茄|黄瓜|西蓝花|花菜")),
    ("乳品饮品", re.compile(r"奶|酸奶|乳|椰浆|奶油|饮料|果汁|豆浆")),
    ("蛋禽豆制品", re.compile(r"蛋|豆腐|豆干|百叶|千张|素鸡|腐竹|面筋")),
    ("水果", re.compile(r"果|橙|柑|橘|桔|蕉|梨|桃|瓜|莓|葡|柚|柠|凤梨|菠萝")),
    ("粮油干调", re.compile(r"米|面|粉|油|盐|酱|醋|糖|料酒|胡椒|花椒|调料|花生|核桃|干|淀粉|包|饺|馄饨")),
)


def _infer_category(raw_cat: str, name: str) -> str:
    cat = (raw_cat or "").strip()
    if cat and cat != "未分类":
        return cat
    for label, pattern in _CATEGORY_HINTS:
        if pattern.search(name or ""):
            return label
    return "其他食材"


def _line_price(line: dict, good: dict | None) -> float:
    charge = line.get("charge") or {}
    raw_p = charge.get("price")
    if raw_p not in (None, ""):
        try:
            v = float(raw_p)
            if v > 0:
                return v
        except (TypeError, ValueError):
            pass
    if good and good.get("price_cents") is not None:
        g_unit = (good.get("unit") or "").strip()
        l_unit = (line.get("unit") or "").strip()
        if not g_unit or not l_unit or g_unit == l_unit:
            return float(good["price_cents"]) / 100.0
    return 0.0


@router.get("")
def get_analytics(
    scope: str = Query(default="active", pattern="^(confirmed|active)$"),
    user=Depends(accounts.current),
):
    with db() as c:
        rows = c.execute("SELECT doc FROM orders").fetchall()
        orders = []
        codes = set()
        for (doc_str,) in rows:
            o = json.loads(doc_str)
            if user["role"] != "admin" and o.get("assignee") != user["id"]:
                continue
            status = o.get("status", "")
            if scope == "confirmed" and status != "已确认":
                continue
            if scope == "active" and status == "草稿":
                continue
            orders.append(o)
            for l in o.get("lines") or []:
                if l.get("code"):
                    codes.add(l["code"])

        goods_map: dict[str, dict] = {}
        if codes:
            q_codes = json.dumps(sorted(codes))
            for code, doc_str in c.execute(
                "SELECT code, doc FROM goods WHERE code IN (SELECT value FROM json_each(?))",
                (q_codes,),
            ):
                goods_map[code] = json.loads(doc_str)

    prod_stats: dict[str, dict] = {}
    cat_stats: dict[str, dict] = {}
    daily_stats: dict[str, dict] = {}
    source_stats: dict[str, dict] = {}
    cust_stats: dict[str, dict] = {}

    # Graph accumulators
    cust_cat_w: dict[tuple[str, str], dict] = defaultdict(lambda: {"weight": 0, "amount": 0.0})
    cat_prod_w: dict[tuple[str, str], dict] = defaultdict(lambda: {"weight": 0, "qty": 0.0, "amount": 0.0})
    cust_prod_w: dict[tuple[str, str], dict] = defaultdict(lambda: {"weight": 0, "qty": 0.0, "amount": 0.0})

    total_lines = 0
    total_amount = 0.0
    confirmed_count = 0
    pending_count = 0

    for o in orders:
        cust = (o.get("customer") or "未填客户").strip() or "未填客户"
        src = (o.get("source") or "其他").strip() or "其他"
        day = str(o.get("date") or "")[:10]
        status = o.get("status", "")
        if status == "已确认":
            confirmed_count += 1
        else:
            pending_count += 1

        src_entry = source_stats.setdefault(src, {"name": src, "orders": 0, "lines": 0})
        src_entry["orders"] += 1

        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", day):
            d_entry = daily_stats.setdefault(day, {"day": day, "orders": 0, "lines": 0, "amount": 0.0})
            d_entry["orders"] += 1
        else:
            d_entry = None

        c_entry = cust_stats.setdefault(
            cust,
            {
                "name": cust,
                "orders": 0,
                "confirmed": 0,
                "lines": 0,
                "amount": 0.0,
                "lastDate": "",
                "cats": {},
            },
        )
        c_entry["orders"] += 1
        if status == "已确认":
            c_entry["confirmed"] += 1
        if day and day > c_entry["lastDate"]:
            c_entry["lastDate"] = day

        seen_prod_in_order = set()
        seen_cat_in_order = set()

        for l in o.get("lines") or []:
            name = (l.get("name") or l.get("raw") or "未命名商品").strip()
            code = (l.get("code") or "").strip()
            spec = (l.get("spec") or "").strip()
            unit = (l.get("unit") or "").strip()
            qty = float(l.get("qty") or 0)
            note = (l.get("note") or "").strip()
            good = goods_map.get(code)
            raw_cat = ((good or {}).get("fields") or {}).get("商品类别", "")
            category = _infer_category(raw_cat, name)

            price = _line_price(l, good)
            amount = round(price * qty, 2) if price > 0 and qty > 0 else 0.0

            total_lines += 1
            total_amount += amount
            src_entry["lines"] += 1
            c_entry["lines"] += 1
            c_entry["amount"] += amount
            if d_entry is not None:
                d_entry["lines"] += 1
                d_entry["amount"] += amount

            p_key = code or f"{name}|{unit}"
            p_entry = prod_stats.setdefault(
                p_key,
                {
                    "key": p_key,
                    "code": code,
                    "name": name,
                    "spec": spec or (good.get("spec", "") if good else ""),
                    "unit": unit or (good.get("unit", "") if good else ""),
                    "category": category,
                    "orderCount": 0,
                    "lineCount": 0,
                    "totalQty": 0.0,
                    "amount": 0.0,
                    "customers": defaultdict(lambda: {"count": 0, "qty": 0.0, "amount": 0.0}),
                },
            )
            if p_key not in seen_prod_in_order:
                p_entry["orderCount"] += 1
                seen_prod_in_order.add(p_key)
            p_entry["lineCount"] += 1
            p_entry["totalQty"] += qty
            p_entry["amount"] += amount
            pc = p_entry["customers"][cust]
            pc["count"] += 1
            pc["qty"] += qty
            pc["amount"] += amount

            cat_entry = cat_stats.setdefault(
                category,
                {"name": category, "skus": set(), "orderCount": 0, "lineCount": 0, "amount": 0.0},
            )
            cat_entry["skus"].add(p_key)
            if category not in seen_cat_in_order:
                cat_entry["orderCount"] += 1
                seen_cat_in_order.add(category)
            cat_entry["lineCount"] += 1
            cat_entry["amount"] += amount

            # Customer -> Category -> Item hierarchy for mind map
            c_cat = c_entry["cats"].setdefault(
                category, {"name": category, "count": 0, "amount": 0.0, "items": {}}
            )
            c_cat["count"] += 1
            c_cat["amount"] += amount
            c_item = c_cat["items"].setdefault(
                p_key,
                {
                    "key": p_key,
                    "code": code,
                    "name": name,
                    "spec": p_entry["spec"],
                    "unit": p_entry["unit"],
                    "count": 0,
                    "totalQty": 0.0,
                    "amount": 0.0,
                    "notes": Counter(),
                },
            )
            c_item["count"] += 1
            c_item["totalQty"] += qty
            c_item["amount"] += amount
            if note and not note.startswith("原单待核实"):
                c_item["notes"][note] += 1

            cc_e = cust_cat_w[(cust, category)]
            cc_e["weight"] += 1
            cc_e["amount"] += amount
            cp_e = cat_prod_w[(category, p_key)]
            cp_e["weight"] += 1
            cp_e["qty"] += qty
            cp_e["amount"] += amount
            cu_p = cust_prod_w[(cust, p_key)]
            cu_p["weight"] += 1
            cu_p["qty"] += qty
            cu_p["amount"] += amount

    top_products = []
    for p in prod_stats.values():
        custs = [
            {
                "name": cname,
                "count": info["count"],
                "qty": round(info["qty"], 3),
                "amount": round(info["amount"], 2),
            }
            for cname, info in sorted(
                p["customers"].items(), key=lambda kv: (-kv[1]["count"], -kv[1]["qty"])
            )
        ]
        top_products.append(
            {
                "key": p["key"],
                "code": p["code"],
                "name": p["name"],
                "spec": p["spec"],
                "unit": p["unit"],
                "category": p["category"],
                "orderCount": p["orderCount"],
                "lineCount": p["lineCount"],
                "totalQty": round(p["totalQty"], 3),
                "amount": round(p["amount"], 2),
                "customerCount": len(custs),
                "customers": custs[:10],
            }
        )
    top_products.sort(key=lambda x: (-x["orderCount"], -x["amount"], -x["totalQty"], x["name"]))

    categories = [
        {
            "name": v["name"],
            "skuCount": len(v["skus"]),
            "orderCount": v["orderCount"],
            "lineCount": v["lineCount"],
            "amount": round(v["amount"], 2),
        }
        for v in sorted(cat_stats.values(), key=lambda x: (-x["lineCount"], -x["amount"]))
    ]

    daily = [
        {**v, "amount": round(v["amount"], 2)}
        for _, v in sorted(daily_stats.items())[-14:]
    ]
    sources = sorted(source_stats.values(), key=lambda x: (-x["orders"], -x["lines"]))

    customers_out = []
    for c_entry in sorted(cust_stats.values(), key=lambda x: (-x["orders"], -x["lines"], x["name"])):
        cats_out = []
        for cat in sorted(c_entry["cats"].values(), key=lambda x: (-x["count"], -x["amount"])):
            items_out = []
            for it in sorted(cat["items"].values(), key=lambda x: (-x["count"], -x["totalQty"])):
                items_out.append(
                    {
                        "key": it["key"],
                        "code": it["code"],
                        "name": it["name"],
                        "spec": it["spec"],
                        "unit": it["unit"],
                        "count": it["count"],
                        "totalQty": round(it["totalQty"], 3),
                        "amount": round(it["amount"], 2),
                        "notes": [n for n, _ in it["notes"].most_common(3)],
                    }
                )
            cats_out.append(
                {
                    "name": cat["name"],
                    "count": cat["count"],
                    "amount": round(cat["amount"], 2),
                    "items": items_out[:12],
                }
            )
        customers_out.append(
            {
                "name": c_entry["name"],
                "orders": c_entry["orders"],
                "confirmed": c_entry["confirmed"],
                "lines": c_entry["lines"],
                "amount": round(c_entry["amount"], 2),
                "lastDate": c_entry["lastDate"],
                "topCategories": cats_out,
            }
        )

    # Compact relationship graph (top 10 customers, top 8 categories, top 14 products)
    g_custs = customers_out[:10]
    g_cust_names = {c["name"] for c in g_custs}
    g_cats = categories[:8]
    g_cat_names = {c["name"] for c in g_cats}
    g_prods = [p for p in top_products if p["category"] in g_cat_names][:14]
    g_prod_keys = {p["key"] for p in g_prods}

    edges = []
    for (cname, catname), w in cust_cat_w.items():
        if cname in g_cust_names and catname in g_cat_names:
            edges.append(
                {
                    "from": f"cust:{cname}",
                    "to": f"cat:{catname}",
                    "kind": "cust-cat",
                    "weight": w["weight"],
                    "amount": round(w["amount"], 2),
                }
            )
    for (catname, pkey), w in cat_prod_w.items():
        if catname in g_cat_names and pkey in g_prod_keys:
            edges.append(
                {
                    "from": f"cat:{catname}",
                    "to": f"prod:{pkey}",
                    "kind": "cat-prod",
                    "weight": w["weight"],
                    "qty": round(w["qty"], 3),
                    "amount": round(w["amount"], 2),
                }
            )
    for (cname, pkey), w in cust_prod_w.items():
        if cname in g_cust_names and pkey in g_prod_keys:
            edges.append(
                {
                    "from": f"cust:{cname}",
                    "to": f"prod:{pkey}",
                    "kind": "cust-prod",
                    "weight": w["weight"],
                    "qty": round(w["qty"], 3),
                    "amount": round(w["amount"], 2),
                }
            )

    graph = {
        "customers": [
            {
                "id": f"cust:{c['name']}",
                "label": c["name"],
                "orders": c["orders"],
                "lines": c["lines"],
                "amount": c["amount"],
            }
            for c in g_custs
        ],
        "categories": [
            {
                "id": f"cat:{c['name']}",
                "label": c["name"],
                "count": c["lineCount"],
                "skuCount": c["skuCount"],
                "amount": c["amount"],
            }
            for c in g_cats
        ],
        "products": [
            {
                "id": f"prod:{p['key']}",
                "code": p["code"],
                "label": p["name"],
                "spec": p["spec"],
                "unit": p["unit"],
                "category": p["category"],
                "count": p["lineCount"],
                "orderCount": p["orderCount"],
                "totalQty": p["totalQty"],
                "amount": p["amount"],
            }
            for p in g_prods
        ],
        "edges": edges,
    }

    return {
        "scope": scope,
        "summary": {
            "orders": len(orders),
            "confirmed": confirmed_count,
            "pending": pending_count,
            "customers": len(customers_out),
            "skus": len(top_products),
            "totalLines": total_lines,
            "totalAmount": round(total_amount, 2),
        },
        "sales": {
            "topProducts": top_products[:50],
            "categories": categories,
            "daily": daily,
            "sources": sources,
        },
        "preferences": {
            "customers": customers_out,
            "graph": graph,
        },
    }
