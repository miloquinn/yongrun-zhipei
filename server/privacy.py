"""Project only non-financial product attributes. Mask imported customer names."""

import re, hashlib


def product_view(p):
    keep = {
        "商品类别",
        "产地",
        "用途",
        "基本单位",
        "配送单位",
        "包装规格",
        "保质期",
        "规格",
        "净含量",
        "品牌",
        "商品品牌",
        "商品名称",
        "商品条码",
        "商品代码",
        "本地停用",
        "状态",
        "储存条件",
        "储存方式",
        "是否淘汰",
        "停售",
        "休眠标记",
    }
    p["fields"] = {k: v for k, v in p.get("fields", {}).items() if k in keep}
    if isinstance(p.get("price_cents"), int):
        p["fields"]["参考单价"] = f"¥{p['price_cents'] / 100:.2f}/{p['unit']}"
    return p


def alias(name):
    if re.fullmatch("实验学校[一二三四五六七八九十]{1,3}", name.strip()):
        return name.strip()
    cities = "海市 农国市 云川市 澄湾市 青屿市 临溪市 江禾市 岚洲市 东浦市 松泉市 南泽市 星湖市".split()
    campuses = "第一 第二 第三 第四 第五 第六 滨河 文澜 长宁 锦华 育才 明德 新城 东湖 南苑 望江 春禾 向阳 青松 北城".split()
    kinds = "实验学校 小学 中学 实验小学 外国语学校".split()
    if any(name.startswith(city) for city in cities) and any(
        name == city + campus + kind
        for city in cities
        for campus in campuses
        for kind in kinds
    ):
        return name
    n = int(hashlib.sha256(name.strip().encode()).hexdigest()[:12], 16)
    return (
        cities[n % len(cities)]
        + campuses[n // len(cities) % len(campuses)]
        + kinds[n // (len(cities) * len(campuses)) % len(kinds)]
    )


def redact(s, names):
    for n in names:
        if n:
            s = s.replace(n, "[客户]")
    if re.search(
        r"元|[￥¥]|单价|总价|金额|价格|学校|小学|幼儿园|中学|校区|食堂|1[3-9]\d{9}", s
    ):
        return "[敏感信息已隐藏，请核实]"
    return s
