"""Print the ten synthetic MN-06 acceptance gables as JSON (used by scripts/gable-manual.test.mjs)."""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.join(HERE, ".."), os.path.join(HERE, "..", "..", "geometry")]
from gablemanual.cases import all_cases  # noqa: E402

json.dump(all_cases(), sys.stdout)
