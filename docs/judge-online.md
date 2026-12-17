# Online reviewer case

**Sam’s Monday in SCO** · Suppliers delivered 994 of 1,667 shipments on time. Switch PART004 lots on Dec 14. Check indoor humidity after the outdoor alert. The dashboard shows one open alert.

[Open the saved SCO run without signing in](https://holiday-rush.78-17-93-244.sslip.io/judge/?v=9dbca45ab26b#native-proof). The four checks open automatically. Scroll to **Three promises left out** for the shortfall by date. Choose **Inspect orders** to audit the plan.

[Open the guided comparison](https://holiday-rush.78-17-93-244.sslip.io/judge/?v=9dbca45ab26b#paired-plan). The browser compares two simulated plans from a verified InterSystems SCO snapshot. It has two shelf-life policies and a download for the active receipt. The app keeps the 96 orders already covered by the initial plan in both comparisons. Their lot allocations can differ by policy.

| Eligibility measured at the promised ship date | Original RushProof plan (complete orders) | FEFO (complete orders) | Original plan minus FEFO component units at risk |
| --- | ---: | ---: | ---: |
| The lot expires after ship date + 21 days (published default) | 131 | 126 | −22 |
| The lot expires on or after ship date + 21 days | 144 | 144 | 5 more units at risk |

With the published rule, five orders only FEFO covers are due before the first order covered only by RushProof. With equality allowed, both plans tie at 144 complete orders, and eight orders fall into that category despite the tie in volume. The demo lists both sets by promised ship date. Stock and the shipment stay in simulation, with no dispatch.

The scorecards show the original RushProof plan. The **389 open orders** contain **787 physical baskets**. Orders and baskets are counted separately in this checkout. The [online replay](https://holiday-rush.78-17-93-244.sslip.io/judge/?v=9dbca45ab26b#paired-plan) may show older controls until the same build is online.

This checkout shows saved lot checks for Dec 13 and 14 and the IRIS BI result. The [live lot explorer](http://127.0.0.1:8762/docs) needs Docker. Opening the IRIS BI portal requires an IRIS login.

## Check the three earlier promises before choosing 131 orders

Choose **Strict (> 21 days)**. If **Compare paired plan · 131** is closed, open it. Select **Check 3 FEFO promises left out**. Open **What is missing for the three orders?** to see the PART004 quantities. If any of the three dates is firm, stay with FEFO until you replan. The three plans use the same snapshot, the same 96 reserved orders and the same simulated receipt of 117 PART001 units. **The assumed 13 January 2027 expiry still needs confirmation in SCO.**

| Strict-case plan | Complete orders | Keeps orders covered by FEFO | Units at risk vs FEFO |
| --- | ---: | ---: | ---: |
| Same-input FEFO | 126 | 126 | 0 |
| Original RushProof | 131 | 121 | −22 |
| Earlier-promise alternative | 131 | 123 | −48 |

**What changes from the original plan?** Both RushProof plans cover 131 orders. Check the order prefixes in the [paired receipt](../judge-demo/receipts/paired-promises.json).

- **2 restored vs original plan** · Dec 18 `fc94b526`, Dec 19 `c0e8da11`.
- **2 original plan orders replaced** · Dec 20 `3865e46e`, Dec 21 `6edd1874`.

The Dec 22 target `50e1fd5c` stays covered.

**Compare with FEFO** shows a different comparison. The paired plan and FEFO share 123 orders. Eight are unique to the paired plan and three FEFO promises are left out (Dec 17, 18 and 19). That gives the paired plan 131 orders versus 126, or 261 physical baskets versus 251. Choose **Check 3 FEFO promises left out** to see the three IDs. None is one of the four IDs above.

**Why does my screen look different?** The 11 December videos show an earlier layout. Match the [paired receipt](../judge-demo/receipts/paired-promises.json) by its SHA-256 prefix `36e5f21192a9`. It still shows 123 of 126 FEFO promises kept. The v1.1.0 ZIP shows the original plan with 121. Both plans assume the incoming lot expires on 13 January 2027. SCO has yet to confirm that date.

### Check the file you downloaded

**Use the same folder throughout.** Start Docker from the source folder containing `compose.yaml` and `scripts/verify_paired_units.py`. Wait for the Monday panel. The Dec 7, 2026 ZIP (v1.1.0) runs the original plan only.

In the online Strict panel, select **Download the paired-plan receipt (JSON)**. Save the file beside `compose.yaml` as `rushproof-paired-promises.json`. In Terminal, a Linux shell or Windows Command Prompt (cmd.exe), run

```sh
docker compose exec -T -w /opt/rushproof rushproof python3 -m scripts.verify_paired_units --paired - < rushproof-paired-promises.json
```

Look for **123 orders in both plans, 8 added and 3 lost**. The original also covers 131 orders but keeps only 121 FEFO promises. If the check fails, download the paired plan again. Renaming the original file will not work. The verifier recounts orders and baskets from the local SCO snapshot and CSVs. The assumed expiry still needs confirmation in SCO.

#### Optional allocation audit with Python

To check the exact downloaded bytes and replay stock, shelf life and reservations, use Python 3.10+ on the host. From the same folder, export the snapshot to a new filename, then run

```sh
docker compose cp rushproof:/proof/runtime/snapshot.json paired-snapshot.json
python3 -m tools.build_judge_promise_receipt --snapshot paired-snapshot.json --receipt rushproof-paired-promises.json
```

Expect 131 orders, 126 for FEFO, 123 FEFO promises kept, 96 protected reservations and 48 fewer component units at risk. This check rejects a reformatted download. It checks the declared snapshot source but cannot authenticate the export.

### Recount orders and physical baskets in Docker (this source version)

Use a running image built from this checkout with `scripts/verify_paired_units.py`. The v1.1.0 ZIP predates the verifier. From the project root, run this in a POSIX shell or Windows Command Prompt (`cmd.exe`). In PowerShell, open `cmd.exe` first for input redirection.

```sh
docker compose exec -T -w /opt/rushproof rushproof python3 -m scripts.verify_paired_units --paired - < judge-demo/receipts/paired-promises.json
```

The command reads the local SCO snapshot and official CSVs. Only the paired receipt enters through standard input. Expect **131 complete orders (261 baskets)** versus **126 (251)** with FEFO. The January 13 expiry is hypothetical. Confirm it in SCO before acting.

The first line identifies the strict paired plan and unconfirmed 117 units of PART001. The last line reports the units receipt SHA-256 `1ea61ed1adbd11ae2da7622a52ffe7b1cf9819a5757de26a2caad6d0074f5f53`. It covers the verified counts. The input file has a separate digest.

If Python reports `No module named scripts.verify_paired_units`, check that the file exists in this checkout. Rebuild the matching service with `docker compose up --build` and wait for the Monday panel. If evidence is missing or rejected, check the local receipt and snapshot before trying again. Nothing ships during this check.

### Replay five shipment scenarios

**Which promise needs a call?** With 74 instead of 75 units of PART001, order `cf31c678` drops out. The Dec 22 order `50e1fd5c` stays covered. This simulation changes no order in SCO.

| Units | Assumed expiry | Covered | Conditional | FEFO | vs FEFO |
| ---: | --- | ---: | ---: | ---: | ---: |
| 117 | Jan 13 | 131 | 131 | 126 | +5 (3 FEFO promises drop out) |
| 75 | Jan 13 | 131 | 131 | 126 | +5 (3 FEFO promises drop out) |
| 74 | Jan 13 | 130 | 130 | 126 | +4 |
| 117 | Jan 12 | 125 | 128 | 125 | 0 |
| 117 | Jan 11 | 122 | 124 | 123 | −1 |

**Read Covered first.** It counts orders still covered before reassigning other items. **Conditional** is the total if those items are available. **vs FEFO** compares Covered to FEFO with the same shipment in each row.

**When does FEFO do better?** With 117 units, the paired plan ties FEFO for a Jan 12 expiry and trails by one for Jan 11. FEFO replans around the 96 protected orders. Covered keeps the original assignments that still work.

**Does a tie keep the same orders?** With a Jan 12 expiry, only 122 of the 125 orders are the same before reassignment. Three FEFO orders due Dec 17, Dec 18 and Dec 19 drop out. Three others take their place.

**Check the expiry at receiving.** The January 2027 expiry dates are hypothetical and unconfirmed in SCO. The same 389 orders and stock apply throughout. Strict requires more than 21 days at dispatch. A Jan 12 lot has exactly 21 days left on Dec 22, so it fails that test.

With a Jan 13 expiry, 75 units suffice for all 131 orders. At both 75 and 74 units, the plan keeps 123 of 126 FEFO promises. The three outside the plan are due Dec 17, Dec 18 and Dec 19. The order lost at 74 units is separate.

**Which file covers my scenario?** The paired JSON covers only 117 units with a Jan 13 expiry. The browser checks six files for integrity. It checks `stress.json` separately before showing the selector. The following command rebuilds all five cases and compares them with that file.

**Optional reproduction** · Use this version’s `tools/replay_shipment_stress.py` and `judge-demo/stress.json`.

The one-click installation requires only Docker. This optional audit also needs Python 3.10+ on your computer. Run it from this checkout with `tools` and `judge-demo`. The running container supplies only the stock snapshot.

Wait for the Monday panel. Open a second terminal in the checkout root and check `docker context inspect`. Continue only if the Docker endpoint and any `DOCKER_HOST` override point to your local engine (Unix socket or Windows named pipe).

**macOS or Linux**

```sh
docker compose exec -T rushproof cat /proof/runtime/snapshot.json | python3 -m tools.replay_shipment_stress - --summary
```

**Windows Command Prompt** (`cmd.exe`)

```bat
docker compose exec -T rushproof cat /proof/runtime/snapshot.json | py -3 -m tools.replay_shipment_stress - --summary
```

The pipe reads the SCO export without saving a copy. For an existing local export, use `python3 -m tools.replay_shipment_stress "snapshot.json" --summary` (replace `python3` with `py -3` on Windows). Omit `--summary` for the full JSON.

If verification fails, check the local service and use the matching checkout and export.

## Compare simple ordering rules

Each comparison uses the same SCO snapshot, the same hypothetical 117 units of PART001 and the same 96 reserved orders. Within each policy, their lot allocations stay fixed. Changing the day-21 rule can change those allocations.

The command tries five ways to order the remaining orders, each with and without priority for the December 22 target. It counts only complete orders. From the repository root, run the following command.

```bash
python3 -m tools.compare_judge_ordering --snapshot /path/to/snapshot.json
```

| Strict rule (> 21 days) | Complete orders | FEFO promises kept | Units at risk vs FEFO | December 22 target |
| --- | ---: | ---: | ---: | :---: |
| Same-input FEFO | 126 | 126 | 0 | No |
| Earliest date, then basket units | 126 | 125 | +6 | No |
| Basket units, then earliest date | 131 | 121 | −8 | Yes |
| Aggregate scarcity, then earliest date | 131 | 121 | −22 | Yes |
| Paired plan shown in the demo | 131 | 123 | −48 | Yes |

**If you need 131 complete orders**, sorting by size or scarcity also reaches that count. Of the ten simple variants tested, the best at 131 keeps 121 FEFO promises and leaves 22 fewer component units at risk. Compared with that sort, the paired plan keeps two more promises and leaves 26 fewer component units at risk.

**If protecting an extra promise matters more**, put the December 22 target first, then sort by deadline and basket size. That keeps 124 FEFO promises, missing one on December 19 and one on December 20. It completes only 126 orders and leaves eight more component units at risk than FEFO.

**If day 21 is eligible**, all ten variants complete 144 orders. FEFO covers the target and keeps all 144 promises. No tested variant reduces component units at risk below FEFO under that rule.

The command checks the snapshot, receipt identities, reservations and plan feasibility. For each plan it lists missed FEFO promises by deadline and the allocation hash. These comparisons cover the tested orderings. They do not establish a global optimum. The January 13 expiry remains hypothetical.

## Alternative with 74 fewer units at risk

**Check the three swaps before changing plans.** The risk alternative draws 26 more component units from lots due to expire by January 31. Both [strict plans](#compare-simple-ordering-rules) assume 117 incoming PART001 units expiring January 13, 2027. That date is unconfirmed. The [74 units arriving](#replay-five-shipment-scenarios) scenario tests a different shipment quantity.

| Strict-case plan | Complete orders | FEFO promises kept | Units at risk by January 31 | Change vs FEFO |
| --- | ---: | ---: | ---: | ---: |
| Same-input FEFO | 126 | 126 | 116,121 | 0 |
| Earlier-promise plan shown in the demo | 131 | 123 | 116,073 | −48 |
| Separate risk alternative | 131 | 123 | 116,047 | −74 |

The two 131-order plans share 128 orders. Each keeps 123 FEFO promises, with 121 in common. Switching from the paired plan to the risk alternative changes these order IDs (first eight characters).

| Ship by | Drops out | Comes in | FEFO covers |
| --- | --- | --- | --- |
| Dec 17 | `2d98041d` | `5dd8951b` | Both |
| Dec 19 | `846732b0` | `f43b0052` | Both |
| Dec 20 | `ed886607` | `e0bd01df` | Neither |

Both plans miss one FEFO promise on each of December 17, 18 and 19. Both protect the 96 original reservations and cover the December 22 target. Actual waste is unknown.

**Verify this alternative separately.** The demo’s six-file check includes the paired receipt (48 fewer units at risk). It excludes this alternative (74 fewer). [Download the risk receipt](evidence/strict-risk-alternative.json) and [export your snapshot](#check-the-file-you-downloaded). In the source checkout, replace both paths below. On Windows, use `py -3` in place of `python3`.

```bash
python3 -m tools.verify_judge_risk_alternative --snapshot "/path/to/snapshot.json" --receipt "/path/to/strict-risk-alternative.json"
```

Expect `delta_units_at_risk_vs_fefo` of **−74** and `delta_units_at_risk_vs_public_paired` of **−26**. Compare `paired_only_orders` and `risk_alternative_only_orders` before choosing. Omitting `--receipt` checks the bundled copy instead. The verifier recomputes the allocation’s results. It cannot authenticate a download or confirm a physical delivery.

<details>
<summary>Can the 128 shared orders keep their lots?</summary>

**Yes, if the three swaps above are allowed.** The [fixed-lot receipt](evidence/strict-risk-fixed-lots.json) keeps all 998 allocation lines for those 128 orders. It serves the same 131 orders as the risk alternative, covering 265 physical baskets versus 261 in the paired plan. Both risk receipts reduce units at risk by 74 versus FEFO.

From this source checkout, use your exported SCO snapshot.

```bash
python3 -m tools.verify_judge_risk_alternative --snapshot "/path/to/snapshot.json" --compare-lots
python3 -m tools.verify_judge_risk_alternative --snapshot "/path/to/snapshot.json" --compare-lots --receipt docs/evidence/strict-risk-fixed-lots.json
```

Compare `lot_comparison` against the paired plan. The first receipt changes lots for 16 shared orders (100 component units). The second changes **zero**. These counts exclude orders entering and leaving the plan.

The three incoming orders reuse 32 component units from the outgoing orders on the same dates and draw 26 more from stock. All six eligible PART004 units from the outgoing orders are needed. If any of those units must stay reserved, this exchange cannot cover all three incoming orders with the other 128 fixed. Check the pick list and the hypothetical January 13 expiry before acting. The browser’s six-file check excludes both risk receipts.

**Check usable PART001 on arrival.** The warehouse has 70 units. The paired plan needs 145 total, so 75 must arrive. All three swaps need 149 total, so 79 must arrive. With 77, choose at most one of the December 19 and 20 swaps. Confirm the assumed January 13 expiry and permission to change each order first.

</details>

## Check the unconfirmed arrival lot

The native SCO shipment line reports PART001 as shipped, with 117 units announced. Physical expiry remains unconfirmed. The [expiry comparison](https://holiday-rush.78-17-93-244.sslip.io/judge/#expiry-compare) tests three assumed dates and reruns FEFO for each one.

| Assumed expiry | Same orders as that day's FEFO | Orders with greater minimum shelf life |
| --- | ---: | ---: |
| 11 January 2027 | 123 | 5 |
| 12 January 2027 | 125 | 6 |
| 13 January 2027 | 126 | 8 |

Select **8 of 126** in the Jan 13 row. The download saves the exact bytes checked by the replay. The replay verifies the receipt before showing seven orders moving from 22 to 23 days and one from 23 to 27. These eight are already among the 126 orders. They are separate from the paired plan's eight additions. Compare one assumed expiry at a time.

Each row holds the orders covered by that row's FEFO plan. The higher shelf life is the minimum across the ingredients assigned to each basket at its promised ship date. The [expiry evidence](../judge-demo/receipts/expiry-evidence.json) links the assumptions, evidence hashes and counts. Keep live decisions on hold until receiving verifies the physical lot.

## Check the saved SCO results

The four saved SCO checks open automatically. This build compares the saved file with a separate SHA-256 digest. The six planning files have their own check. Neither check connects to a live warehouse.

The Dec 16 capture uses Dec 11 stock. The supplier KPI counts completed deliveries by committed calendar day across suppliers. The IRIS BI pivot, SQL and SCO KPI agree on 994 of 1,667. For PART004 the Dec 13 lot falls from 22 to exactly 21 days on Dec 14, so Strict selects a different lot with 31 days left. The regional humidity alert covers Nov 29, 07:56 to 08:56 UTC. Check indoors before acting. No inventory changed.

## Verify the published evidence

Below the scorecards, choose **Verify published evidence**. Look for **6 of 6** matching files. This check includes the paired-plan receipt. The browser computes SHA-256 for the six files of the comparison and checks every digest against this version's manifest. Any missing file or mismatch prevents a successful result. The verdict covers file integrity. SCO execution and physical lot confirmation have their own evidence.

For a check independent of the demo host, compare the served manifest with the copy in this repository. The SHA-256 of [this manifest](../judge-demo/verify-manifest.json) is:

```text
d0451d9bd735660b29434f26111e9cd710f3e95a4b4c8fc06195ac00167d6d66
```

From the repository, verify the full set without changing files:

```bash
python3 tools/build_judge_verification_manifest.py --root judge-demo --check
```

## Rebuild the receipts

1. With this version running in Docker, export the snapshot from its project folder using `docker compose cp rushproof:/proof/runtime/snapshot.json paired-snapshot.json`. Skip the copy if you already exported it from this run.
2. In the same folder, use Python 3.10+ on the host to check the original strict and inclusive receipts bundled in `judge-demo`.

   ```bash
   python3 -m scripts.build_judge_public_demo \
     --snapshot paired-snapshot.json --context judge-demo/context.json \
     --output judge-demo --verify
   ```

3. The verifier rebuilds the plans from the same receipt and stock, verifies the two fingerprints, and checks that the simulated results match the saved receipts. A receipt fingerprint detects content changes.
