"""MN-07 dataset registry: CSV loader and validator. Standard library only.

What the validator does, exactly (06 section 1 and the MN-07 order). It is an ALLOWLIST, not a blocklist:
- the header is exactly COLUMNS; no cell is empty; a cell is at most 40 characters;
- every column is checked against a fixed allowlist, so free text, names, addresses and phone numbers cannot pass:
    record_id        SYN-0001 form (SYN- and 4 to 6 digits)
    property_id      SYN-P0001 form (SYN-P and 4 to 6 digits)
    roof_class       one of the config's roof_classes
    capture_device, capture_conditions, ground_truth_method, measurer, consent_flag, synthetic
                     a fixed enum each (ENUMS below); a new value is a code change, reviewed, never a free cell
    photo_count      1 to 3 digits
    date             a real calendar date, YYYY-MM-DD
    split            train or heldout; stress_subset yes or no
- ONE PROPERTY IS ON ONE SIDE ONLY (property-level split), and record_id is unique;
- every non-date cell is also screened first, so the error says why: a run of 7 or more digits (digits separated by
  spaces, dots, dashes, underscores, slashes or brackets still count), an e-mail or URL, a job-system or measurement
  vendor name (spelled with spaces, underscores or any case), or a street / PO-box pattern, is reported as real-world
  data. These screens are defence in depth; the allowlist is what blocks everything else, including person names.
  The date column is exempt from the digit-run screen only (a valid date is 8 digits) and is checked as a real date.
Real data waits on the owner's approval, so `synthetic` must be "yes" and every id must be a synthetic one.
"""
import csv
import datetime
import re

COLUMNS = ("record_id", "property_id", "roof_class", "capture_device", "photo_count", "capture_conditions",
           "consent_flag", "ground_truth_method", "measurer", "date", "split", "stress_subset", "synthetic")
SPLITS = ("train", "heldout")
RECORD_RE = re.compile(r"^SYN-[0-9]{4,6}$")
PROPERTY_RE = re.compile(r"^SYN-P[0-9]{4,6}$")
PHOTO_COUNT_RE = re.compile(r"^[0-9]{1,3}$")
MAX_CELL = 40
# Fixed enums. Today every row is synthetic, so each of these columns has a fixed set of values; the stress values
# are the 06 section 1 stress-subset list written as synthetic conditions.
ENUMS = {
    "capture_device": ("none_synthetic",),
    "capture_conditions": ("synthetic", "synthetic_trees", "synthetic_shade", "synthetic_low_sun", "synthetic_dark_shingles",
                           "synthetic_two_story", "synthetic_addition"),
    "consent_flag": ("not_applicable_synthetic",),
    "ground_truth_method": ("analytic",),
    "measurer": ("analytic_generator",),
    "split": SPLITS,
    "stress_subset": ("yes", "no"),
    "synthetic": ("yes",),
}
# --- screens (defence in depth, for a precise error message) ---
DIGIT_SEPARATORS = re.compile(r"[\s.\-_()/+]")
DIGIT_RUN = re.compile(r"[0-9]{7,}")
VENDOR_SUBSTRINGS = ("jobnimbus", "quickmeasure", "eagleview", "hover", "companycam", "xactimate", "nearmap", "pictometry", "roofr")
VENDOR_TOKENS = {"jn", "gaf"}
STREET_TOKENS = {"street", "st", "avenue", "ave", "road", "rd", "lane", "ln", "drive", "dr", "court", "ct", "circle", "cir", "way",
                 "place", "pl", "terrace", "ter", "parkway", "pkwy", "boulevard", "blvd", "highway", "hwy", "route", "rte",
                 "trail", "trl", "loop", "alley", "plaza", "square", "sq", "box", "po", "pob", "apt", "suite", "unit"}
EMAIL_OR_URL = re.compile(r"@|https?|www\.|\.(com|net|org|io)\b", re.I)
HOUSE_NUMBER = re.compile(r"(^|\s)[0-9]+\s+[A-Za-z]")


def real_world_reason(v):
    """Why a cell looks like real-world data, or None. Separator- and case-insensitive."""
    if DIGIT_RUN.search(DIGIT_SEPARATORS.sub("", v)):
        return "a run of 7 or more digits (phone number or similar)"
    if EMAIL_OR_URL.search(v):
        return "an e-mail address or web address"
    low = v.lower()
    squashed = re.sub(r"[^a-z0-9]", "", low)
    if any(w in squashed for w in VENDOR_SUBSTRINGS):
        return "a job-system or measurement-vendor name"
    tokens = set(re.split(r"[^a-z0-9]+", low))
    if tokens & VENDOR_TOKENS:
        return "a job-system or measurement-vendor name"
    if tokens & STREET_TOKENS or HOUSE_NUMBER.search(v):
        return "a street address or PO box"
    return None


DATE_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")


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
    if not rows:
        return ["registry has a header but no rows"]
    seen, prop_split = set(), {}
    for i, r in enumerate(rows, start=2):  # line 1 is the header
        where = f"line {i}"
        if None in r or any(v is None for v in r.values()):
            bad.append(f"{where}: wrong number of cells"); continue
        for c in COLUMNS:
            v = r[c]
            if v.strip() == "":
                bad.append(f"{where}: empty {c}"); continue
            if len(v) > MAX_CELL:
                bad.append(f"{where}: {c} is longer than {MAX_CELL} characters"); continue
            why = None if c == "date" else real_world_reason(v)
            if why:
                bad.append(f"{where}: {c} looks like real-world data ({why}); only synthetic values are allowed")
        rid, pid = r["record_id"], r["property_id"]
        if not RECORD_RE.match(rid):
            bad.append(f"{where}: record_id {rid!r} is not a synthetic id (SYN-0001 form)")
        if rid in seen:
            bad.append(f"{where}: duplicate record_id {rid}")
        seen.add(rid)
        if not PROPERTY_RE.match(pid):
            bad.append(f"{where}: property_id {pid!r} is not a synthetic id (SYN-P0001 form)")
        for col, allowed in ENUMS.items():
            if r[col] not in allowed:
                bad.append(f"{where}: {col} {r[col]!r} is not in the allowlist {list(allowed)}")
        if r["roof_class"] not in roof_classes:
            bad.append(f"{where}: roof_class {r['roof_class']!r} not in {sorted(roof_classes)}")
        if r["split"] in SPLITS:
            if pid in prop_split and prop_split[pid][0] != r["split"]:
                bad.append(f"{where}: property {pid} is in both splits (first {prop_split[pid][0]} on {prop_split[pid][1]}, now {r['split']})")
            else:
                prop_split.setdefault(pid, (r["split"], where))
        if not PHOTO_COUNT_RE.match(r["photo_count"]):
            bad.append(f"{where}: photo_count must be a whole number of 1 to 3 digits")
        try:
            if not DATE_RE.match(r["date"]):
                raise ValueError
            datetime.date.fromisoformat(r["date"])
        except ValueError:
            bad.append(f"{where}: date must be a real calendar date, YYYY-MM-DD")
    return bad


def load_valid(path, roof_classes):
    header, rows = load_registry(path)
    problems = validate_rows(header, rows, roof_classes)
    if problems:
        raise RegistryError("registry invalid:\n  " + "\n  ".join(problems))
    return rows
