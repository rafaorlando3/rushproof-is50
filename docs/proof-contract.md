# Holiday Rush proof contract

Decision: select complete orders to dispatch by their fixed ship dates, from a single warehouse inventory snapshot. Materialize each order demand by expanding its basket BOM and aggregating all its lines. In this first proof, stock already on hand and dated, confirmed future lots share the same availability rule. Keep a shipment promise only if every component of the order is allocated atomically.

Input JSON: `as_of` and `risk_through` are ISO dates. `min_shelf_life_days` is a nonnegative integer. `orders` is a list of objects with unique string `id`, ISO `ship_by` (on or after as_of), and `demand` mapping SKU to strictly positive integer units. `lots` is a list of objects with unique string `id`, string `sku`, positive integer `quantity`, ISO `available_on` and ISO `expires_on`. Supply is eligible when available_on <= ship_by and expires_on > ship_by plus min_shelf_life_days. A plan is a list of `{"order_id": str, "lot_id": str, "quantity": int}` allocation objects. Unallocated orders are the rejected orders. A partially allocated order is invalid. Omit undated lots and explicitly record the reason in the source adapter.

Scoring maximizes the number of complete orders and then minimizes remaining units in lots that expire from as_of through risk_through inclusive. Remaining units at risk are a proxy for waste and are not measured spoilage. Stable IDs break ties. The baseline is deadline order (then ID), atomic per order, earliest eligible expiry first (then lot ID). A rejected order releases every tentative allocation. The oracle must independently check candidate feasibility and true optimum on small fixtures. A larger reference snapshot may need a bounded cohort; report the filter, size and limitations.

Module interfaces for the same input dict: `rushproof.baseline.allocate(snapshot)`, `rushproof.decision.allocate(snapshot)` return the plan. `rushproof.oracle.optimal_score(snapshot)` returns the tuple (complete_orders, remaining_at_risk). Each owner's module may maintain private helpers and use only the Python standard library. Codex owns validation, scoring, CLI and integration tests. Claude owns baseline and oracle. Grok owns decision logic. Neon owns the SCO-native extraction and operator view, with separate files under `sco/` and `operator/`; UI consumes CLI report fields `source`, `baseline`, `candidate`, `oracle`, and `comparison`, with a per-plan summary and allocation lines. Each owner adds a uniquely named test module.

## Check the two-shipment example

After the local reviewer panel opens, run this optional check from the project folder using a POSIX shell or Windows Command Prompt.

```sh
docker compose exec -T -w /opt/rushproof rushproof python3 -m scripts.verify_dock_example < judge-demo/receipts/paired-promises.json
```

The check reads the SCO snapshot saved by setup, the official CSVs already in the container and the paired receipt. It rebuilds six alternatives across four dates and compares the result with the exact data used by the panel. Add `--json` before the redirection for the receipt hashes and order IDs.

On December 18 both plans cover the same 136 orders with identical balances per lot. Among the 131 previously planned orders, 7 change lots under the priority FEFO comparison and 2 under the proposal. Both recover 2 of the 3 missing from the original 126-order FEFO set. The separate December 19 scenario recovers only 1 of the 3 despite covering 137 orders.

These are simulations. The original reference assumes availability on December 11. The dock example assumes PART001 on December 15 and varies PART004 availability. Both hypothetical receipts must have more than 21 days of shelf life at shipment. Confirm receipt, expiry and free stock before dispatch. The check makes no changes to SCO.
