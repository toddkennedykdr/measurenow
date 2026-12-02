"""Dependencies are pinned and permissively licensed (doc 02: no AGPL, GPL or non-commercial)."""
import re
import unittest
from importlib import metadata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ALLOWED_EXPR_TOKENS = {"BSD-3-Clause", "BSD-2-Clause", "MIT", "MIT-CMU", "HPND", "0BSD", "Zlib", "CC0-1.0",
                       "Apache-2.0", "AND", "OR", "(", ")"}
ALLOWED_CLASSIFIERS = {"License :: OSI Approved :: BSD License", "License :: OSI Approved :: MIT License",
                       "License :: OSI Approved :: Apache Software License", "License :: OSI Approved :: Historical Permission Notice and Disclaimer (HPND)"}


def pins():
    out = {}
    for line in (ROOT / "requirements.txt").read_text().splitlines():
        line = line.split("#")[0].strip()
        if line:
            m = re.fullmatch(r"([A-Za-z0-9_.-]+)==([A-Za-z0-9_.+-]+)", line)
            assert m, f"requirements line is not an exact pin: {line!r}"
            out[m.group(1).lower().replace("_", "-")] = m.group(2)
    return out


class Requirements(unittest.TestCase):
    def test_every_requirement_is_an_exact_pin(self):
        self.assertGreaterEqual(len(pins()), 8)

    def test_installed_versions_match_the_pins(self):
        for name, ver in pins().items():
            self.assertEqual(metadata.version(name), ver, f"{name} installed != pinned")

    def test_licenses_are_permissive(self):
        for name in pins():
            m = metadata.metadata(name)
            expr = m.get("License-Expression")
            if not expr and re.fullmatch(r"[A-Za-z0-9.\- ()]+", m.get("License") or "") and len(m.get("License")) < 40:
                expr = m.get("License")
            classifiers = set(m.get_all("Classifier") or [])
            if expr:
                tokens = set(re.findall(r"[A-Za-z0-9.\-]+|[()]", expr))
                self.assertLessEqual(tokens, ALLOWED_EXPR_TOKENS, f"{name}: {expr}")
            else:
                self.assertTrue(classifiers & ALLOWED_CLASSIFIERS, f"{name}: no permissive license classifier ({sorted(c for c in classifiers if c.startswith('License'))})")
            self.assertFalse([c for c in classifiers if re.search(r"GPL|Affero|Non-Commercial|Proprietary", c)], name)

    def test_every_pinned_dependency_is_listed_in_licenses_md_with_its_version(self):
        text = (ROOT / "LICENSES.md").read_text()
        for name, ver in pins().items():
            row = [l for l in text.splitlines() if l.startswith(f"| {name} ")]
            self.assertEqual(len(row), 1, f"{name} missing from LICENSES.md")
            self.assertIn(ver, row[0])

    def test_opencv_and_flagged_packages_are_not_dependencies(self):
        req = (ROOT / "requirements.txt").read_text().lower()
        for banned in ("opencv", "ultralytics", "pillow-heif", "pyexiv2", "exiftool", "torch"):
            self.assertNotRegex(req, rf"^\s*{banned}", banned)
        for p in (ROOT / "photoqc").glob("*.py"):
            self.assertNotRegex(p.read_text(), r"^\s*(import|from)\s+cv2", p.name)


if __name__ == "__main__":
    unittest.main()
