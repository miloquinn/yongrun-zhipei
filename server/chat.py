"""Account-owned, searchable conversations shared by web and iOS."""

import json
import time
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, Field

from . import accounts, chat_plan, chat_queries
from .catalog import db

router = APIRouter(prefix="/api/chat")


def init_chat():
    with db() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS chat_turns(
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            employee INTEGER NOT NULL, role TEXT NOT NULL, thread TEXT NOT NULL,
            question TEXT NOT NULL, answer TEXT NOT NULL, refs TEXT NOT NULL,
            scope TEXT NOT NULL, plan TEXT NOT NULL, ai INTEGER NOT NULL, created INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS chat_owner ON chat_turns(employee,role,thread,seq);
        """)


class Search(BaseModel):
    q: str = Field(default="", max_length=100)
    before: int = Field(default=0, ge=0, lt=2**63)


class Ask(BaseModel):
    id: UUID
    question: str = Field(min_length=1, max_length=600)
    after: int = Field(ge=0, lt=2**63)
    thinking: Literal["fast", "standard", "deep"] = "standard"


def access(u):
    # A transferred order must also disappear from the former owner's saved results.
    clause = "employee=? AND role=?"
    if u["role"] != "admin":
        clause += """ AND NOT EXISTS (
         SELECT 1 FROM json_each(chat_turns.scope) x LEFT JOIN orders o ON o.id=x.value
         WHERE json_extract(o.doc,'$.assignee') IS NOT ?)"""
    return clause, [u["id"], u["role"]] + ([u["id"]] if u["role"] != "admin" else [])


@router.post("/search")
def search(b: Search):
    clause, args = access(accounts.current())
    with db() as c:
        rows = c.execute(
            f"""WITH visible AS (
            SELECT seq,thread,question,answer,plan,created FROM chat_turns WHERE {clause}),
          hits AS (SELECT thread,max(seq) last FROM visible
          WHERE instr(lower(question),lower(?)) OR instr(lower(answer),lower(?)) GROUP BY thread)
          SELECT h.thread,h.last,t.created,
          COALESCE(
            (SELECT json_extract(plan,'$.title') FROM visible
             WHERE thread=h.thread AND coalesce(json_extract(plan,'$.title'),'')!=''
               AND coalesce(json_extract(plan,'$.tool'),'')!='help' ORDER BY seq LIMIT 1),
            (SELECT json_extract(plan,'$.title') FROM visible
             WHERE thread=h.thread AND coalesce(json_extract(plan,'$.title'),'')!='' ORDER BY seq LIMIT 1),
            ''
          ),
          COALESCE(
            (SELECT question FROM visible WHERE thread=h.thread AND coalesce(json_extract(plan,'$.tool'),'')!='help' ORDER BY seq LIMIT 1),
            (SELECT question FROM visible WHERE thread=h.thread ORDER BY seq LIMIT 1)
          ),
          COALESCE(
            (SELECT plan FROM visible WHERE thread=h.thread AND coalesce(json_extract(plan,'$.tool'),'')!='help' ORDER BY seq LIMIT 1),
            (SELECT plan FROM visible WHERE thread=h.thread ORDER BY seq LIMIT 1)
          ),
          t.question,t.answer,(SELECT max(seq) FROM visible WHERE thread=h.thread) FROM hits h JOIN visible t ON t.seq=h.last
          WHERE h.last<? ORDER BY h.last DESC LIMIT 31""",
            args + [b.q.strip(), b.q.strip(), b.before or 2**63 - 1],
        ).fetchall()
    items = []
    for tid, seq, at, saved_title, first_q, first_plan, q, a, latest in rows[:30]:
        full = q + " · " + a.replace("\n", " ")
        loc = max(0, full.lower().find(b.q.strip().lower()) - 12)
        title = (saved_title or "").strip()
        if not title:
            try:
                p_obj = chat_plan.Plan.model_validate(json.loads(first_plan or "{}"))
            except Exception:
                p_obj = chat_plan.fallback(first_q or "", {})
            title = chat_plan.summarize_title(p_obj, first_q or "")
        items.append(
            dict(
                id=tid,
                seq=seq,
                latest=latest,
                time=at,
                title=title[:48],
                snippet=full[loc : loc + 80],
            )
        )
    return dict(items=items, more=len(rows) > 30)


def page(c, u, tid, before=0):
    clause, args = access(u)
    rows = c.execute(
        f"""SELECT seq,question,answer,refs,ai,created FROM chat_turns
        WHERE {clause} AND thread=? AND seq<? ORDER BY seq DESC LIMIT 21""",
        args + [tid, before or 2**63 - 1],
    ).fetchall()
    turns = [
        dict(seq=s, question=q, answer=a, refs=json.loads(r), ai=bool(ai), time=t)
        for s, q, a, r, ai, t in reversed(rows[:20])
    ]
    return dict(id=tid, turns=turns, more=len(rows) > 20, version=stamp(c, u, tid))


def stamp(c, u, tid):
    clause, args = access(u)
    rows = c.execute(
        f"SELECT seq FROM chat_turns WHERE {clause} AND thread=? ORDER BY seq",
        args + [tid],
    )
    import hashlib

    return hashlib.sha256(",".join(str(r[0]) for r in rows).encode()).hexdigest()[:24]


@router.get("/{tid}/version")
def version(tid: UUID):
    with db() as c:
        return {"version": stamp(c, accounts.current(), str(tid))}


@router.get("/{tid}")
def read(tid: UUID, before: int = Query(default=0, ge=0, lt=2**63)):
    with db() as c:
        c.execute("BEGIN")
        result = page(c, accounts.current(), str(tid).lower(), before)
    accounts.require(result["turns"] or before, "对话已删除或无权查看", 404)
    return result


def previous(c, u, b):
    clause, args = access(u)
    row = c.execute(
        f"""SELECT seq,plan FROM chat_turns WHERE {clause} AND thread=?
        ORDER BY seq DESC LIMIT 1""",
        args + [str(b.id)],
    ).fetchone()
    accounts.require(
        (row[0] if row else 0) == b.after, "对话已在另一端更新，请刷新后再发送。", 409
    )
    return json.loads(row[1]) if row else {}


@router.post("/ask")
def ask(b: Ask, request: Request):
    u = accounts.current()
    q = b.question.strip()
    accounts.require(q, "请输入问题", 400)
    with db() as c:
        last = previous(c, u, b)
    p, ai = chat_plan.plan(q, last, b.thinking)
    # No network I/O with a DB transaction open. User questions and filter state
    # are the only inputs to the planner; fixed queries produce the answer.
    plan = p.model_dump(exclude={"reply"}, exclude_defaults=True)
    with db() as c:
        c.execute("PRAGMA query_only=ON")
        dependencies = set()
        answer, rows = chat_queries.lookup(c, p, u, q, dependencies, b.thinking)
    refs = [
        dict(
            id=r["id"],
            label=" · ".join(
                chat_queries.trim(r[k], 40) for k in ("name", "date", "status")
            ),
        )
        for r in rows[:5]
    ]
    ids = sorted(dependencies) if u["role"] != "admin" else []
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        accounts.require(
            c.execute(
                """SELECT 1 FROM staff s JOIN sessions t ON s.id=t.employee
          WHERE s.id=? AND s.active AND s.role=? AND t.digest=? AND t.expires>?""",
                (
                    u["id"],
                    u["role"],
                    accounts.digest(accounts.token(request)),
                    time.time(),
                ),
            ).fetchone(),
            "请重新登录",
            401,
        )
        previous(c, u, b)
        if ids:
            count = c.execute(
                """SELECT count(*) FROM orders WHERE json_extract(doc,'$.assignee')=?
             AND id IN (SELECT value FROM json_each(?))""",
                (u["id"], json.dumps(ids)),
            ).fetchone()[0]
            accounts.require(count == len(ids), "订单已交接，请重新查询", 409)
        c.execute(
            """INSERT INTO chat_turns(employee,role,thread,question,answer,refs,scope,plan,ai,created)
          VALUES(?,?,?,?,?,?,?,?,?,?)""",
            (
                u["id"],
                u["role"],
                str(b.id),
                q,
                answer,
                json.dumps(refs, ensure_ascii=False),
                json.dumps(ids),
                json.dumps(plan, ensure_ascii=False),
                int(ai),
                int(time.time()),
            ),
        )
        return page(c, u, str(b.id))


@router.delete("/{tid}")
def remove(tid: UUID, after: int = Query(gt=0, lt=2**63)):
    u = accounts.current()
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        clause, args = access(u)
        latest = c.execute(
            f"SELECT max(seq) FROM chat_turns WHERE {clause} AND thread=?",
            args + [str(tid)],
        ).fetchone()[0]
        accounts.require(latest == after, "对话已更新，请查看最新记录后再删除。", 409)
        c.execute(
            "DELETE FROM chat_turns WHERE employee=? AND role=? AND thread=?",
            (u["id"], u["role"], str(tid)),
        )
    return {"ok": True}
