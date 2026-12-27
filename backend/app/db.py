"""SQLite storage. The whole lab is one JSON document with a revision number, so a save is atomic."""

import json
import os
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

DB_PATH = Path(os.environ.get("LABMAP_DB", Path(__file__).resolve().parents[2] / "data" / "labmap.db"))

SCHEMA = """
CREATE TABLE IF NOT EXISTS lab (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL, doc TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, expires REAL NOT NULL);
CREATE TABLE IF NOT EXISTS switches (device_id TEXT PRIMARY KEY, community TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS takeovers (id INTEGER PRIMARY KEY, pair_id TEXT NOT NULL, device_id TEXT NOT NULL, at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS seen (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (kind, id));
CREATE TABLE IF NOT EXISTS plans (id TEXT PRIMARY KEY, image BLOB NOT NULL, added REAL NOT NULL);
CREATE TABLE IF NOT EXISTS discovered (
    id INTEGER PRIMARY KEY,
    ip TEXT NOT NULL,
    mac TEXT NOT NULL DEFAULT '',
    hostname TEXT NOT NULL DEFAULT '',
    services TEXT NOT NULL DEFAULT '[]',
    kind TEXT NOT NULL DEFAULT 'other',
    hidden INTEGER NOT NULL DEFAULT 0,
    last_seen REAL NOT NULL
);
"""

EMPTY_LAB = {"networks": [], "devices": [], "links": [], "racks": [], "pairs": [], "types": [], "floors": []}


@contextmanager
def connect():
    con = sqlite3.connect(DB_PATH, timeout=10)
    con.row_factory = sqlite3.Row
    try:
        with con:  # commits, or rolls back on an exception
            yield con
    finally:
        con.close()


def init() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with connect() as con:
        con.executescript(SCHEMA)
        # Found by scanning "0.0.0.0", which only ever was this server itself
        con.execute("DELETE FROM discovered WHERE ip LIKE '0.%'")
        if "maker" not in [c["name"] for c in con.execute("PRAGMA table_info(discovered)")]:
            con.execute("ALTER TABLE discovered ADD COLUMN maker TEXT NOT NULL DEFAULT ''")
        if "user_rev" not in [c["name"] for c in con.execute("PRAGMA table_info(lab)")]:
            con.execute("ALTER TABLE lab ADD COLUMN user_rev INTEGER NOT NULL DEFAULT 1")
            con.execute("UPDATE lab SET user_rev = rev")
        con.execute("INSERT OR IGNORE INTO lab VALUES (1, 1, ?, 1)", (json.dumps(EMPTY_LAB),))


def load_lab() -> tuple[int, dict]:
    with connect() as con:
        row = con.execute("SELECT rev, doc FROM lab").fetchone()
    return row["rev"], json.loads(row["doc"])


def save_lab(rev: int, doc: dict) -> int | None:
    """Returns the new revision, or None when somebody else saved since `rev`.

    What the switches changed since then is no conflict: they are read again after a save.
    """
    with connect() as con:
        row = con.execute(
            "UPDATE lab SET rev = rev + 1, user_rev = rev + 1, doc = ? WHERE ? BETWEEN user_rev AND rev RETURNING rev",
            (json.dumps(doc), rev),
        ).fetchall()
    return row[0]["rev"] if row else None


def save_synced(rev: int, doc: dict) -> bool:
    """Saves what a switch changed, if the lab is still at `rev`."""
    with connect() as con:
        return con.execute("UPDATE lab SET rev = rev + 1, doc = ? WHERE rev = ?", (json.dumps(doc), rev)).rowcount > 0


def add_plan(id: str, image: bytes) -> None:
    """Keeps the map of a floor. Maps no floor has used for a week go; until then, undo can bring them back."""
    used = [f["plan"] for f in load_lab()[1].get("floors", []) if f.get("plan")]
    with connect() as con:
        con.execute(f"DELETE FROM plans WHERE added < ? AND id NOT IN ({','.join('?' * len(used))})", (time.time() - 7 * 86400, *used))
        con.execute("INSERT INTO plans VALUES (?, ?, ?)", (id, image, time.time()))


def plan(id: str) -> bytes | None:
    with connect() as con:
        row = con.execute("SELECT image FROM plans WHERE id = ?", (id,)).fetchone()
    return row["image"] if row else None


def setting(key: str) -> str | None:
    with connect() as con:
        row = con.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else None


def set_setting(key: str, value: str) -> None:
    with connect() as con:
        con.execute("INSERT OR REPLACE INTO settings VALUES (?, ?)", (key, value))


def keep_seen(kind: str, id: str, data: dict) -> None:
    """Keeps what was last seen of a switch or a failover pair, so that it can still be shown after a restart."""
    with connect() as con:
        con.execute("INSERT OR REPLACE INTO seen VALUES (?, ?, ?)", (kind, id, json.dumps(data)))


def load_seen(kind: str) -> dict[str, dict]:
    with connect() as con:
        return {r["id"]: json.loads(r["data"]) for r in con.execute("SELECT * FROM seen WHERE kind = ?", (kind,))}


def forget_seen(kind: str, id: str) -> None:
    with connect() as con:
        con.execute("DELETE FROM seen WHERE kind = ? AND id = ?", (kind, id))


def switch_communities() -> dict[str, str]:
    with connect() as con:
        return {r["device_id"]: r["community"] for r in con.execute("SELECT * FROM switches")}


def set_switch(device_id: str, community: str | None) -> None:
    with connect() as con:
        if community is None:
            con.execute("DELETE FROM switches WHERE device_id = ?", (device_id,))
        else:
            con.execute("INSERT OR REPLACE INTO switches VALUES (?, ?)", (device_id, community))


def add_takeover(pair_id: str, device_id: str) -> bool:
    """Notes who works in a failover pair, and tells whether that is somebody else than before. Keeps the last 50 of each pair."""
    with connect() as con:
        last = con.execute("SELECT device_id FROM takeovers WHERE pair_id = ? ORDER BY id DESC LIMIT 1", (pair_id,)).fetchone()
        if last and last["device_id"] == device_id:
            return False
        con.execute("INSERT INTO takeovers (pair_id, device_id, at) VALUES (?, ?, ?)", (pair_id, device_id, time.time()))
        con.execute(
            "DELETE FROM takeovers WHERE pair_id = ? AND id NOT IN (SELECT id FROM takeovers WHERE pair_id = ? ORDER BY id DESC LIMIT 50)",
            (pair_id, pair_id),
        )
    return True


def takeovers() -> dict[str, list[dict]]:
    """Per pair, newest first."""
    found: dict[str, list[dict]] = {}
    with connect() as con:
        for r in con.execute("SELECT * FROM takeovers ORDER BY id DESC"):
            found.setdefault(r["pair_id"], []).append({"device": r["device_id"], "at": r["at"]})
    return found


def upsert_discovered(host: dict) -> None:
    """A host is the same one when its MAC matches; without a MAC, when its IP does."""
    with connect() as con:
        row = None
        if host["mac"]:
            row = con.execute("SELECT id FROM discovered WHERE mac = ?", (host["mac"],)).fetchone()
        if row is None:
            row = con.execute(
                "SELECT id FROM discovered WHERE ip = ? AND (mac = '' OR ? = '')", (host["ip"], host["mac"])
            ).fetchone()
        values = (host["ip"], host["mac"], host["maker"], host["hostname"], json.dumps(host["services"]), host["kind"], time.time())
        if row:
            con.execute(
                "UPDATE discovered SET ip = ?, mac = COALESCE(NULLIF(?, ''), mac),"
                " maker = COALESCE(NULLIF(?, ''), maker),"
                " hostname = COALESCE(NULLIF(?, ''), hostname), services = ?, kind = ?, last_seen = ? WHERE id = ?",
                (*values, row["id"]),
            )
        else:
            con.execute(
                "INSERT INTO discovered (ip, mac, maker, hostname, services, kind, last_seen)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                values,
            )


def fill_macs(known: dict[str, tuple[str, str]]) -> None:
    """Adds MAC address and maker, by IP, to devices that were found without."""
    with connect() as con:
        taken = {r["mac"] for r in con.execute("SELECT mac FROM discovered")}
        for r in con.execute("SELECT id, ip FROM discovered WHERE mac = ''").fetchall():
            mac, maker = known.get(r["ip"], ("", ""))
            if mac and mac not in taken:
                taken.add(mac)
                con.execute("UPDATE discovered SET mac = ?, maker = ? WHERE id = ?", (mac, maker, r["id"]))


def list_discovered() -> list[dict]:
    with connect() as con:
        rows = con.execute("SELECT * FROM discovered").fetchall()
    hosts = [{**dict(r), "services": json.loads(r["services"]), "hidden": bool(r["hidden"])} for r in rows]
    return sorted(hosts, key=lambda h: tuple(int(p) for p in h["ip"].split(".")))


def set_hidden(host_id: int, hidden: bool) -> bool:
    with connect() as con:
        return con.execute("UPDATE discovered SET hidden = ? WHERE id = ?", (hidden, host_id)).rowcount > 0
