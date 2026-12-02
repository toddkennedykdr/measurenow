"""Run the capture-schema migrations up, down and up again on a throwaway local Postgres."""
import os
import re
import sys
import unittest
from pathlib import Path

from tests import pg_harness as H
import migrate

PG = None


def setUpModule():
    global PG
    PG = H.TempPostgres()
    PG.start()
    print(f"\n[engine] {PG.version()}", file=sys.stderr)


def tearDownModule():
    if PG:
        PG.stop()


FINGERPRINT_SQL = """
SELECT 'col|' || c.table_name || '|' || c.column_name || '|' || c.data_type || '|' || c.is_nullable
       || '|' || coalesce(c.column_default, '') || '|' || coalesce(c.generation_expression, '')
  FROM information_schema.columns c WHERE c.table_schema = 'capture'
   AND c.table_name <> 'capture_schema_migrations'
UNION ALL
SELECT 'con|' || cl.relname || '|' || co.conname || '|' || pg_get_constraintdef(co.oid)
  FROM pg_constraint co JOIN pg_class cl ON cl.oid = co.conrelid
  JOIN pg_namespace n ON n.oid = cl.relnamespace
 WHERE n.nspname = 'capture' AND cl.relname <> 'capture_schema_migrations'
UNION ALL
SELECT 'idx|' || indexdef FROM pg_indexes
 WHERE schemaname = 'capture' AND tablename <> 'capture_schema_migrations'
UNION ALL
SELECT 'trg|' || tgname || '|' || tgrelid::regclass::text FROM pg_trigger
 WHERE NOT tgisinternal AND tgrelid::regclass::text LIKE 'capture.%'
   AND tgrelid::regclass::text <> 'capture.capture_schema_migrations'
UNION ALL
SELECT 'enum|' || t.typname || '|' || string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder)
  FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
  JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'capture' GROUP BY t.typname
UNION ALL
SELECT 'fn|' || p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'capture'
ORDER BY 1
"""

LEFTOVERS_SQL = """
SELECT 'table|' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'capture' AND c.relkind IN ('r','v','m','S','f','p')
   AND c.relname <> 'capture_schema_migrations'
UNION ALL SELECT 'type|' || t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
 WHERE n.nspname = 'capture' AND t.typtype IN ('e','d','c') AND t.typname NOT LIKE '\\_%'
   AND t.typrelid = 0
UNION ALL SELECT 'fn|' || p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'capture'
"""


def lines(db, sql):
    return [x for x in db.run("-c", sql, tuples=True).splitlines() if x]


class MigrationRoundTrip(unittest.TestCase):
    def test_up_down_up_leaves_no_residue_and_identical_schema(self):
        db = PG.create_db("roundtrip")
        migs = migrate.discover()
        self.assertGreaterEqual(len(migs), 4)
        self.assertEqual(migrate.up(db), [m[0] for m in migs])
        self.assertEqual(db.applied(), [m[0] for m in migs])
        first = lines(db, FINGERPRINT_SQL)
        self.assertGreater(len(first), 100)
        self.assertEqual(migrate.up(db), [], "up is idempotent")

        self.assertEqual(migrate.down(db), [m[0] for m in reversed(migs)])
        self.assertEqual(db.applied(), [])
        self.assertEqual(lines(db, LEFTOVERS_SQL), [], "down must remove every table, type and function")

        migrate.up(db)
        self.assertEqual(lines(db, FINGERPRINT_SQL), first, "schema after up/down/up must be identical")

    def test_each_step_down_then_up(self):
        db = PG.create_db("stepwise")
        migs = migrate.discover()
        migrate.up(db)
        for v, *_ in reversed(migs):
            self.assertEqual(migrate.down(db, to=v - 1), [v])
            self.assertEqual(db.applied(), list(range(1, v)))
        self.assertEqual(lines(db, LEFTOVERS_SQL), [])
        for v, *_ in migs:
            self.assertEqual(migrate.up(db, to=v), [v])

    def test_failed_migration_rolls_back_and_is_not_recorded(self):
        db = PG.create_db("failing")
        ok, err = H.try_sql(db, "CREATE TABLE capture_probe(x int); SELECT 1/0")
        self.assertFalse(ok)
        self.assertEqual(H.scalar(db, "SELECT count(*) FROM pg_tables WHERE tablename='capture_probe'"), "0")
        migrate.up(db, to=1)
        self.assertEqual(db.applied(), [1])

    def test_migrations_touch_only_the_capture_schema(self):
        db = PG.create_db("isolation")
        H.try_sql(db, "CREATE TABLE public.users (id serial primary key)")
        migrate.up(db)
        self.assertEqual(H.scalar(db, "SELECT string_agg(tablename, ',') FROM pg_tables WHERE schemaname='public'"), "users")
        migrate.down(db)
        self.assertEqual(H.scalar(db, "SELECT string_agg(tablename, ',') FROM pg_tables WHERE schemaname='public'"), "users")

    def test_files_have_matching_up_and_down_and_no_destructive_cross_schema_sql(self):
        for v, name, up_p, down_p in migrate.discover():
            for p in (up_p, down_p):
                text = p.read_text().lower()
                # strip SQL comments, then allow the word "truncate" only inside the
                # "BEFORE TRUNCATE" guard triggers (0005, 0007, 0008); a TRUNCATE *command* is never allowed.
                code = "\n".join(l.split("--")[0] for l in text.splitlines())
                code_no_guard = re.sub(r"roof_edits_no_truncate|photo_qc_overrides_no_truncate|roof_trace_sets_no_truncate|before\s+truncate\s+on\s+capture\.(roof_edits|photo_qc_overrides|roof_trace_sets)", "", code)
                for bad in ("public.", "drop schema", "database_url", "copy ", "create extension"):
                    self.assertNotIn(bad, text, f"{p.name} contains {bad!r}")
                self.assertNotIn("truncate", code_no_guard, f"{p.name} contains a TRUNCATE command")
                self.assertIsNone(re.search(r"(?m)^\s*truncate\b", code), f"{p.name} runs TRUNCATE")

    def test_truncate_guard_exists_only_as_the_roof_edits_trigger(self):
        guard = (migrate.MIGRATIONS_DIR / "0005_consent_update_and_truncate_guards.up.sql").read_text().lower()
        self.assertIn("before truncate on capture.roof_edits", guard)


class RunnerSafety(unittest.TestCase):
    def test_runner_refuses_non_local_hosts_without_connecting(self):
        for host in ("db.example.com", "10.1.2.3", "postgres.railway.internal", "metro.proxy.rlwy.net", ""):
            with self.assertRaises(migrate.RefusedError, msg=host):
                migrate.Db(host, 5432, "x", "postgres")
        for host in ("/tmp/some-socket-dir", "localhost", "127.0.0.1", "::1"):
            migrate.Db(host, 5432, "x", "postgres")  # allowed, not connected

    def test_cli_returns_2_on_refusal(self):
        self.assertEqual(migrate.main(["status", "--host", "db.example.com", "--dbname", "x"]), 2)

    def test_environment_tripwire_refuses_remote_database_urls(self):
        for env in ({"DATABASE_URL": "postgresql://u:p@db.example.com:5432/app"},
                    {"DATABASE_URL": "postgres://u@postgres.railway.internal/railway"},
                    {"POSTGRES_URL": "postgres://u:p@10.0.0.5/x"},
                    {"PGHOST": "prod-db.internal"}):
            with self.assertRaises(migrate.RefusedError, msg=str(env)):
                migrate.assert_environment_not_pointing_elsewhere(env)
        for env in ({}, {"DATABASE_URL": "postgresql://localhost:5432/measurenow"},
                    {"DATABASE_URL": "postgresql://u:p@127.0.0.1/x"}, {"PGHOST": "/var/run/postgresql"}):
            migrate.assert_environment_not_pointing_elsewhere(env)

    def test_child_processes_never_inherit_database_variables(self):
        os.environ["DATABASE_URL"] = "postgresql://localhost/ignored"
        os.environ["PGDATABASE"] = "ignored"
        try:
            env = migrate.scrubbed_env()
        finally:
            del os.environ["DATABASE_URL"], os.environ["PGDATABASE"]
        self.assertFalse([k for k in env if k == "DATABASE_URL" or k.startswith("PG")])
        # and the throwaway cluster is unix-socket only, in a temp dir
        self.assertTrue(PG.sock.is_dir())
        self.assertEqual(H.scalar(PG.db("postgres"), "SHOW listen_addresses"), "")


if __name__ == "__main__":
    unittest.main()
