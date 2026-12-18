"""Keep the reviewer's Docker tasks and decision example in the source they opened."""
import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
README = (ROOT / "README.md").read_text(encoding="utf-8")
GUIDE = (ROOT / "docs/judge-online.md").read_text(encoding="utf-8")
DEMO = ROOT / "judge-demo"
LOCAL = "http://127.0.0.1:8762"
TASKS = {
    "Supplier KPI": ("review-inbound-supplier-evidence", "/suppliers.html?order_id=50e1fd5c-cc22-4c90-be89-cb95d2ae6820"),
    "Next lot API": ("reviewer-demo-with-native-lot-lookup", "/docs"),
    "High outdoor humidity": ("warehouse-humidity", "/humidity.html"),
    "Warehouse dashboard": ("dashboard-receipt", "/api/warehouse-dashboard-proof"),
}


def task_section(markdown, label, anchor):
    intro = markdown.split("## Verify the result", 1)[0]
    hrefs = re.findall(r"\[" + re.escape(label) + r"\]\(([^)]+)\)", intro)
    if hrefs != ["#" + anchor]:
        raise ValueError(f"{label} must lead to #{anchor} in this checkout")
    sections = re.split(r"(?m)^#{2,4} ", markdown)[1:]
    matches = [part for part in sections if part.splitlines()[0].lower().replace(" ", "-") == anchor]
    if len(matches) != 1:
        raise ValueError(f"Missing or duplicate #{anchor}")
    return matches[0]


class ReviewerTaskRoutes(unittest.TestCase):
    def test_paired_plan_links_land_on_the_requested_evidence(self):
        gallery = (ROOT / "docs/project-gallery.md").read_text(encoding="utf-8")
        sections = re.split(r"(?m)^#{2,4} ", GUIDE)[1:]
        comparison = ("fc94b526", "c0e8da11", "Earlier-promise alternative")
        routes = (
            (README, "Recount orders in Docker", "docs/judge-online.md",
             ("scripts.verify_paired_units --paired - < judge-demo/receipts/paired-promises.json",)),
            (README, "Two earlier promises return", "docs/judge-online.md", comparison),
            (gallery, "paired plan", "judge-online.md", comparison),
        )
        for page, label, target, markers in routes:
            with self.subTest(link=label):
                hrefs = re.findall(r"\[" + re.escape(label) + r"\]\(([^)]+)\)", page)
                self.assertEqual(len(hrefs), 1)
                path, _, anchor = hrefs[0].partition("#")
                self.assertEqual(path, target)
                matches = []
                for part in sections:
                    title = part.splitlines()[0].lower()
                    if re.sub(r"[()]", "", title).replace(" ", "-") == anchor:
                        matches.append(part)
                self.assertEqual(len(matches), 1, hrefs[0])
                for marker in markers:
                    self.assertIn(marker, matches[0])

    def test_four_tasks_stay_in_the_open_version(self):
        for label, (anchor, endpoint) in TASKS.items():
            with self.subTest(task=label):
                section = task_section(README, label, anchor)
                self.assertIn(f"]({LOCAL}{endpoint})", section)
        self.assertIn("[Install with Docker](#start-rushproof)", README)
        self.assertIn("## Start RushProof", README)

    def test_moving_default_branch_and_wrong_local_section_are_rejected(self):
        for label, (anchor, _) in TASKS.items():
            for href in ["https://github.com/rafaorlando3/rushproof-is50#" + anchor, "#start-rushproof"]:
                changed = README.replace(f"[{label}](#{anchor})", f"[{label}]({href})")
                self.assertNotEqual(changed, README)
                with self.assertRaises(ValueError):
                    task_section(changed, label, anchor)

    def test_dispatch_decision_uses_the_recorded_scenarios(self):
        self.assertIn("](docs/judge-online.md#replay-five-shipment-scenarios)", README)
        decision = GUIDE.split("### Replay five shipment scenarios", 1)[1].split("## Compare", 1)[0]
        rows = json.loads((DEMO / "stress.json").read_text(encoding="utf-8"))["cases"]
        by_quantity = {row["quantity"]: row for row in rows if row["expiry"] == "2027-01-13"}
        for quantity in (75, 74):
            row = by_quantity[quantity]
            self.assertTrue(row["target"])
            self.assertEqual(row["kept"], row["conditional"])
            self.assertEqual(len(row["missedDates"]), 3)
            self.assertIn(f"{row['fefoKept']} of {row['fefo']} FEFO promises", decision)
        self.assertEqual(len(rows), 5)
        observed = [line for line in decision.splitlines() if line.startswith("| ") and line[2].isdigit()]
        expected = []
        for row in rows:
            self.assertTrue(row["expiry"].startswith("2027-01-"))
            day = int(row["expiry"][-2:])
            margin = row["kept"] - row["fefo"]
            signed = f"{margin:+d}".replace("-", "−") if margin else "0"
            # The two +5 scenarios in the guide explicitly name the cost in FEFO promises.
            if margin == 5:
                lost = row["fefo"] - row["fefoKept"]
                self.assertEqual(lost, 3)
                signed += f" ({lost} FEFO promises drop out)"
            expected.append(f"| {row['quantity']} | Jan {day} | {row['kept']} | "
                            f"{row['conditional']} | {row['fefo']} | {signed} |")
        self.assertEqual(observed, expected)
        self.assertNotIn("Held", decision)
        self.assertIn("Covered", decision)
        # Equal totals are not equal promises. fefoKept counts the conditional plan.
        stress = json.loads((DEMO / "stress.json").read_text(encoding="utf-8"))
        pairs = [(row, ids) for row, ids in zip(rows, stress["identities"], strict=True)
                 if row["kept"] == row["fefo"]]
        self.assertEqual(len(pairs), 1)
        tie, ids = pairs[0]
        self.assertEqual((tie["quantity"], tie["expiry"]), (117, "2027-01-12"))
        self.assertEqual((ids["quantity"], ids["expiry"]), (tie["quantity"], tie["expiry"]))
        self.assertEqual([d for d, _ in ids["before"]], ["2026-12-17", "2026-12-18", "2026-12-19"])
        shared = tie["fefo"] - len(ids["before"])
        self.assertEqual(shared, 122)
        self.assertNotEqual(shared, tie["fefoKept"])
        self.assertIn(f"{shared} of the {tie['fefo']} orders are the same", decision)
        self.assertEqual(by_quantity[75]["removed"], [])
        self.assertEqual(by_quantity[74]["removed"], ["cf31c678"])
        receipt = json.loads((DEMO / "receipts/paired-promises.json").read_text(encoding="utf-8"))
        self.assertFalse(receipt["physical_expiry_confirmed"])
        used = [a for a in receipt["alternative"]["allocations"] if a["lot_id"] == receipt["receipt"]["id"]]
        self.assertEqual(sum(a["quantity"] for a in used), 75)
        self.assertEqual([a["quantity"] for a in used if a["order_id"].startswith("cf31c678")], [1])
        for token in ("cf31c678", "50e1fd5c", "unconfirmed", "Dec 17", "Dec 18", "Dec 19"):
            self.assertIn(token, decision)
