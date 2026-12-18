"""Translate one question and a bounded set of filters into a read-only tool call."""

import json
import os
import re
from datetime import date, datetime, timedelta, timezone
from typing import Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field

from .extract import CHAT_URL, MODELS

MODEL = MODELS[0]
CN = timezone(timedelta(hours=8))
PROMPT = """你是食品配送订单助手的查询规划器。只输出一个JSON对象，禁止SQL或执行指令。
例 {"tool":"history","customer":"青松小学","product":"","start":"","end":"","status":"","owner":"","source":"","order":"","reply":"","title":"青松小学历史采购"}
tool取值：
history 客户买过什么、购买数量、明细；preference 喜好、复购、常买或热销（按订单次数）；
orders 订单列表、状态、待审/待分派、订单量、交付；customers 客户名单、谁买过某商品；
notes 备注或加工；transfer 调货跟进；goods 商品库、参考价、库存；crew 卸货；pork 白条测算；
help 闲聊、用法、不支持的问题。只有help可用reply简短答复，不能捏造数据、指示或声称已修改。
customer仅填客户名原文片段，owner仅填负责人员姓名或本人，order仅填订单号，product仅填商品关键词。无条件用空串。
status为空或草稿、待审核、已确认、待分派，source为空或阳光平台、扫描、政企、菜单。按配送日期筛选，start和end为含首尾的YYYY-MM-DD。未指定时间不限制。
title必填：用4到12个汉字概括本轮主题（如「热销商品排行」「实验小学六订单」「未完成调货跟进」），不要带标点或引号。
仅当是追问才继承上轮相关条件，切换问题时清空。不要把客户当作负责人。问题模糊可用help追问。"""


class Plan(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, str_max_length=100)
    tool: Literal[
        "history",
        "preference",
        "orders",
        "customers",
        "notes",
        "transfer",
        "goods",
        "crew",
        "pork",
        "help",
    ]
    customer: str = ""
    product: str = ""
    start: str = ""
    end: str = ""
    status: str = ""
    owner: str = ""
    source: str = ""
    order: str = ""
    reply: str = Field(default="", max_length=450)
    title: str = Field(default="", max_length=24)


def summarize_title(p: Plan, q: str) -> str:
    """Return a concise 4-16 char sidebar title, preferring AI-generated title."""
    raw = re.sub(r"[「」『』《》\"'“”‘’？?！!。，,\s]+", "", (p.title or "").strip())
    if len(raw) >= 2:
        return raw[:18]
    c = (p.customer or "").strip()
    prod = (p.product or "").strip()
    st = (p.status or "").strip()
    if p.tool == "preference":
        if c:
            return f"{c}采购偏好"[:18]
        return "热销商品排行"
    if p.tool == "orders":
        if c and st:
            return f"{c}{st}订单"[:18]
        if c:
            return f"{c}订单查询"[:18]
        if st:
            return f"{st}订单汇总"[:18]
        return "订单汇总查询"
    if p.tool == "history":
        if c and prod:
            return f"{c}{prod}采购"[:18]
        if c:
            return f"{c}采购明细"[:18]
        return "历史采购查询"
    if p.tool == "customers":
        return (f"购买{prod}的客户" if prod else "客户名单查询")[:18]
    if p.tool == "goods":
        return (f"{prod}价格与库存" if prod else "商品库查询")[:18]
    if p.tool == "transfer":
        return (f"{c}调货跟进" if c else "未完成调货跟进")[:18]
    if p.tool == "notes":
        return (f"{c}加工备注" if c else "订单备注核查")[:18]
    if p.tool == "crew":
        return "卸货排班查询"
    if p.tool == "pork":
        return "白条测算查询"
    cleaned = re.sub(r"^(请|帮我|麻烦|给我|查一下|查询|看看)", "", (q or "").strip())
    cleaned = re.sub(r"[？?！!。]+$", "", cleaned).strip()
    return (cleaned or (q or "").strip() or "新对话")[:18]


def today():
    return datetime.now(CN).date()


def infer(q, previous, thinking="standard"):
    token = os.getenv("ORIGO_API_KEY")
    if not token or os.getenv("ORDER_ALLOW_EXTERNAL") != "1":
        return None
    # Only send user input and prior filters. No rows, names from the DB or chat transcript.
    prev = {k: v for k, v in (previous or {}).items() if k != "title"}
    data = dict(today=str(today()), previous=prev, question=q)
    mode = thinking if thinking in ("fast", "standard", "deep") else "standard"
    body = {
        "model": MODEL,
        "max_tokens": 600 if mode != "deep" else 1000,
        "messages": [
            {"role": "system", "content": PROMPT},
            {"role": "user", "content": json.dumps(data, ensure_ascii=False)},
        ],
    }
    if mode == "fast":
        body["thinking"] = {"type": "disabled"}
    try:
        response = httpx.post(
            CHAT_URL,
            headers={"Authorization": "Bearer " + token},
            json=body,
            timeout=10 if mode == "fast" else 15 if mode == "standard" else 28,
            trust_env=False,
        )
        response.raise_for_status()
        message = response.json()["choices"][0]["message"]["content"]
        obj = json.loads(message[message.index("{") : message.rindex("}") + 1])
        return Plan.model_validate({k: v for k, v in obj.items() if v is not None})
    except (
        TypeError,
        KeyError,
        IndexError,
        ValueError,
        AttributeError,
        httpx.HTTPError,
    ):
        return None


def fallback(q, last):
    """Narrow offline fallback. Never turn an unknown name into a global search."""
    tool = next(
        (
            name
            for name, pattern in [
                ("transfer", "调货|到仓|签收"),
                ("crew", "卸货|排班"),
                ("pork", "白条"),
                ("notes", "备注|切配"),
                ("goods", "价格|多少钱|参考价|库存|商品库"),
                ("preference", "喜欢|爱买|最常|常买|复购|热销|偏好|常购|卖得最好|销量|排行"),
                ("customers", "谁买|哪些客户买|客户名单"),
                ("history", "买|采购过|订过|购过"),
                ("orders", "订单|待审|待分派|已确认|配送|草稿"),
            ]
            if re.search(pattern, q)
        ),
        None,
    )
    if not tool and last and re.search("他|她|它|那|上月|本月|昨天|今天|明天|呢", q):
        tool = last.get("tool")
    p = Plan(tool=tool or "help")
    subject = re.sub(
        r"^(请|帮我|能否|我想|麻烦|给我|查询|查查|查一下|查下|查|看看|看下|一下|客户|那|再|的| )+",
        "",
        q,
    )
    subject = re.sub(
        r"(最近|近|过去)\d+天|昨天|今天|明天|本月|上月|上个月|这个月|最近|上次",
        "",
        subject,
    )
    if tool in ("goods", "customers"):
        p.product = re.sub(
            r"谁买过|哪些客户买过|商品库|还有多少|的?价格.*|的?参考价.*|多少钱.*|库存.*|[？?]",
            "",
            subject,
        )
    else:
        m = re.match(
            r"(.+?)(?:平时|之前|都|最常|最爱|最喜欢|经常|喜欢|爱买|常买|买|订过|采购过|复购|的订单|的偏好|的备注|的调货|的常购)",
            subject,
        )
        if m and m[1] not in (
            "客户",
            "大家",
            "哪些客户",
            "谁",
            "什么",
            "哪些商品",
            "哪个商品",
        ):
            p.customer = m[1].rstrip("的")[:100]
        if not p.customer and last.get("customer") and last["customer"] in q:
            p.customer = last["customer"]
    school = re.search(r"([一-龥A-Za-z0-9]{1,22}?(?:小学|学校|中学|幼儿园|公司|食堂)[一二三四五六七八九十零两\d号]*)", subject)
    if school and tool not in ("goods", "customers"):
        p.customer = school[1]
    elif tool in ("orders", "notes", "transfer") and not p.customer:
        m = re.match(
            r"(.{1,28}?)(?:有多少|有几|有哪些|的)?(?:待审核|已确认|待分派|订单|备注|调货)",
            subject,
        )
        if m and m[1] not in (
            "有哪些",
            "有多少",
            "还有哪些",
            "还有",
            "查看",
            "全部",
            "所有",
            "哪些",
            "还有多少",
            "待审核",
            "已确认",
            "待分派",
            "我的",
            "今天的",
            "所有的",
        ):
            p.customer = m[1].rstrip("的")
    if tool in ("history", "preference"):
        m = re.search(
            r"(?:买|购|订)(?:了|过)?(?:多少|几)?(?:斤|公斤|箱|件|袋|包|瓶|个)?(.{1,30}?)(?:有多少|多少|的数量|吗|呢)?[？?。]*$",
            subject,
        )
        if (
            m
            and m[1] not in ("？", "?", "。")
            and not re.search(
                "什么|哪些|多少|几次|商品|东西|过吗|最|^过$|^了$|^吗$|^过什么", m[1]
            )
        ):
            p.product = m[1]
    if re.search(r"上个?月|本月|这个月", q):
        d = today().replace(day=1)
        if re.search(r"上个?月", q):
            d -= timedelta(days=1)
            p.end = str(d)
        else:
            p.end = str(today())
        p.start = str(d.replace(day=1))
    return p


def plan(q, last, thinking="standard"):
    if re.search(
        r"^(帮我|请|直接|给我|把|将|\s)*(删除|修改|新增|创建|下单|更新|分派给|取消订单|确认订单)|密码|密钥|令牌|登录凭证",
        q,
    ):
        return Plan(
            tool="help",
            reply="我只能查询当前账号有权查看的业务资料，不能更改单据或查询登录凭据。",
        ), False
    # Customer identity is resolved on the server. For follow-ups the model
    # only needs to know whether there was a selected customer.
    context = {
        k: v
        for k, v in last.items()
        if k in ("tool", "product", "start", "end", "status", "source") and v
    }
    for k in ("customer", "owner", "order"):
        if last.get(k):
            context[k] = "上轮" + k
    model = infer(re.sub(r"1[3-9]\d{9}", "[电话]", q), context, thinking)
    p = model or fallback(q, last)
    for k in ("customer", "owner", "order"):
        v = getattr(p, k)
        if v in (
            "他",
            "她",
            "它",
            "他们",
            "这位客户",
            "该客户",
            "这家",
            "同上",
            "上一个",
            "上轮" + k,
        ) or (v and v not in q and v.startswith("上轮")):
            setattr(p, k, last.get(k, ""))
    if p.customer in (
        "学校",
        "食堂",
        "客户",
        "全部客户",
        "所有客户",
        "全部",
        "所有学校",
    ):
        p.customer = ""
    if (
        p.tool not in ("goods", "help", "pork")
        and not p.customer
        and last.get("customer")
        and (
            re.search(r"他|她|它|这家|该客户|这个客户|上次|刚才|^那|呢[？?]?$", q)
            or re.fullmatch(r"(最?近\d+天|昨天|今天|明天|上个?月|本月|这个月)[？?]?", q)
        )
        and not re.search("所有|全部|全公司|大家", q)
    ):
        p.customer = last["customer"]
    if (
        p.tool in ("history", "preference")
        and not p.customer
        and not last.get("customer")
        and re.search("他|她|该客户|这个客户", q)
    ):
        return Plan(
            tool="help", reply="请告诉我客户姓名或学校名称，记得其中几个字也可以。"
        ), bool(model)
    if p.customer and len(p.customer) > 100:
        return Plan(tool="help", reply="请单独输入客户名和要查询的商品。"), False
    if p.status not in ("草稿", "待审核", "已确认", "待分派"):
        p.status = ""
    if m := re.search("待审核|已确认|待分派|草稿", q):
        p.status = m[0]
    if p.source not in ("政企", "阳光平台", "菜单", "扫描"):
        p.source = ""
    for word, n in (("今天", 0), ("明天", 1), ("昨天", -1), ("后天", 2)):
        if word in q and not re.search("到|至|最近|以[前后]|以来", q):
            p.start = p.end = str(today() + timedelta(days=n))
    if m := re.search(r"(?:最近|近|过去)\s*(\d{1,4})\s*天", q):
        p.start = str(today() - timedelta(days=max(0, int(m[1]) - 1)))
        p.end = str(today())
    try:
        for v in (p.start, p.end):
            if v and date.fromisoformat(v).isoformat() != v:
                raise ValueError
        if p.end and p.start > p.end:
            raise ValueError
    except ValueError:
        return Plan(
            tool="help", reply="请确认配送日期范围，例如 2026-12-14 到 2026-12-20。"
        ), False
    p.title = summarize_title(p, q)
    return p, bool(model)
