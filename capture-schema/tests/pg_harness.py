"""Throwaway local Postgres for the capture-schema tests.

* Starts a brand-new cluster in a temp dir, unix-socket only (listen_addresses='').
* Never reads DATABASE_URL / PG*: they are stripped from every child process, and the
  harness refuses to start if the environment points at a non-local database.
* Needs Postgres server binaries (initdb, pg_ctl, postgres) and psql. Found via, in order:
  $CAPTURE_SCHEMA_PG_BIN, PATH, /usr/lib/postgresql/*/bin.  Fails loudly if absent
  (no silent skip, so a green run always means the migrations really ran).
"""
from __future__ import annotations

import glob
import os
import random
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Optional, Tuple

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import migrate  # noqa: E402


def find_bin_dir() -> Path:
    cands = []
    if os.environ.get("CAPTURE_SCHEMA_PG_BIN"):
        cands.append(Path(os.environ["CAPTURE_SCHEMA_PG_BIN"]))
    which = shutil.which("initdb")
    if which:
        cands.append(Path(which).parent)
    cands += [Path(p) for p in sorted(glob.glob("/usr/lib/postgresql/*/bin"), reverse=True)]
    for c in cands:
        if (c / "initdb").exists() and (c / "pg_ctl").exists() and (c / "postgres").exists():
            return c
    raise RuntimeError(
        "No Postgres server binaries found. Install postgresql (or set CAPTURE_SCHEMA_PG_BIN to a "
        "directory holding initdb, pg_ctl, postgres) and rerun. Tests do not fall back silently.")


class TempPostgres:
    def __init__(self) -> None:
        migrate.assert_environment_not_pointing_elsewhere()
        self.bin = find_bin_dir()
        self.root = Path(tempfile.mkdtemp(prefix="capture-schema-pg-"))
        self.data = self.root / "data"
        self.sock = self.root / "sock"
        self.sock.mkdir()
        self.port = random.randint(55000, 59999)
        if self.port == 55529:
            self.port = 55530
        self.psql = shutil.which("psql") or str(self.bin / "psql")
        self._env = migrate.scrubbed_env()
        self._started = False

    def _run(self, *cmd: str) -> subprocess.CompletedProcess:
        return subprocess.run(cmd, env=self._env, capture_output=True, text=True)

    def start(self) -> None:
        r = self._run(str(self.bin / "initdb"), "-D", str(self.data), "-U", "postgres",
                      "--auth=trust", "-E", "UTF8", "--no-sync")
        if r.returncode:
            raise RuntimeError("initdb failed: " + r.stderr[-500:])
        opts = (f"-p {self.port} -k {self.sock} -c listen_addresses= -c fsync=off "
                f"-c synchronous_commit=off -c full_page_writes=off")
        r = self._run(str(self.bin / "pg_ctl"), "-D", str(self.data), "-o", opts,
                      "-l", str(self.root / "pg.log"), "-w", "-t", "60", "start")
        if r.returncode:
            raise RuntimeError("pg_ctl start failed: " + r.stderr[-500:])
        self._started = True

    def stop(self) -> None:
        if self._started:
            self._run(str(self.bin / "pg_ctl"), "-D", str(self.data), "-m", "immediate", "-w", "stop")
            self._started = False
        shutil.rmtree(self.root, ignore_errors=True)

    def version(self) -> str:
        return self.db("postgres").run("-c", "SELECT version()", tuples=True).strip()

    def db(self, name: str) -> migrate.Db:
        return migrate.Db(str(self.sock), self.port, name, "postgres", self.psql)

    def create_db(self, name: str) -> migrate.Db:
        self.db("postgres").run("-c", f'CREATE DATABASE "{name}"')
        return self.db(name)


def try_sql(db: migrate.Db, sql: str) -> Tuple[bool, str]:
    """Run SQL in one transaction; return (ok, stderr)."""
    try:
        db.run("-f", "-", single_tx=True, stdin=sql)  # via stdin: large payloads exceed argv limits
        return True, ""
    except RuntimeError as e:
        return False, str(e)


def scalar(db: migrate.Db, sql: str) -> str:
    return db.run("-c", sql, tuples=True).strip()
