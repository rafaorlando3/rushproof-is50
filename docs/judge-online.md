# Online reviewer case

[Open the guided comparison](https://holiday-rush.78-17-93-244.sslip.io/judge/). The browser compares two simulated plans from a verified InterSystems SCO snapshot. It has two shelf-life policies and a download for the active receipt. The app keeps the 96 orders already covered by the initial plan in both comparisons. Their lot allocations can differ by policy.

| Eligibility measured at the promised ship date | RushProof | FEFO | RushProof minus FEFO units at risk |
| --- | ---: | ---: | ---: |
| The lot expires after ship date + 21 days (published default) | 131 | 126 | −22 |
| The lot expires on or after ship date + 21 days | 144 | 144 | +5 |

With the published rule, five orders only FEFO covers are due before the first order covered only by RushProof. With equality allowed, eight orders fall into that category despite the tie in volume. The demo lists both sets by promised ship date. Stock and the shipment stay in simulation.

## Rebuild the receipts

1. Start the SCO package from [release 1.1.0](https://github.com/rafaorlando3/rushproof-is50/releases/tag/v1.1.0). Run `docker compose cp rushproof:/proof/runtime/snapshot.json snapshot.json` from that package to export the local snapshot.
2. From the main branch of this repository, run the comparison with the exported snapshot. Use a directory containing `case.json` and both downloaded receipts at their original paths. The saved app files in `judge-demo` already contain that pair.

   ```bash
   python3 -m scripts.build_judge_public_demo \
     --snapshot /path/to/snapshot.json --context judge-demo/context.json \
     --output judge-demo --verify
   ```

3. The verifier rebuilds the plans from the same receipt and stock, verifies the two fingerprints, and checks that the simulated results match the saved receipts. A receipt fingerprint detects content changes.
