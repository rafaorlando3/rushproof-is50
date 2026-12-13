"""Check the optional proof without requiring the internal development directory."""

from contextlib import redirect_stderr, redirect_stdout
import io
import json
import os
from pathlib import Path
import tempfile
import unittest

from scripts import verify_dock_example as cli


ROOT = Path(__file__).resolve().parents[1]
PAIRED = ROOT / "judge-demo/receipts/paired-promises.json"
EXAMPLE = ROOT / "operator/dock-example.json"


class DockExampleCLI(unittest.TestCase):
    def test_invalid_input_is_not_a_receipt(self):
        for value in (b'[]', b'{"k":1,"k":2}', b'{"k":NaN}', b'{"k":Infinity}', b'{"n":{"k":2,"k":3}}',
                      b'{"k":"too many bytes"}' + b' ' * 32, b'\xff'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                cli.read_json(io.BytesIO(value), 32)

    def test_rejection_has_no_partial_result_or_raw_input(self):
        with tempfile.TemporaryDirectory() as folder:
            bad = Path(folder, "receipt.json")
            bad.write_bytes(b'{"secret-data":1,"secret-data":2}')
            out, err = io.StringIO(), io.StringIO()
            with redirect_stderr(err), redirect_stdout(out), self.assertRaises(SystemExit) as stop:
                cli.main(["--paired", str(bad), "--json"])
            self.assertEqual(stop.exception.code, 1)
            self.assertEqual(out.getvalue(), "")
            self.assertIn("paired receipt", err.getvalue())
            self.assertNotIn("secret-data", err.getvalue())

    @unittest.skipUnless(os.environ.get("IS50_DOCK_SNAPSHOT") and os.environ.get("IS50_DOCK_DATASET"),
                         "Provide a local native export and the pinned CSV directory")
    def test_rebuild_from_standard_inputs_and_reject_edited_fixture(self):
        snapshot = Path(os.environ["IS50_DOCK_SNAPSHOT"])
        dataset = Path(os.environ["IS50_DOCK_DATASET"])
        stream = io.StringIO()
        with redirect_stdout(stream):
            cli.main(["--snapshot", str(snapshot), "--dataset", str(dataset), "--paired", str(PAIRED), "--json"])
        result = json.loads(stream.getvalue())
        self.assertIs(result["simulation_only"], True)
        self.assertIs(result["release_allowed"], False)
        self.assertEqual((result["initial_fefo_orders"], result["retained_by_paired"]), (126, 123))
        self.assertEqual(result["summary"], json.loads(EXAMPLE.read_bytes()))
        self.assertEqual(len(result["receipts"]), 6)
        with tempfile.TemporaryDirectory() as folder:
            changed = Path(folder, "dock-example.json")
            changed.write_bytes(EXAMPLE.read_bytes().replace(b'"after":2', b'"after":1'))
            self.assertNotEqual(changed.read_bytes(), EXAMPLE.read_bytes())
            with self.assertRaisesRegex(ValueError, "Installed example"):
                cli.verify(json.loads(snapshot.read_bytes()), dataset, json.loads(PAIRED.read_bytes()), changed)


if __name__ == "__main__":
    unittest.main()
