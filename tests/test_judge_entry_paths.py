"""Check the three English README steps against the controls in the demo."""

import json
from pathlib import Path
import re
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
README_PATH = REPO_ROOT / "README.md"
REVIEW_JS_PATH = REPO_ROOT / "judge-demo" / "review.js"
INDEX_HTML_PATH = REPO_ROOT / "judge-demo" / "index.html"
PAIRED_RECEIPT_PATH = REPO_ROOT / "judge-demo" / "receipts" / "paired-promises.json"

STALE_PAIRED_LABEL = "Keep 131 baskets and restore two earlier promises"


def extract_three_steps_section(readme_text: str) -> list[str]:
    match = re.search(
        r"^##\s+Verify the result in three steps\s*$(.*?)(?=^##\s+|\Z)",
        readme_text,
        flags=re.MULTILINE | re.DOTALL,
    )
    if not match:
        raise AssertionError("README.md is missing the '## Verify the result in three steps' section.")
    section = match.group(1)
    steps = []
    for num in (1, 2, 3):
        sm = re.search(rf"^{num}\.\s+(.+)$", section, flags=re.MULTILINE)
        if not sm:
            raise AssertionError(f"Step {num} not found in README.md three-step verification section.")
        steps.append(sm.group(1))
    return steps


def extract_review_en_string(review_js_text: str, key: str) -> str:
    en_block = re.search(r"\ben\s*:\s*Object\.freeze\(\{(.*?)\n\s*\}\)", review_js_text, flags=re.DOTALL)
    if not en_block:
        raise AssertionError("Could not locate English COPY block in judge-demo/review.js.")
    km = re.search(rf"\b{re.escape(key)}\s*:\s*\"([^\"]+)\"", en_block.group(1))
    if not km:
        raise AssertionError(f"Could not locate English label key '{key}' in judge-demo/review.js.")
    return km.group(1)


def extract_verify_button_label(index_html_text: str) -> str:
    bm = re.search(
        r"<button\b[^>]*\bid=\"verify-evidence-btn\"[^>]*>(.*?)</button>",
        index_html_text,
        flags=re.DOTALL,
    )
    if not bm:
        raise AssertionError("Could not locate #verify-evidence-btn in judge-demo/index.html.")
    return " ".join(bm.group(1).split())


def assert_readme_controls_match_ui(
    readme_text: str,
    review_js_text: str,
    index_html_text: str,
    paired_orders: int,
) -> None:
    step1, step2, step3 = extract_three_steps_section(readme_text)

    heading_tpl = extract_review_en_string(review_js_text, "pairedHeading")
    rendered_heading = heading_tpl.replace("{orders}", str(paired_orders))
    common_prefix = f"Compare paired plan · {paired_orders}"

    if not re.match(re.escape(common_prefix) + r"\b", rendered_heading):
        raise AssertionError(
            f"review.js pairedHeading ({rendered_heading!r}) does not start with common prefix {common_prefix!r}."
        )
    if not re.search(re.escape(common_prefix) + r"\b", step1):
        raise AssertionError(
            f"README step 1 ({step1!r}) does not match common prefix {common_prefix!r} from review.js."
        )

    script = (INDEX_HTML_PATH.parent / "verify-evidence.js").read_text(encoding="utf-8")
    if extract_review_en_string(script, "pairedCheckExceptions") not in step2:
        raise AssertionError("Step 2 must lead to the missing promises.")
    if extract_review_en_string(script, "gapSummary") not in step3:
        raise AssertionError("Step 3 must lead to the component shortage.")
    if re.search("download|json", step1 + step2 + step3, re.I):
        raise AssertionError("The operational decision must not require a download.")
    _, marker, audit = readme_text.partition("**Optional audit**")
    if not marker:
        raise AssertionError("Keep the technical receipt path available.")
    audit = audit.split("\n\n", 1)[0]
    download_label = extract_review_en_string(review_js_text, "pairedDownload")
    if download_label not in audit:
        raise AssertionError(
            f"Optional audit does not contain download label {download_label!r} from review.js."
        )

    verify_label = extract_verify_button_label(index_html_text)
    if verify_label not in audit:
        raise AssertionError(
            f"Optional audit does not contain button label {verify_label!r} from index.html."
        )


class JudgeEntryPathsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.readme_text = README_PATH.read_text(encoding="utf-8")
        cls.review_js_text = REVIEW_JS_PATH.read_text(encoding="utf-8")
        cls.index_html_text = INDEX_HTML_PATH.read_text(encoding="utf-8")
        paired = json.loads(PAIRED_RECEIPT_PATH.read_text(encoding="utf-8"))
        cls.paired_orders = int(paired["alternative"]["orders"])

    def test_opening_counts_the_protected_orders_inside_the_shared_total(self):
        paired = json.loads(PAIRED_RECEIPT_PATH.read_bytes())
        kept = paired["alternative"]["kept_fefo"]
        protected = paired["protected_count"]
        opening = self.readme_text.split("## Verify the result in three steps")[0]
        self.assertIn(f"The {kept} include all {protected} orders protected in this simulation.", opening)

    def test_readme_three_steps_match_judge_demo_controls(self):
        assert_readme_controls_match_ui(
            self.readme_text,
            self.review_js_text,
            self.index_html_text,
            self.paired_orders,
        )

    def test_verify_label_after_javascript_loads(self):
        script = (INDEX_HTML_PATH.parent / "verify-evidence.js").read_text(encoding="utf-8")
        self.assertEqual(
            extract_review_en_string(script, "btnIdle"),
            extract_verify_button_label(self.index_html_text),
        )

    def test_stale_paired_plan_label_in_readme_fails(self):
        broken_readme = self.readme_text.replace(
            f"Compare paired plan · {self.paired_orders}",
            STALE_PAIRED_LABEL,
            1,
        )
        self.assertNotEqual(broken_readme, self.readme_text)
        with self.assertRaises(AssertionError):
            assert_readme_controls_match_ui(
                broken_readme,
                self.review_js_text,
                self.index_html_text,
                self.paired_orders,
            )

    def test_order_total_must_match_the_whole_number(self):
        label = f"Compare paired plan · {self.paired_orders}"
        for readme, script in (
            (self.readme_text.replace(label, label + "0", 1), self.review_js_text),
            (self.readme_text, self.review_js_text.replace(
                "Compare paired plan · {orders}", label + "0", 1)),
        ):
            with self.subTest(), self.assertRaises(AssertionError):
                assert_readme_controls_match_ui(readme, script, self.index_html_text, self.paired_orders)

    def test_drifted_download_label_in_review_js_fails(self):
        drifted_js = self.review_js_text.replace(
            'pairedDownload: "Download the paired-plan receipt (JSON)"',
            'pairedDownload: "Export paired JSON"',
            1,
        )
        self.assertNotEqual(drifted_js, self.review_js_text)
        with self.assertRaises(AssertionError):
            assert_readme_controls_match_ui(
                self.readme_text,
                drifted_js,
                self.index_html_text,
                self.paired_orders,
            )

    def test_drifted_verify_button_label_in_index_html_fails(self):
        drifted_html = self.index_html_text.replace(
            ">Verify published evidence</button>",
            ">Run hash check</button>",
            1,
        )
        self.assertNotEqual(drifted_html, self.index_html_text)
        with self.assertRaises(AssertionError):
            assert_readme_controls_match_ui(
                self.readme_text,
                self.review_js_text,
                drifted_html,
                self.paired_orders,
            )


if __name__ == "__main__":
    unittest.main()
