# Online reviewer case

[Open the guided comparison](https://holiday-rush.78-17-93-244.sslip.io/judge/). The browser compares two simulated plans from a verified InterSystems SCO snapshot. It has two shelf-life policies and a download for the active receipt. The app keeps the 96 orders already covered by the initial plan in both comparisons. Their lot allocations can differ by policy.

| Eligibility measured at the promised ship date | RushProof | FEFO | RushProof minus FEFO units at risk |
| --- | ---: | ---: | ---: |
| The lot expires after ship date + 21 days (published default) | 131 | 126 | −22 |
| The lot expires on or after ship date + 21 days | 144 | 144 | +5 |

With the published rule, five orders only FEFO covers are due before the first order covered only by RushProof. With equality allowed, eight orders fall into that category despite the tie in volume. The demo lists both sets by promised ship date. Stock and the shipment stay in simulation.

## Keep 131 and restore two earlier promises

Under the strict rule, open **Keep 131 baskets and restore two earlier promises**. The original and alternative use the same snapshot, the same 96 reserved orders, and the same simulated 117-unit PART001 receipt. The assumed 13 January 2027 expiry still needs confirmation in SCO.

| Strict-case plan | Complete orders | Keeps orders covered by FEFO | Units at risk vs FEFO |
| --- | ---: | ---: | ---: |
| Same-input FEFO | 126 | 126 | 0 |
| Original RushProof | 131 | 121 | −22 |
| Earlier-promise alternative | 131 | 123 | −48 |

The alternative restores the 18 and 19 December promises and replaces two orders from the original plan due 20 and 21 December. It keeps the 22 December target covered. Three FEFO promises still fall outside the plan. The inclusive case has its own unchanged result.

The [paired-plan receipt](../judge-demo/receipts/paired-promises.json) identifies the four orders, unchanged inputs and complete allocation. After exporting the snapshot as described below, reproduce the feasibility, promise counts and inventory at risk with:

```bash
python3 -m tools.build_judge_promise_receipt --snapshot /path/to/snapshot.json
```

The command checks lot eligibility, stock limits, whole orders and the exact protected lot lines. It scores the saved witness and rebuilds the same-input FEFO plan. The report measures a simulated decision.

## Check the unconfirmed arrival lot

The native SCO shipment line reports PART001 as shipped, with 117 units announced. Physical expiry remains unconfirmed. The [expiry comparison](https://holiday-rush.78-17-93-244.sslip.io/judge/#expiry-compare) tests three assumed dates and reruns FEFO for each one.

| Assumed expiry | Same orders as that day's FEFO | Orders with greater minimum shelf life |
| --- | ---: | ---: |
| 11 January 2027 | 123 | 5 |
| 12 January 2027 | 125 | 6 |
| 13 January 2027 | 126 | 8 |

Each row holds the orders covered by that row's FEFO plan. The higher shelf life is the minimum across the ingredients assigned to each basket at its promised ship date. The [expiry evidence](../judge-demo/receipts/expiry-evidence.json) links the assumptions, evidence hashes and counts. Keep live decisions on hold until receiving verifies the physical lot.

## Verify the published evidence

Choose **Verify published evidence** next to the download button. The browser computes SHA-256 for the six files of the comparison and checks every digest against this version's manifest. Any missing file or mismatch prevents a successful result. The verdict covers file integrity. SCO execution and physical lot confirmation have their own evidence.

For a check independent of the demo host, compare the served manifest with the copy in this repository. The SHA-256 of [this manifest](../judge-demo/verify-manifest.json) is:

```text
d0451d9bd735660b29434f26111e9cd710f3e95a4b4c8fc06195ac00167d6d66
```

From the repository, verify the full set without changing files:

```bash
python3 tools/build_judge_verification_manifest.py --root judge-demo --check
```

## Rebuild the receipts

1. Start the SCO package from [release 1.1.0](https://github.com/rafaorlando3/rushproof-is50/releases/tag/v1.1.0). Run `docker compose cp rushproof:/proof/runtime/snapshot.json snapshot.json` from that package to export the local snapshot.
2. From the main branch of this repository, run the comparison with the exported snapshot. Use a directory containing `case.json` and both downloaded receipts at their original paths. The saved app files in `judge-demo` already contain that pair.

   ```bash
   python3 -m scripts.build_judge_public_demo \
     --snapshot /path/to/snapshot.json --context judge-demo/context.json \
     --output judge-demo --verify
   ```

3. The verifier rebuilds the plans from the same receipt and stock, verifies the two fingerprints, and checks that the simulated results match the saved receipts. A receipt fingerprint detects content changes.
