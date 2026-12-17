"""A jump must keep its real destination and its icon after localization."""
from pathlib import Path
import re
import unittest

DEMO = Path(__file__).resolve().parents[1] / "judge-demo"


class TestProofPaths(unittest.TestCase):
    def test_links_survive_text_replacement(self):
        html = (DEMO / "index.html").read_text()
        paths = {
            "native-proof-link": "#native-proof",
            "expiry-jump": "#expiry-compare",
            "prov-jump": "#details-disclosure",
            "native-proof-install": "https://github.com/rafaorlando3/rushproof-is50/releases/tag/v1.1.0",
        }
        for link, target in paths.items():
            with self.subTest(link=link):
                pattern = rf'<a id="{link}" href="{re.escape(target)}">[^<]+</a>\s*<svg [^>]*aria-hidden="true"'
                self.assertTrue(re.search(pattern, html), link)

    def test_keyboard_destination(self):
        html = (DEMO / "index.html").read_text()
        for target in ("native-proof", "expiry-compare"):
            self.assertTrue(re.search(rf'<section id="{target}"[^>]*tabindex="-1"', html), target)

    def test_pair_distinction_in_every_language(self):
        code = (DEMO / "review.js").read_text()
        rows = re.findall(r'promisesCompared: "([^"]+)"', code)
        self.assertEqual(len(rows), 4)
        for row in rows:
            self.assertEqual(re.findall(r'\{\w+\}', row), ["{original}", "{paired}"])
            self.assertIn("FEFO", row)
