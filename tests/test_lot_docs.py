import unittest
from pathlib import Path
from rushproof.lot_docs import from_dispatch, generate, resolve, validate_reply

SOURCE = Path(__file__).resolve().parents[1] / "sco/iris/RushProof.LotREST.cls"
QUERY = dict(sku="PART004", warehouse="LOC-WARE-001", as_of="2026-12-11", ship_by="2026-12-13")


class LotDocsTests(unittest.TestCase):
    def test_generated_and_restricted(self):
        spec = from_dispatch(SOURCE.read_text())
        self.assertEqual(list(spec["paths"]), ["/docs/lot"])
        for day in ("13", "14"):
            q = dict(QUERY, ship_by="2026-12-"+day)
            self.assertEqual(resolve(spec, {k:[v] for k,v in q.items()}), q)
        for update in ({"ship_by":["2026-12-15"]}, {"sku":["PART002"]}, {"sku":["PART004"]*2},
                       {"sql":["anything"]}, {"warehouse":[]}, {"ship_by":[""]}):
            with self.assertRaises(ValueError):
                resolve(spec, {**{k:[v] for k,v in QUERY.items()}, **update})

    def test_annotation_drives_spec_without_widening_access(self):
        text = SOURCE.read_text()
        self.assertIn("New title",str(from_dispatch(text.replace("Choose a lot", "New title"))))
        for changed in (text.replace('Method="GET"', 'Method="POST"'),
                        text.replace('Call="GetLot"', 'Call="Other"'),
                        text.replace('Url="/lot"', 'Url="/other"'),text.replace("PART004","PART009"),
                        text.replace("%CSP.REST", "%RegisteredObject")):
            with self.assertRaises(ValueError):
                from_dispatch(changed)

    def test_absence_does_not_invent_lot(self):
        response = dict(**QUERY, status="no_eligible_lot", cutoff_exclusive="2027-01-03",
                        quantity=None, lot_id=None, expires_on=None)
        validate_reply(QUERY, response)
        for patch in ({"quantity":0},{"extra":False},{"lot_id":"stale"}):
            with self.assertRaises(ValueError):
                validate_reply(QUERY, {**response, **patch})

    def test_second_dispatch_is_discovered_but_cannot_run_in_lot_proxy(self):
        text = SOURCE.read_text().replace("RushProof.LotREST", "Example.Items")
        text = text.replace("GetLot", "GetItem").replace('Url="/lot"', 'Url="/item"')
        self.assertEqual(generate(text)["paths"]["/docs/item"]["get"]["operationId"], "GetItem")
        with self.assertRaises(ValueError):
            from_dispatch(text)


class DiscoveryTests(unittest.TestCase):
    def test_new_rest_class_with_crlf_gets_an_interactive_preview_only(self):
        from tempfile import TemporaryDirectory
        from rushproof.lot_docs import catalog, preview
        with TemporaryDirectory() as d:
            folder = Path(d)
            src = SOURCE.read_text().replace("RushProof.LotREST","Example.Other").replace("/lot","/box")
            src = src.replace("Choose a lot","<Test>").replace("GetLot","GetBox")
            (folder/"Other.cls").write_bytes(src.replace("\n","\r\n").encode())
            (folder/"NotREST.cls").write_text("Class Other Extends %RegisteredObject {}")
            docs = catalog(folder)
            self.assertEqual(list(docs), ["Example.Other"])
            result = preview(docs["Example.Other"], "")
            self.assertIn("&lt;Test&gt;", result)
            self.assertIn('<select name="ship_by"',result)
            self.assertNotIn("<Test>", result)
            self.assertIn("2026-12-14",preview(docs["Example.Other"],"ship_by=2026-12-14"))
            with self.assertRaises(ValueError):
                preview(docs["Example.Other"], "sku=ARBITRARY")

    def test_review_checks_the_link_instead_of_any_text_match(self):
        from scripts.check_judge_demo import supplier_entry
        real = (SOURCE.parents[2] / "operator/suppliers.html").read_text()
        self.assertTrue(supplier_entry(real))
        self.assertFalse(supplier_entry(real.replace("supplier-recovery-link","broken")))
        self.assertFalse(supplier_entry(real.replace("Simulate this shipment","") + "Simulate this shipment"))

    def test_invalid_neighbor_never_disables_live_lot_examples(self):
        from tempfile import TemporaryDirectory
        import json
        from threading import Thread
        from urllib.request import urlopen
        from urllib.parse import urlencode
        from unittest.mock import patch
        from http.server import ThreadingHTTPServer
        from rushproof import lot_docs
        from scripts import serve_triage
        with TemporaryDirectory() as d:
            folder = Path(d)
            text = SOURCE.read_text()
            (folder / "RushProof.LotREST.cls").write_text(text)
            bad = text.replace("RushProof.LotREST", "Other.Dispatch")
            (folder / "Post.cls").write_text(bad.replace('Method="GET"', 'Method="POST"'))
            (folder / "Broken.cls").write_text(bad.replace('/// {', '/// !!!'))
            reply = dict(QUERY, status="eligible", expires_on="2027-01-04", quantity=3,
                         lot_id="example", cutoff_exclusive="2027-01-03")
            original = lot_docs.catalog
            with patch.object(lot_docs, "catalog", lambda:original(folder)), self.assertLogs(level="WARNING") as logs:
                handler = serve_triage.handler_for({"scenarios":[]}, folder, lot_command=["unused"], compose_docs=True)
            self.assertTrue(any("Post.cls" in line for line in logs.output))
            self.assertTrue(any("Broken.cls" in line for line in logs.output))
            with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
                thread = Thread(target=server.serve_forever, args=(0.02,), daemon=True)
                thread.start()
                try:
                    with patch.object(serve_triage,"lot_lookup",return_value=reply) as lookup:
                        url = f"http://127.0.0.1:{server.server_port}/docs/lot?" + urlencode(QUERY)
                        with urlopen(url,timeout=3) as response:
                            self.assertEqual(json.load(response),reply)
                        lookup.assert_called_once_with(QUERY, ["unused"])
                finally:
                    server.shutdown()
                    thread.join(1)
