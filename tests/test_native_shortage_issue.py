"""Sam's short-stock decision as a native SCO issue (scripts.native_shortage_issue).

Pure checks always run. Checks on real inputs run when IS50_DOCK_SNAPSHOT (native SCO snapshot) and
IS50_DOCK_DATASET (official CSV directory) are set, as in tests/test_verify_paired_units.py. The native SCO
round trip (open, analysis, decide) runs inside the container: IS50_SHORTAGE_NATIVE=1.
"""
import copy
import json
import os
from pathlib import Path
import unittest
from unittest import mock

from scripts import native_shortage_issue as nsi

ROOT = Path(__file__).resolve().parents[1]
SNAPSHOT = os.environ.get("IS50_DOCK_SNAPSHOT")
DATASET = os.environ.get("IS50_DOCK_DATASET")


def sample_facts(store="Evergreen Grocers"):
    waiting = [{"order_id": f"o{i}", "store": store, "ship_by": f"2026-12-1{7 + i}", "baskets": 3} for i in range(3)]
    plan = {"name": "Pack 131 orders (RushProof)", "orders": 131, "baskets": 261, "revenue": 12972.39,
            "added": 8, "removed": 0, "days": 0,
            "description": f"+5 orders by Jan 25. Due by Dec 20: 71 vs 72. Waiting: {store} Dec 17, "
                           f"{store} Dec 18, {store} Dec 19. Check PART001 label (Jan 13)."}
    fefo = {"name": "Keep FEFO: 126 orders", "orders": 126, "baskets": 251, "revenue": 12487.49, "added": 0,
            "removed": 3, "days": 0, "description": "Every earlier promise holds. 5 fewer orders by Jan 25. Due by Dec 20: 72 vs 71."}
    return {"format": nsi.FORMAT, "as_of": "2026-12-11", "open_orders": 389, "cause": "c", "recommendation": "r",
            "plan": plan, "fefo": fefo, "waiting": waiting, "sources": {},
            "week": {"start": "2026-12-14", "end": "2026-12-20", "orders": 77, "plan": 71, "fefo": 72},
            "horizon": {"start": "2026-12-11", "end": "2027-01-25"}}


class PureTests(unittest.TestCase):
    def test_issue_fits_sco_fields(self):
        body = nsi.issue_body(sample_facts())
        self.assertLessEqual(len(body["issueData"]), 512)
        self.assertLessEqual(len(body["description"]), 128)
        self.assertEqual(body["processName"], "RushProof.BP.ShortageAnalysis")
        self.assertTrue(body["uid"].startswith("IS50-SHORTAGE-"))
        data = json.loads(body["issueData"])
        self.assertEqual((data["plan"]["orders"] - data["fefo"]["orders"]),
                         data["plan"]["added"] - data["fefo"]["removed"])

    def test_too_long_issue_data_is_refused_not_truncated(self):
        with self.assertRaisesRegex(nsi.ShortageRefused, "SCO keeps 512"):
            nsi.issue_body(sample_facts(store="X" * 120))

    def test_uid_changes_with_any_fact(self):
        facts = sample_facts()
        other = copy.deepcopy(facts)
        other["plan"]["revenue"] += 0.01
        self.assertNotEqual(nsi.facts_uid(facts), nsi.facts_uid(other))
        self.assertEqual(nsi.facts_uid(facts), nsi.facts_uid(copy.deepcopy(facts)))

    def test_saved_scenarios_must_match_facts(self):
        facts = sample_facts()
        good = [["1", "Pack 131 orders (RushProof)", 1, 12972.39], ["2", "Keep FEFO: 126 orders", 0, 12487.49]]
        nsi.check_scenarios(facts, good)
        for bad in ([good[0]],                                                  # one scenario missing
                    [[*good[0][:2], 0, good[0][3]], [*good[1][:2], 1, good[1][3]]],  # recommendation swapped
                    [[*good[0][:3], 12000.0], good[1]],                          # revenue changed
                    [["1", "Keep FEFO: 126 orders", 1, 12972.39], good[1]]):     # names swapped
            with self.subTest(bad=bad), self.assertRaises(nsi.ShortageRefused):
                nsi.check_scenarios(facts, bad)

    def test_decide_refuses_unknown_option_before_touching_sco(self):
        with mock.patch.object(nsi, "load_inputs", side_effect=AssertionError("must not read")):
            with self.assertRaisesRegex(nsi.ShortageRefused, "option must be 1"):
                nsi.decide(3)

    def test_iris_errors_are_reported_with_reason(self):
        with mock.patch.object(nsi, "_run", return_value="SC>\nERROR #892: Resource X does not exist\n"):
            with self.assertRaisesRegex(nsi.ShortageRefused, "#892"):
                nsi.iris("write 1", "IS50_OK")
        with mock.patch.object(nsi, "_run", return_value="SC>\n"):
            with self.assertRaisesRegex(nsi.ShortageRefused, "did not confirm IS50_OK"):
                nsi.iris("write 1", "IS50_OK")

    def test_http_body_is_kept_when_sco_refuses(self):
        answer = '{"Status":"Error","Message":"Failed to import json"}\n400'
        with mock.patch.object(nsi, "_run", return_value=answer):
            status, body = nsi.post(("u", "p"), "/scdata/v1/issues", {"a": 1})
        self.assertEqual(status, 400)
        self.assertEqual(body["Message"], "Failed to import json")

    def test_objectscript_classes_are_shipped(self):
        for name in nsi.CLASSES:
            text = (ROOT / "sco" / "iris" / name).read_text(encoding="utf-8")
            self.assertIn("RushProof", text)
        bpl = (ROOT / "sco" / "iris" / "RushProof.BP.ShortageAnalysis.cls").read_text(encoding="utf-8")
        self.assertIn("SC.Core.BP.IssueContext", bpl)
        self.assertIn("RushProof.ShortageDecision).Fill(context, request)", bpl)

    @unittest.skipUnless((ROOT / "judge-demo").is_dir(), "the image ships only the pinned copy")
    def test_pinned_receipt_copy_is_identical(self):
        self.assertEqual((ROOT / "sco" / "receipts" / "paired-promises.json").read_bytes(),
                         (ROOT / "judge-demo" / "receipts" / "paired-promises.json").read_bytes())

    def test_api_decide_validates_before_sco(self):
        with mock.patch.object(nsi, "decide", side_effect=AssertionError("must not decide")):
            for raw in (b"{}", b'{"option": 3}', b'{"option": 1, "x": 2}', b"not json", b'[1]'):
                with self.subTest(raw=raw):
                    code, body = nsi.api_decide(raw)
                    self.assertEqual((code, body["status"]), (400, "invalid_decision"))

    def test_api_decide_refuses_values_that_only_look_like_1_or_2(self):
        """Sol 17/12 15h24: true, 1.0 and 2.0 reached the decision. Only the JSON integers 1 and 2 may."""
        decided = []
        with mock.patch.object(nsi, "decide", side_effect=lambda o: decided.append(o) or {"facts": sample_facts()}):
            for raw in (b'{"option": true}', b'{"option": 1.0}', b'{"option": 2.0}', b'{"option": "1"}',
                        b'{"option": null}', b'{"option": 7}', b'{"option": false}'):
                with self.subTest(raw=raw):
                    self.assertEqual(nsi.api_decide(raw)[0], 400)
            self.assertEqual(decided, [])
            self.assertEqual([nsi.api_decide(b'{"option": 1}')[0], nsi.api_decide(b'{"option": 2}')[0]], [200, 200])
        self.assertEqual(decided, [1, 2])
        for bad in (True, 1.0, 2.0, "1"):
            with self.subTest(bad=bad), self.assertRaisesRegex(nsi.ShortageRefused, "option must be"):
                nsi.decide(bad)

    def test_transient_user_never_touches_an_existing_account(self):
        """Sol 17/12 15h24: the old code deleted an existing Sam or RushProofPlanner before creating its own."""
        for name in ("Sam", "RushProofPlanner"):
            scripts = []
            with mock.patch.object(nsi, "iris", side_effect=lambda src, *a, **k: scripts.append(src)):
                with nsi.sco_user(name, "test") as (login, secret):
                    self.assertRegex(login, "^" + name + "[0-9a-f]{8}$")
                    self.assertNotEqual(login, name)
            create, cleanup = scripts
            self.assertNotIn(f'"{name}"', create + cleanup, "the plain account name is never addressed")
            self.assertLess(create.index(f'Exists("{login}")'), create.index("halt"))
            self.assertNotIn("Delete", create, "creation never deletes")
            self.assertIn(f'u.FullName="RushProof transient: test"', cleanup, "cleanup removes only its own account")

    def test_two_concurrent_users_get_different_logins_and_cleanup_runs_on_failure(self):
        scripts = []
        with mock.patch.object(nsi, "iris", side_effect=lambda src, *a, **k: scripts.append(src)):
            with nsi.sco_user("Sam", "a") as (one, _), nsi.sco_user("Sam", "b") as (two, _):
                self.assertNotEqual(one, two)
            with self.assertRaises(RuntimeError):
                with nsi.sco_user("Sam", "c"):
                    raise RuntimeError("step failed")
        self.assertEqual(sum("IS50_SHORTAGE_USER_REMOVED" in x for x in scripts), 3)

    def test_repeated_open_on_a_decided_issue_keeps_the_opened_receipt(self):
        facts = sample_facts()
        closed = {k: None for k in nsi.ISSUE_KEYS} | {"uid": "u", "status": "closed", "resolutionUser": "Sam"}
        scen = [["1", facts["plan"]["name"], 1, facts["plan"]["revenue"]], ["2", facts["fefo"]["name"], 0, facts["fefo"]["revenue"]]]
        steps = []
        with mock.patch.object(nsi, "shortage_facts", return_value=facts), mock.patch.object(nsi, "load_inputs", return_value=(1, 2, 3)), \
                mock.patch.object(nsi, "install"), mock.patch.object(nsi, "read_issue", return_value=closed), \
                mock.patch.object(nsi, "read_analysis", return_value=((None, "completed", "", "r"), scen)), \
                mock.patch.object(nsi, "sco_user", side_effect=AssertionError("no account for a decided issue")), \
                mock.patch.object(nsi, "_receipt", side_effect=lambda step, *a, **k: steps.append(step) or {}):
            nsi.open_issue()
        self.assertEqual(steps, ["status"])

    def test_api_decide_reports_sco_refusal(self):
        with mock.patch.object(nsi, "decide", side_effect=nsi.ShortageRefused("SCO did not close the issue (HTTP 500)")):
            code, body = nsi.api_decide(b'{"option": 1}')
        self.assertEqual((code, body["status"]), (409, "decision_not_recorded"))
        self.assertIn("HTTP 500", body["reason"])

    def test_api_status_shows_opening_then_the_open_error(self):
        import tempfile
        pending = {"issue": None, "scenarios": [], "facts": {"x": 1}}
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(nsi, "status", return_value=pending), \
                mock.patch.object(nsi, "OPEN_ERROR", Path(tmp) / "err.txt"):
            self.assertEqual(nsi.api_status()[0], 202)
            (Path(tmp) / "err.txt").write_text("SCO analysis failed: boom")
            code, body = nsi.api_status()
        self.assertEqual((code, body["status"]), (503, "shortage_open_failed"))
        self.assertIn("boom", body["reason"])

    def test_status_waits_for_a_completed_analysis_before_offering_the_decision(self):
        facts = sample_facts()
        issue = {k: None for k in nsi.ISSUE_KEYS} | {"uid": "u", "status": "open"}
        scen = [{"option": "1"}, {"option": "2"}]
        for state, code in (("running custom bp", 202), ("completed", 200)):
            receipt = {"issue": issue, "scenarios": scen, "facts": facts, "analysis": {"status": state}}
            with self.subTest(state=state), mock.patch.object(nsi, "status", return_value=receipt):
                self.assertEqual(nsi.api_status()[0], code)

    def test_decide_refuses_while_sco_runs_the_analysis(self):
        facts = sample_facts()
        issue = {k: None for k in nsi.ISSUE_KEYS} | {"uid": "u", "status": "open"}
        scen = [["1", facts["plan"]["name"], 1, facts["plan"]["revenue"]], ["2", facts["fefo"]["name"], 0, facts["fefo"]["revenue"]]]
        with mock.patch.object(nsi, "shortage_facts", return_value=facts), mock.patch.object(nsi, "load_inputs", return_value=(1, 2, 3)), \
                mock.patch.object(nsi, "read_issue", return_value=issue), \
                mock.patch.object(nsi, "read_analysis", return_value=((None, "running custom bp", "", "r"), scen)), \
                mock.patch.object(nsi, "sco_user", side_effect=AssertionError("no account while running")):
            with self.assertRaisesRegex(nsi.ShortageRefused, "still running the analysis"):
                nsi.decide(1)

    def _run_decide(self, reads, answers, option=1):
        """decide() against an in-memory SCO. reads: issues returned in order; answers: closeissue HTTP codes."""
        facts = sample_facts()
        scen = [["1", facts["plan"]["name"], 1, facts["plan"]["revenue"]], ["2", facts["fefo"]["name"], 0, facts["fefo"]["revenue"]]]
        reads, answers, calls, slept = iter(reads), iter(answers), [], []
        from contextlib import nullcontext

        def fake_post(cred, path, body, method="POST"):
            calls.append((method, path))
            return (next(answers) if "closeissue" in path else 200), {}
        with mock.patch.object(nsi, "shortage_facts", return_value=facts), mock.patch.object(nsi, "load_inputs", return_value=(1, 2, 3)), \
                mock.patch.object(nsi, "read_issue", side_effect=lambda uid: next(reads)), \
                mock.patch.object(nsi, "read_analysis", return_value=((None, "completed", "", "r"), scen)), \
                mock.patch.object(nsi, "sco_user", return_value=nullcontext(("Sam1234abcd", "x"))), \
                mock.patch.object(nsi, "post", side_effect=fake_post), mock.patch.object(nsi, "_receipt", side_effect=lambda *a, **k: k):
            return nsi.decide(option, sleep=slept.append), calls, slept

    def _issue(self, **change):
        facts = sample_facts()
        return {k: None for k in nsi.ISSUE_KEYS} | {"uid": nsi.facts_uid(facts), "status": "open", "resolutionUser": "",
                                                     "resolutionNote": ""} | change

    def _note(self, option):
        f = sample_facts()["plan" if option == 1 else "fefo"]
        return f"Option {option}: {f['name']}. {f['description']}"

    def test_sco_500_on_an_open_issue_is_retried_then_closes(self):
        """Clean install 17/12 19h27: deciding right after opening got 500 with the issue left open; 20 s later it worked."""
        closed = self._issue(status="closed", resolutionNote=self._note(1))
        receipt, calls, slept = self._run_decide(
            [self._issue(), self._issue(), closed, closed | {"resolutionUser": "Sam"}], [500, 200])
        self.assertEqual(slept, [nsi.CLOSE_RETRY_SECONDS])
        self.assertIn("attempt 1", receipt["warnings"][0])
        self.assertEqual([c[0] for c in calls], ["POST", "POST", "PATCH"])

    def test_sco_500_after_closing_is_accepted_and_reported(self):
        closed = self._issue(status="closed", resolutionNote=self._note(1))
        receipt, calls, _ = self._run_decide([self._issue(), closed, closed | {"resolutionUser": "Sam"}], [500])
        self.assertIn("HTTP 500", receipt["warnings"][0])
        self.assertEqual([c[0] for c in calls], ["POST", "PATCH"])

    def test_sco_500_without_closing_stops(self):
        with self.assertRaisesRegex(nsi.ShortageRefused, "did not close the issue .HTTP 500, attempt 8"):
            self._run_decide([self._issue()] * 10, [500] * 8)

    def test_concurrent_close_with_the_same_note_preserves_the_author(self):
        closed = self._issue(status="closed", resolutionNote=self._note(1), resolutionUser="Other")
        for status in (200, 500):
            with self.subTest(status=status), self.assertRaisesRegex(nsi.ShortageRefused, "another author"):
                self._run_decide([self._issue(), closed, closed | {"resolutionUser": "Sam"}], [status])
        sam = closed | {"resolutionUser": "Sam"}
        _, calls, _ = self._run_decide([self._issue(), sam, sam], [200])
        self.assertEqual([c[0] for c in calls], ["POST"])

    def test_closing_with_another_note_never_records_sam(self):
        """Sol 17/12 20h17 (closed.py): a note with the same prefix but other text was accepted."""
        wrong = self._issue(status="closed", resolutionNote="Option 1: unrelated")
        with self.assertRaisesRegex(nsi.ShortageRefused, "another note"):
            _, calls, _ = self._run_decide([self._issue(), wrong], [200])

    def test_a_decided_issue_is_reported_and_never_written(self):
        """Sol 17/12 20h17: an issue already closed (other note, no author, other author) got a PATCH before 409."""
        cases = {"same prefix, other text": self._issue(status="closed", resolutionNote="Option 1: unrelated", resolutionUser="Sam"),
                 "opposite option, no author": self._issue(status="closed", resolutionNote=self._note(2)),
                 "this option, no author": self._issue(status="closed", resolutionNote=self._note(1)),
                 "this option, other author": self._issue(status="closed", resolutionNote=self._note(1), resolutionUser="Other")}
        for name, issue in cases.items():
            with self.subTest(name), self.assertRaises(nsi.ShortageRefused):
                with mock.patch.object(nsi, "post", side_effect=AssertionError("no write on a decided issue")):
                    self._run_decide([issue], [])
        receipt, calls, _ = self._run_decide([self._issue(status="closed", resolutionNote=self._note(1), resolutionUser="Sam")], [])
        self.assertEqual(calls, [], "the same decision by Sam is reported without writing")

    def test_another_issue_from_sco_is_refused(self):
        with self.assertRaisesRegex(nsi.ShortageRefused, "answered issue"):
            self._run_decide([self._issue(uid="IS50-SHORTAGE-" + "0" * 22)], [])

    def test_api_bodies_carry_the_expected_uid(self):
        facts = sample_facts()
        receipt = {"issue": self._issue(status="closed"), "scenarios": [{}, {}], "facts": facts, "analysis": {"status": "completed"}}
        with mock.patch.object(nsi, "status", return_value=receipt):
            self.assertEqual(nsi.api_status()[1]["expected_uid"], nsi.facts_uid(facts))



@unittest.skipUnless(SNAPSHOT and DATASET, "set IS50_DOCK_SNAPSHOT and IS50_DOCK_DATASET")
class RealInputTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.inputs = nsi.load_inputs(SNAPSHOT, Path(DATASET), nsi.PAIRED)
        cls.facts = nsi.shortage_facts(*copy.deepcopy(cls.inputs))

    def test_verified_counts(self):
        f = self.facts
        self.assertEqual((f["open_orders"], f["plan"]["orders"], f["fefo"]["orders"]), (389, 131, 126))
        self.assertEqual((f["plan"]["added"], f["fefo"]["removed"], len(f["waiting"])), (8, 3, 3))
        self.assertEqual((f["plan"]["baskets"], f["fefo"]["baskets"]), (261, 251))
        self.assertEqual([w["ship_by"] for w in f["waiting"]], ["2026-12-17", "2026-12-18", "2026-12-19"])
        self.assertTrue(all(w["store"] for w in f["waiting"]))
        nsi.issue_body(f)

    def test_periods_follow_committed_ship_dates(self):
        """Sol 17/12 16h23: +5 holds by Jan 25, not in Monday's week, where the plan completes 71 of 77 and FEFO 72."""
        f = self.facts
        self.assertEqual(f["horizon"], {"start": "2026-12-11", "end": "2027-01-25"})
        self.assertEqual(f["week"], {"start": "2026-12-14", "end": "2026-12-20", "orders": 77, "plan": 71, "fefo": 72})
        for text in (f["plan"]["description"], f["fefo"]["description"], f["cause"], f["recommendation"],
                     nsi.issue_body(f)["description"]):
            with self.subTest(text=text):
                self.assertNotIn("this week", text.lower())
        self.assertIn("+5 orders by Jan 25. Due by Dec 20: 71 vs 72.", f["plan"]["description"])
        self.assertIn("5 fewer orders by Jan 25. Due by Dec 20: 72 vs 71.", f["fefo"]["description"])
        for option in (1, 2):
            chosen = f["plan"] if option == 1 else f["fefo"]
            note = f"Option {option}: {chosen['name']}. {chosen['description']}"
            self.assertLessEqual(len(note), 512)

    def test_a_changed_receipt_is_refused(self):
        snapshot, dataset, paired = copy.deepcopy(self.inputs)
        paired["fefo_orders"] = 127
        with self.assertRaisesRegex(nsi.ShortageRefused, "paired plan not verified"):
            nsi.shortage_facts(snapshot, dataset, paired)

    def test_same_inputs_same_issue(self):
        self.assertEqual(nsi.facts_uid(self.facts), nsi.facts_uid(nsi.shortage_facts(*copy.deepcopy(self.inputs))))


@unittest.skipUnless(os.environ.get("IS50_SHORTAGE_NATIVE") == "1", "set IS50_SHORTAGE_NATIVE=1 inside the container")
class NativeRoundTrip(unittest.TestCase):
    def test_open_analyse_decide_in_sco(self):
        opened = nsi.open_issue()
        self.assertEqual([s["recommended"] for s in opened["scenarios"]], [1, 0])
        decided = nsi.decide(1)
        self.assertEqual(decided["issue"]["status"], "closed")
        self.assertEqual(decided["issue"]["resolutionUser"], "Sam")
        self.assertTrue(decided["issue"]["resolutionNote"].startswith("Option 1: Pack 131 orders"))
        again = nsi.decide(1)  # idempotent: nothing changes the second time
        self.assertEqual(again["issue"], decided["issue"])


if __name__ == "__main__":
    unittest.main()
