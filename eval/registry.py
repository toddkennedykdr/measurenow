"""MN-07 dataset registry: CSV loader and validator. Standard library only.

Rules enforced (06 section 1 and the MN-07 order):
- every column present, no unknown columns, no empty cells;
- record_id unique, SYNTHETIC ids only (SYN-0001...), property_id SYN-P0001... ; `synthetic` must be "yes" because real
  data waits on the owner's OK;
- split is `train` or `heldout`, and ONE PROPERTY IS ON ONE SIDE ONLY (property-level split);
- roof_class comes from the config list; consent_flag / dates / counts have their documented shape;
- no address-, name-, email-, phone- or job-system-looking content in any cell.
"""
import csv
import re

COLUMNS = ("record_id", "property_id", "roof_class", "capture_device", "photo_count", "capture_conditions",
           "consent_flag", "ground_truth_method", "measurer", "date", "split", "stress_subset", "synthetic")
SPLITS = ("train", "heldout")
RECORD_RE = re.compile(r"^SYN-\d{4,}$")
PROPERTY_RE = re.compile(r"^SYN-P\d{4,}$")
SAFE_CELL = re.compile(r"^[A-Za-z0-9_.:\- ]+$")  # no @, slash, comma, parentheses, '#', digits-then-street words are caught below
FORBIDDEN_WORDS = re.compile(r"jobnimbus|\bjn\b|quickmeasure|eagleview|hover|@|\bhttps?\b|\b(street|st|avenue|ave|road|rd|lane|ln|drive|dr|court|ct|blvd)\b", re.I)
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class RegistryError(ValueError):
    pass


def load_registry(path):
    with open(path, newline="", encoding="utf-8") as fh:
        rd = csv.DictReader(fh)
        if rd.fieldnames is None:
            raise RegistryError("registry is empty")
        rows = list(rd)
        header = tuple(rd.fieldnames)
    return header, rows


def validate_rows(header, rows, roof_classes):
    """Returns a list of problem strings (empty = valid)."""
    bad = []
    if header != COLUMNS:
        bad.append(f"columns must be exactly {','.join(COLUMNS)} (got {','.join(header)})")
        return bad
    seen, prop_split = set(), {}
    for i, r in enumerate(rows, start=2):  # line 1 is the header
        where = f"line {i}"
        if None in r or any(v is None for v in r.values()):
            bad.append(f"{where}: wrong number of cells"); continue
        for c in COLUMNS:
            v = r[c]
            if v.strip() == "":
                bad.append(f"{where}: empty {c}")
            elif not SAFE_CELL.match(v):
                bad.append(f"{where}: {c} has characters outside letters, digits, space and _.:- (no addresses or free text)")
            elif FORBIDDEN_WORDS.search(v):
                bad.append(f"{where}: {c} looks like real-world data (address, e-mail, job system or vendor name)")
        rid, pid = r["record_id"], r["property_id"]
        if not RECORD_RE.match(rid):
            bad.append(f"{where}: record_id {rid!r} is not a synthetic id (SYN-0001 form)")
        if rid in seen:
            bad.append(f"{where}: duplicate record_id {rid}")
        seen.add(rid)
        if not PROPERTY_RE.match(pid):
            bad.append(f"{where}: property_id {pid!r} is not a synthetic id (SYN-P0001 form)")
        if r["synthetic"] != "yes":
            bad.append(f"{where}: synthetic must be 'yes' (real data needs the owner's approval first)")
        if r["roof_class"] not in roof_classes:
            bad.append(f"{where}: roof_class {r['roof_class']!r} not in {sorted(roof_classes)}")
        if r["split"] not in SPLITS:
            bad.append(f"{where}: split must be one of {SPLITS}")
        elif pid in prop_split and prop_split[pid][0] != r["split"]:
            bad.append(f"{where}: property {pid} is in both splits (first {prop_split[pid][0]} on {prop_split[pid][1]}, now {r['split']})")
        else:
            prop_split.setdefault(pid, (r["split"], where))
        if r["stress_subset"] not in ("yes", "no"):
            bad.append(f"{where}: stress_subset must be yes or no")
        if r["consent_flag"] != "not_applicable_synthetic":
            bad.append(f"{where}: consent_flag must be not_applicable_synthetic while the registry is synthetic-only")
        if not r["photo_count"].isdigit():
            bad.append(f"{where}: photo_count must be a whole number")
        if not DATE_RE.match(r["date"]):
            bad.append(f"{where}: date must be YYYY-MM-DD")
    return bad


def load_valid(path, roof_classes):
    header, rows = load_registry(path)
    problems = validate_rows(header, rows, roof_classes)
    if problems:
        raise RegistryError("registry invalid:\n  " + "\n  ".join(problems))
    return rows
