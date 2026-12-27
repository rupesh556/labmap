"""One admin password, sessions in an HttpOnly cookie."""

import hashlib
import hmac
import secrets
import time

from fastapi import HTTPException, Request, Response

from . import db

COOKIE = "labmap_session"
SESSION_SECONDS = 7 * 24 * 3600
MAX_FAILURES, FAILURE_WINDOW = 5, 300
_failures: dict[str, list[float]] = {}


def _scrypt(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1)


def _sha(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def is_set_up() -> bool:
    with db.connect() as con:
        return con.execute("SELECT 1 FROM settings WHERE key = 'password'").fetchone() is not None


def set_first_password(password: str) -> bool:
    """False when a password exists already: setup works only once."""
    salt = secrets.token_bytes(16)
    value = f"{salt.hex()}:{_scrypt(password, salt).hex()}"
    with db.connect() as con:
        return con.execute("INSERT OR IGNORE INTO settings VALUES ('password', ?)", (value,)).rowcount > 0


def check_password(password: str, client: str) -> None:
    now = time.time()
    recent = [t for t in _failures.get(client, []) if now - t < FAILURE_WINDOW]
    if len(recent) >= MAX_FAILURES:
        raise HTTPException(429, "Too many wrong passwords. Try again in a few minutes.")
    with db.connect() as con:
        row = con.execute("SELECT value FROM settings WHERE key = 'password'").fetchone()
    if row:
        salt, expected = (bytes.fromhex(p) for p in row["value"].split(":"))
        if hmac.compare_digest(_scrypt(password, salt), expected):
            _failures.pop(client, None)
            return
    _failures[client] = [*recent, now]
    raise HTTPException(401, "Wrong password")


def start_session(request: Request, response: Response) -> None:
    token = secrets.token_urlsafe(32)
    now = time.time()
    with db.connect() as con:
        con.execute("DELETE FROM sessions WHERE expires < ?", (now,))
        con.execute("INSERT INTO sessions VALUES (?, ?)", (_sha(token), now + SESSION_SECONDS))
    response.set_cookie(
        COOKIE, token, max_age=SESSION_SECONDS, httponly=True, samesite="strict", secure=request.url.scheme == "https"
    )


def end_session(request: Request, response: Response) -> None:
    with db.connect() as con:
        con.execute("DELETE FROM sessions WHERE token_hash = ?", (_sha(request.cookies.get(COOKIE, "")),))
    response.delete_cookie(COOKIE)


def is_logged_in(request: Request) -> bool:
    token = request.cookies.get(COOKIE)
    if not token:
        return False
    with db.connect() as con:
        return con.execute(
            "SELECT 1 FROM sessions WHERE token_hash = ? AND expires > ?", (_sha(token), time.time())
        ).fetchone() is not None


def require_login(request: Request) -> None:
    if not is_logged_in(request):
        raise HTTPException(401, "Not logged in")
