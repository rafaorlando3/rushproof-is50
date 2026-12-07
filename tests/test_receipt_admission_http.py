"""Verify that a few concurrent valid requests wait without expanding the solver pool."""

from concurrent.futures import ThreadPoolExecutor
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from threading import BoundedSemaphore, Event, Lock, Thread
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from scripts.serve_triage import handler_for


class ReceiptAdmissionTests(unittest.TestCase):
    def test_waiting_rehearsals_are_bounded_and_slots_are_reusable(self):
        admitted = Event()
        release_solver = Event()
        two_workers_active = Event()
        lock = Lock()
        accepted, active, peak = 0, 0, 0

        class Admission(BoundedSemaphore):
            def acquire(self, *args, **kwargs):
                nonlocal accepted
                acquired = super().acquire(*args, **kwargs)
                if acquired:
                    with lock:
                        accepted += 1
                        if accepted == 4:
                            admitted.set()
                return acquired

        def semaphore(capacity):
            return Admission(capacity) if capacity == 4 else BoundedSemaphore(capacity)

        class Simulations:
            def available_for(self, order_id):
                return order_id == "selected"

            def rehearse(self, order_id, inputs):
                nonlocal active, peak
                with lock:
                    active += 1
                    peak = max(peak, active)
                    if active == 2:
                        two_workers_active.set()
                try:
                    if not release_solver.wait(5):
                        raise RuntimeError("fixture did not release the solver")
                    if inputs["quantity"] == 0:
                        raise ValueError("fixture invalid receipt")
                    return {"order_id": order_id, "quantity": inputs["quantity"]}
                finally:
                    with lock:
                        active -= 1

        with (
            patch("scripts.serve_triage.BoundedSemaphore", side_effect=semaphore),
            patch("scripts.serve_triage.select_reviewer_example", return_value=None),
            patch("scripts.serve_triage.build_dual_receipt", return_value=None),
            patch("scripts.serve_triage.OperatorReceiptRehearsal", return_value=Simulations()),
        ):
            handler = handler_for({"scenarios": []}, Path("."), workqueue={
                "queue": {}, "cases": {}, "suppliers": {"selected": {}}, "inbound_recovery": {"selected": {}},
            }, stock_snapshot={})

        with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            server_thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
            server_thread.start()

            def submit(quantity):
                request = Request(f"http://127.0.0.1:{server.server_port}/api/rehearse-receipt",
                                  data=json.dumps({"order_id": "selected", "quantity": quantity, "arrival": "2026-12-11",
                                                   "expiry": "2027-01-13"}).encode(),
                                  headers={"Content-Type": "application/json"})
                try:
                    response = urlopen(request, timeout=6)
                except HTTPError as error:
                    response = error
                with response:
                    return response.status, json.load(response)

            try:
                with ThreadPoolExecutor(max_workers=4) as pool:
                    queued = [pool.submit(submit, n) for n in range(1, 5)]
                    try:
                        self.assertTrue(admitted.wait(3), "the four permitted rehearsals were not admitted")
                        self.assertEqual(submit(5), (503, {"status": "receipt_simulation_busy"}))
                    finally:
                        release_solver.set()
                    for index, output in enumerate(queued, start=1):
                        self.assertEqual(output.result(timeout=5), (200, {"order_id": "selected", "quantity": index}))
                self.assertEqual(peak, 2)
                self.assertEqual(submit(0), (400, {"status": "invalid_receipt", "detail": "fixture invalid receipt"}))
                self.assertEqual(submit(6), (200, {"order_id": "selected", "quantity": 6}))

                release_solver.clear()
                two_workers_active.clear()
                with ThreadPoolExecutor(max_workers=2) as pool:
                    held = [pool.submit(submit, n) for n in (7, 8)]
                    try:
                        self.assertTrue(two_workers_active.wait(3), "both solver workers should be occupied")
                        self.assertEqual(submit(9), (503, {"status": "receipt_simulation_busy"}))
                    finally:
                        release_solver.set()
                    self.assertEqual([r.result(timeout=5)[0] for r in held], [200, 200])
                self.assertEqual(submit(10), (200, {"order_id": "selected", "quantity": 10}))
            finally:
                server.shutdown()
                server_thread.join(2)


if __name__ == "__main__":
    unittest.main()
