"""Shared employee identities for browser and native clients."""

import hashlib, json, secrets, time, sqlite3
from contextvars import ContextVar
from typing import Literal
import anyio
from fastapi import APIRouter, Request, Response, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from .catalog import db

router = APIRouter(prefix="/api")
_user = ContextVar("employee", default=None)
ttl = 7 * 24 * 3600
cookie = "oa_session"
columns = "id,username,name,role,active"


def init_accounts():
    with db() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS staff(id INTEGER PRIMARY KEY,username TEXT UNIQUE COLLATE NOCASE,name TEXT,role TEXT,active INTEGER,secret TEXT);
        CREATE TABLE IF NOT EXISTS sessions(digest TEXT PRIMARY KEY,employee INTEGER,expires REAL);
        CREATE TABLE IF NOT EXISTS activity(actor INTEGER,action TEXT,subject TEXT,at REAL);
        CREATE TABLE IF NOT EXISTS attempts(account TEXT PRIMARY KEY,started REAL,n INTEGER);
        CREATE INDEX IF NOT EXISTS sessions_employee ON sessions(employee);
        CREATE INDEX IF NOT EXISTS order_owner ON orders(json_extract(doc,'$.assignee'));
        """)


def require(ok, msg="无操作权限", status=403):
    if not ok:
        raise HTTPException(status, msg)


def current():
    u = _user.get()
    require(u, "请先登录", 401)
    return u


def admin():
    u = current()
    require(u["role"] == "admin")
    return u


def actor(r):
    return dict(id=r[0], username=r[1], name=r[2], role=r[3], active=bool(r[4]))


def secret(p, salt=None):
    require(6 <= len(p) <= 128 and p.strip(), "密码须为 6 至 128 位", 400)
    salt = salt or secrets.token_hex(16)
    return (
        salt
        + ":"
        + hashlib.scrypt(
            p.encode(), salt=bytes.fromhex(salt), n=32768, r=8, p=2, maxmem=67108864
        ).hex()
    )


def matches(p, stored):
    return (
        6 <= len(p) <= 128
        and bool(p.strip())
        and secrets.compare_digest(secret(p, stored.split(":")[0]), stored)
    )


def digest(t):
    return hashlib.sha256(t.encode()).hexdigest()


def token(req):
    return req.headers.get("x-session") or req.cookies.get(cookie, "")


def log(c, action, subject, who=None):
    c.execute(
        "INSERT INTO activity VALUES(?,?,?,?)",
        (who or current()["id"], action, str(subject), time.time()),
    )


def _session_actor(digest_hex, now):
    with db() as c:
        return c.execute(
            f"SELECT {columns} FROM staff WHERE active AND id=(SELECT employee FROM sessions WHERE digest=? AND expires>?)",
            (digest_hex, now),
        ).fetchone()


async def guard(req, call_next):
    path = req.url.path.rstrip("/")
    if not path.startswith("/api/"):
        return await call_next(req)
    if req.method != "GET" and req.headers.get("origin") not in [
        None,
        str(req.base_url).rstrip("/"),
    ]:
        return JSONResponse({"detail": "请从本应用内操作"}, 403)
    if path in ["/api/login", "/api/setup"]:
        res = await call_next(req)
    else:
        row = await anyio.to_thread.run_sync(
            _session_actor, digest(token(req)), time.time()
        )
        if not row:
            return JSONResponse({"detail": "请重新登录"}, 401)
        ctx = _user.set(actor(row))
        try:
            if row[3] != "admin" and (
                path.startswith("/api/import")
                or path.startswith("/api/directory")
                and req.method != "GET"
            ):
                return JSONResponse({"detail": "仅管理员可操作"}, 403)
            res = await call_next(req)
        finally:
            _user.reset(ctx)
    res.headers["Cache-Control"] = "no-store"
    return res


class Login(BaseModel):
    username: str = Field(min_length=1, max_length=36, pattern="^[a-zA-Z0-9_.-]+$")
    password: str = Field(max_length=128)


class New(Login):
    name: str = Field(min_length=1, max_length=40)
    role: Literal["staff", "admin"] = "staff"


def create(c, b, role):
    require(b.name.strip(), "请填写姓名", 400)
    try:
        i = c.execute(
            "INSERT INTO staff(username,name,role,active,secret) VALUES(?,?,?,1,?)",
            (b.username, b.name.strip(), role, secret(b.password)),
        ).lastrowid
    except sqlite3.IntegrityError:
        raise HTTPException(409, "工号已存在")
    log(c, "创建账号", i, None if _user.get() else i)
    return actor(c.execute(f"SELECT {columns} FROM staff WHERE id=?", (i,)).fetchone())


@router.get("/setup")
def setup_status():
    with db() as c:
        return {"required": not c.execute("SELECT 1 FROM staff").fetchone()}


@router.post("/setup")
def setup(req: Request, b: New):
    require(
        req.client.host in ("127.0.0.1", "::1", "testclient")
        and req.url.hostname in ("localhost", "127.0.0.1", "::1", "testserver"),
        "仅可在本机初始化",
    )
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(not c.execute("SELECT 1 FROM staff").fetchone(), "已初始化", 409)
        return create(c, b, "admin")


@router.post("/login")
def login(req: Request, b: Login, response: Response):
    now = time.time()
    key = b.username.lower()
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        c.execute("DELETE FROM attempts WHERE started<?", (now - 300,))
        c.execute(
            "INSERT INTO attempts VALUES(?,?,1) ON CONFLICT(account) DO UPDATE SET n=n+1",
            (key, now),
        )
        require(
            c.execute("SELECT n FROM attempts WHERE account=?", (key,)).fetchone()[0]
            <= 10,
            "失败次数过多，请 5 分钟后重试",
            429,
        )
        r = c.execute(
            f"SELECT {columns},secret FROM staff WHERE username=? AND active", (key,)
        ).fetchone()
    require(r and matches(b.password, r[5]), "工号或密码错误，或账号已停用", 401)
    t = secrets.token_urlsafe(36)
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(
            c.execute(
                "SELECT 1 FROM staff WHERE id=? AND secret=? AND active", (r[0], r[5])
            ).fetchone(),
            "工号或密码错误，或账号已停用",
            401,
        )
        c.execute("DELETE FROM attempts WHERE account=?", (key,))
        c.execute(
            "DELETE FROM sessions WHERE expires<=? OR digest=?",
            (now, digest(token(req))),
        )
        c.execute("INSERT INTO sessions VALUES(?,?,?)", (digest(t), r[0], now + ttl))
        log(c, "登录", r[0], r[0])
    response.set_cookie(
        cookie,
        t,
        max_age=ttl,
        httponly=True,
        samesite="strict",
        secure=req.url.scheme == "https",
    )
    return {"user": actor(r), "token": t}


@router.get("/me")
def me():
    return current()


@router.post("/logout")
def logout(req: Request, response: Response):
    with db() as c:
        c.execute("DELETE FROM sessions WHERE digest=?", (digest(token(req)),))
    response.delete_cookie(cookie)
    return {"ok": True}


class Password(BaseModel):
    old: str
    password: str


@router.post("/password")
def password(b: Password):
    i = current()["id"]
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        require(
            matches(
                b.old,
                c.execute("SELECT secret FROM staff WHERE id=?", (i,)).fetchone()[0],
            ),
            "原密码不正确",
            400,
        )
        c.execute("UPDATE staff SET secret=? WHERE id=?", (secret(b.password), i))
        c.execute("DELETE FROM sessions WHERE employee=?", (i,))
        log(c, "修改密码", i)
    return {"ok": True}


@router.get("/staff")
def staff():
    cond = "" if current()["role"] == "admin" else "WHERE active"
    with db() as c:
        return [
            actor(r)
            for r in c.execute(f"SELECT {columns} FROM staff {cond} ORDER BY id")
        ]


@router.post("/staff")
def add(b: New):
    admin()
    with db() as c:
        return create(c, b, b.role)


def assign(c, ids, to):
    r = c.execute("SELECT name FROM staff WHERE active AND id=?", (to,)).fetchone()
    require(r, "请选择在职员工", 400)
    for oid in set(ids):
        found = c.execute("SELECT doc FROM orders WHERE id=?", (oid,)).fetchone()
        require(found, "订单不存在", 404)
        o = json.loads(found[0])
        o.update(assignee=to, version=o["version"] + 1)
        if o.get("transfer") and o["transfer"]["state"] not in ["已签收", "已取消"]:
            o["transfer"]["owner"] = r[0]
        c.execute(
            "UPDATE orders SET doc=?,version=? WHERE id=?",
            (json.dumps(o, ensure_ascii=False), o["version"], oid),
        )
        log(c, "指派给 " + str(to), oid)


class Patch(BaseModel):
    name: str | None = Field(None, max_length=40)
    role: Literal["staff", "admin"] | None = None
    active: bool | None = None
    password: str | None = None
    transferTo: int | None = None


@router.patch("/staff/{i}")
def patch(i: int, b: Patch):
    me = admin()
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        r = c.execute(f"SELECT {columns},secret FROM staff WHERE id=?", (i,)).fetchone()
        require(r, "员工不存在", 404)
        name = (r[2] if b.name is None else b.name).strip()
        role = b.role or r[3]
        active = r[4] if b.active is None else b.active
        require(name, "请填写姓名", 400)
        require(
            i != me["id"] or (active and role == "admin" and not b.password),
            "请保留当前管理员，改密请用个人入口",
            400,
        )
        if not active:
            ids = [
                x[0]
                for x in c.execute(
                    """SELECT id FROM orders WHERE json_extract(doc,'$.assignee')=?
                    AND NOT (
                      json_extract(doc,'$.status')='已确认'
                      AND coalesce(json_extract(doc,'$.delivery.state'),'')='已签收'
                      AND (json_extract(doc,'$.transfer') IS NULL OR json_extract(doc,'$.transfer.state') IN ('已签收','已取消'))
                    )""",
                    (i,),
                )
            ]
            if ids:
                require(b.transferTo and b.transferTo != i, "请先选择任务接收人", 409)
                assign(c, ids, b.transferTo)
        c.execute(
            "UPDATE staff SET name=?,role=?,active=?,secret=? WHERE id=?",
            (name, role, active, secret(b.password) if b.password else r[5], i),
        )
        if not active or role != r[3] or b.password:
            c.execute("DELETE FROM sessions WHERE employee=?", (i,))
        if active and name != r[2]:
            opened = [
                x[0]
                for x in c.execute(
                    "SELECT id FROM orders WHERE json_extract(doc,'$.assignee')=? AND json_extract(doc,'$.transfer.state') NOT IN ('已签收','已取消')",
                    (i,),
                )
            ]
            assign(c, opened, i)
        log(c, "更新账号", i)
        return actor((i, r[1], name, role, active))


class Assignment(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=2000)
    assignee: int


@router.post("/assign")
def assignment(b: Assignment):
    admin()
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        assign(c, b.ids, b.assignee)
    return {"ok": True}
