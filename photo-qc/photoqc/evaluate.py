"""Score the checks against the SYNTHETIC labeled set: confusion matrices, precision/recall, timing."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence

from .pipeline import PhotoQC, Prepared, QCResult
from .synthetic import CHECKS, LabeledImage


@dataclass
class Confusion:
    tp: int = 0   # problem expected, flagged
    fp: int = 0   # no problem expected, flagged
    fn: int = 0   # problem expected, not flagged
    tn: int = 0   # no problem expected, not flagged
    skipped_ok: int = 0   # expected not scored (None) and the check really was skipped
    skipped_bad: int = 0  # expected None because it must be skipped, but the check was evaluated

    @property
    def n(self) -> int:
        return self.tp + self.fp + self.fn + self.tn

    @property
    def precision(self) -> Optional[float]:
        return self.tp / (self.tp + self.fp) if (self.tp + self.fp) else None

    @property
    def recall(self) -> Optional[float]:
        return self.tp / (self.tp + self.fn) if (self.tp + self.fn) else None

    @property
    def accuracy(self) -> Optional[float]:
        return (self.tp + self.tn) / self.n if self.n else None


@dataclass
class Evaluation:
    results: Dict[str, QCResult]
    confusion: Dict[str, Confusion]
    overall_correct: int
    overall_total: int
    mismatches: List[str]
    per_photo_ms: List[float]

    @property
    def overall_accuracy(self) -> float:
        return self.overall_correct / self.overall_total


def expected_overall(exp: Dict[str, Optional[bool]], severities: Dict[str, str]) -> str:
    bad = [c for c, v in exp.items() if v is False]
    if any(severities[c] == "fail" for c in bad):
        return "fail"
    return "warn" if bad else "pass"


def run_set(qc: PhotoQC, items: Sequence[LabeledImage]) -> Dict[str, QCResult]:
    """Evaluate every image; overlap pairs use their `prev_id` photo as the previous shot."""
    prepared: Dict[str, Prepared] = {}
    results: Dict[str, QCResult] = {}
    for it in items:
        cur = qc.prepare(it.data)
        prepared[it.id] = cur
        results[it.id] = qc.evaluate(cur, prepared[it.prev_id] if it.prev_id else None)
    return results


SKIP_EXPECTED = ("lens", "overlap")   # for these, a None label means "the check must be skipped"


def evaluate(qc: PhotoQC, items: Sequence[LabeledImage]) -> Evaluation:
    results = run_set(qc, items)
    sev = {c: qc.config[c]["severity"] for c in CHECKS}
    conf = {c: Confusion() for c in CHECKS}
    mismatches: List[str] = []
    ok_overall = 0
    for it in items:
        r = results[it.id]
        for c in CHECKS:
            exp, got, cm = it.expected[c], r.passed(c), conf[c]
            if exp is None:
                if c in SKIP_EXPECTED:
                    if got is None:
                        cm.skipped_ok += 1
                    else:
                        cm.skipped_bad += 1
                        mismatches.append(f"{it.id}: {c} was evaluated but should have been skipped")
                continue                      # other checks: label not scored for this image
            if got is None:
                mismatches.append(f"{it.id}: {c} was skipped but expected {'pass' if exp else 'flag'}")
                if exp is False:
                    cm.fn += 1
                continue
            flagged = not got
            if exp is False and flagged:
                cm.tp += 1
            elif exp is True and flagged:
                cm.fp += 1
                mismatches.append(f"{it.id}: {c} flagged a good image ({r.checks[c].metrics})")
            elif exp is False:
                cm.fn += 1
                mismatches.append(f"{it.id}: {c} missed a bad image ({r.checks[c].metrics})")
            else:
                cm.tn += 1
        exp_overall = expected_overall({c: v for c, v in it.expected.items() if v is not None}, sev)
        if r.overall_status == exp_overall:
            ok_overall += 1
        else:
            mismatches.append(f"{it.id}: overall {r.overall_status}, expected {exp_overall} ({r.fail_reasons})")
    return Evaluation(results, conf, ok_overall, len(items), mismatches, [r.processing_ms for r in results.values()])
