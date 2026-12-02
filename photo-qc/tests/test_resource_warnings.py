"""The fast test modules must not leak open files (Tester INFO-4).

Python reports a leaked file only when the object is garbage collected, and then only prints
"Exception ignored" without failing the test. So run those modules in a child interpreter in
development mode with ResourceWarning promoted to an error, and fail if it says anything.
The slow acceptance and requirements modules are left out to keep this quick.
"""
import os
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODULES = ["tests.test_config", "tests.test_checks_and_io", "tests.test_pipeline"]


class NoResourceWarnings(unittest.TestCase):
    def test_fast_modules_leak_no_open_files(self):
        if os.environ.get("PHOTOQC_RW_CHILD") == "1":
            self.skipTest("running inside the child interpreter")
        env = dict(os.environ, PHOTOQC_RW_CHILD="1", PYTHONWARNINGS="error::ResourceWarning")
        r = subprocess.run([sys.executable, "-X", "dev", "-W", "error::ResourceWarning", "-m", "unittest", *MODULES],
                           cwd=ROOT, env=env, capture_output=True, text=True, timeout=300)
        self.assertEqual(r.returncode, 0, r.stderr[-2000:])
        self.assertNotIn("ResourceWarning", r.stderr)


if __name__ == "__main__":
    unittest.main()
