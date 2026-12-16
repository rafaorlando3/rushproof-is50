import json
from unittest import TestCase
from unittest.mock import patch
from sco.verify_christmas_eve import verify, session


class TestProof(TestCase):
    def setUp(self):
        self.plan = dict(oracle=dict(candidate_matches=True, complete_orders=2),
                         candidate=dict(complete_orders=2), baseline=dict(complete_orders=2),
                         comparison=dict(additional_complete_orders=0))
        self.checks = [dict(cases=10,passed=10,failed=[])] + [
            dict(as_of="2026-12-11",ship_by=d,pairs=16,mismatches=[]) for d in ("","2026-12-22")]
        self.rows = ["COUNT=0"] + ["INSERT=0"] * 6 + ["COUNT=6","COUNT=0"]
        self.decisions = []
        for day,uid,expiry in (("23","star-plus-22","14"),("24","star-long","20")):
            row = dict(sku="star",warehouse="WH-XMAS",as_of="2026-12-20",ship_by="2026-12-"+day,
                       lot_id=uid,status="eligible",expires_on="2027-01-"+expiry)
            embedded = dict(row,evidence=dict(boundary_excluded=["star-plus-22"] if day=="24" else []))
            self.decisions.append(dict(match=True,differences=[],native=row,embedded=embedded))

    def check(self):
        verify(self.plan,"\n".join(map(json.dumps,self.checks)),
               "\n".join(self.rows + list(map(json.dumps,self.decisions))))

    def test_rollback_inserts_and_preexisting_stock(self):
        self.check()
        for index,value in ((0,"COUNT=1"),(2,"INSERT=-1"),(-1,"COUNT=6"),(-2,"COUNT=0")):
            previous = self.rows[index]
            self.rows[index] = value
            with self.assertRaises(ValueError):
                self.check()
            self.rows[index] = previous

    def test_reject_stale_oracle_or_partial_inventory(self):
        for item,key,value in [(self.plan["oracle"], "candidate_matches",False),
                               (self.checks[1],"pairs",0), (self.checks[2],"mismatches",["star"]),
                               (self.decisions[0],"match",False), (self.decisions[1]["native"],"lot_id","star-plus-22")]:
            old = item[key]
            item[key] = value
            with self.assertRaises(ValueError):
                self.check()
            item[key] = old

    @patch("sco.verify_christmas_eve.subprocess.run")
    def test_terminal_may_exit_zero_on_error(self, run):
        run.return_value.stderr = ""
        for marker in ("FIXTURE_BUSY","LOAD_FAILED","<UNDEFINED>","ERROR #5001"):
            run.return_value.stdout = marker
            with self.assertRaises(ValueError):
                session("halt")
