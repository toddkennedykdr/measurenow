"""Minimal up/down migration runner for the MN-03 capture schema (Postgres, via psql).

    python3 capture-schema/migrate.py status|up|down --host H [--port P] --dbname D [--user U] [--to N]

Safety design:
  * LOCAL ONLY. --host must be a unix-socket directory (starts with "/"), "localhost",
    127.0.0.1 or ::1, otherwise the run is refused before anything connects.
  * DATABASE_URL and every PG* variable in the environment are ignored (stripped from
    the child process). The connection comes only from the explicit flags. No password
    option exists: use a local trust/socket cluster.
  * Not imported or run by the Node app. Nothing here is wired to server startup.
  * Each migration runs in one transaction together with its bookkeeping row.
"""
from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import List, Optional, Tuple

MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
_NAME = re.compile(r"^(\d{4})_([a-z0-9_]+)\.(up|down)\.sql$")


class RefusedError(RuntimeError):
    """Raised when asked to touch anything that is not clearly local."""


def is_local_host(host: str) -> bool:
    return host.startswith("/") or host in LOCAL_HOSTS


def assert_local_host(host: str) -> None:
    if not host or not is_local_host(host):
        raise RefusedError(f"refusing non-local host {host!r}: capture-schema migrations run on a local throwaway DB only")


def scrubbed_env() -> dict:
    """Environment for psql with every database-pointing variable removed."""
    env = {k: v for k, v in os.environ.items()
           if k != "DATABASE_URL" and not k.startswith("PG") and k not in ("DATABASE_PRIVATE_URL", "POSTGRES_URL")}
    return env


def assert_environment_not_pointing_elsewhere(environ=None) -> None:
    """Tripwire: if the environment names a non-local database, refuse to run at all."""
    environ = os.environ if environ is None else environ
    for var in ("DATABASE_URL", "DATABASE_PRIVATE_URL", "POSTGRES_URL"):
        url = environ.get(var)
        if url:
            m = re.match(r"^[a-z0-9+]+://(?:[^@/]*@)?(\[[^\]]+\]|[^:/?#]*)", url, re.I)
            host = (m.group(1).strip("[]") if m else "") or "localhost"
            if not is_local_host(host):
                raise RefusedError(f"refusing to run: {var} points at a non-local host; unset it first")
    host = environ.get("PGHOST")
    if host and not is_local_host(host):
        raise RefusedError("refusing to run: PGHOST points at a non-local host; unset it first")


def discover() -> List[Tuple[int, str, Path, Path]]:
    found = {}
    for p in sorted(MIGRATIONS_DIR.iterdir()):
        m = _NAME.match(p.name)
        if not m:
            continue
        v, name, direction = int(m.group(1)), m.group(2), m.group(3)
        found.setdefault(v, {"name": name})[direction] = p
        if found[v]["name"] != name:
            raise RuntimeError(f"migration {v}: up/down names differ")
    out = []
    for v in sorted(found):
        d = found[v]
        if "up" not in d or "down" not in d:
            raise RuntimeError(f"migration {v} needs both .up.sql and .down.sql")
        out.append((v, d["name"], d["up"], d["down"]))
    if [m[0] for m in out] != list(range(1, len(out) + 1)):
        raise RuntimeError("migration versions must be contiguous from 0001")
    return out


class Db:
    def __init__(self, host: str, port: Optional[int], dbname: str, user: str, psql: Optional[str] = None):
        assert_local_host(host)
        self.host, self.port, self.dbname, self.user = host, port, dbname, user
        self.psql = psql or shutil.which("psql") or "psql"

    def _base(self) -> List[str]:
        cmd = [self.psql, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", self.host, "-U", self.user,
               "-d", self.dbname, "--no-password"]
        if self.port:
            cmd += ["-p", str(self.port)]
        return cmd

    def run(self, *args: str, single_tx: bool = False, tuples: bool = False,
            stdin: Optional[str] = None) -> str:
        cmd = self._base() + (["-1"] if single_tx else []) + (["-At"] if tuples else []) + list(args)
        r = subprocess.run(cmd, env=scrubbed_env(), capture_output=True, text=True, input=stdin)
        if r.returncode != 0:
            raise RuntimeError(r.stderr.strip() or f"psql exited {r.returncode}")
        return r.stdout

    def bootstrap(self) -> None:
        self.run("-c", "CREATE SCHEMA IF NOT EXISTS capture;"
                       "CREATE TABLE IF NOT EXISTS capture.capture_schema_migrations ("
                       "version integer PRIMARY KEY, name text NOT NULL,"
                       "applied_at timestamptz NOT NULL DEFAULT now());")

    def applied(self) -> List[int]:
        self.bootstrap()
        out = self.run("-c", "SELECT version FROM capture.capture_schema_migrations ORDER BY version", tuples=True)
        return [int(x) for x in out.split()]


def up(db: Db, to: Optional[int] = None) -> List[int]:
    done = set(db.applied())
    ran = []
    for v, name, up_path, _ in discover():
        if v in done or (to is not None and v > to):
            continue
        db.run("-f", str(up_path),
               "-c", f"INSERT INTO capture.capture_schema_migrations (version, name) VALUES ({v}, '{name}')",
               single_tx=True)
        ran.append(v)
    return ran


def down(db: Db, to: int = 0) -> List[int]:
    """Roll back every applied migration with version > `to` (default: all), newest first."""
    done = set(db.applied())
    ran = []
    for v, name, _, down_path in reversed(discover()):
        if v not in done or v <= to:
            continue
        db.run("-f", str(down_path),
               "-c", f"DELETE FROM capture.capture_schema_migrations WHERE version = {v}",
               single_tx=True)
        ran.append(v)
    return ran


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=["status", "up", "down"])
    ap.add_argument("--host", required=True, help="unix socket dir, localhost, 127.0.0.1 or ::1 only")
    ap.add_argument("--port", type=int)
    ap.add_argument("--dbname", required=True)
    ap.add_argument("--user", default="postgres")
    ap.add_argument("--to", type=int, help="up: stop after this version; down: roll back to this version (default 0 = all)")
    ap.add_argument("--psql", help="path to psql")
    a = ap.parse_args(argv)
    try:
        assert_environment_not_pointing_elsewhere()
        db = Db(a.host, a.port, a.dbname, a.user, a.psql)
        if a.command == "status":
            applied = db.applied()
            for v, name, _, _ in discover():
                print(f"{v:04d} {name}: {'applied' if v in applied else 'pending'}")
        elif a.command == "up":
            print("applied:", up(db, a.to) or "nothing to do")
        else:
            print("rolled back:", down(db, a.to or 0) or "nothing to do")
    except RefusedError as e:
        print(f"REFUSED: {e}", file=sys.stderr)
        return 2
    except RuntimeError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
