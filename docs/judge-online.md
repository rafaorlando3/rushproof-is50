# Online reviewer case

[Open the guided comparison](https://holiday-rush.78-17-93-244.sslip.io/judge/?v=2d58769#paired-plan). The browser compares two simulated plans from a verified InterSystems SCO snapshot. It has two shelf-life policies and a download for the active receipt. The app keeps the 96 orders already covered by the initial plan in both comparisons. Their lot allocations can differ by policy.

| Eligibility measured at the promised ship date | Original RushProof plan (complete orders) | FEFO (complete orders) | Original plan minus FEFO component units at risk |
| --- | ---: | ---: | ---: |
| The lot expires after ship date + 21 days (published default) | 131 | 126 | −22 |
| The lot expires on or after ship date + 21 days | 144 | 144 | +5 |

With the published rule, five orders only FEFO covers are due before the first order covered only by RushProof. With equality allowed, both plans tie at 144 complete orders, and eight orders fall into that category despite the tie in volume. The demo lists both sets by promised ship date. Stock and the shipment stay in simulation, with no dispatch.

The scorecards show the original plan. In **Strict**, open **Compare paired plan** to see which promises change. The published online demo (`v=2d58769`) uses the older label `131 baskets` to mean **131 complete orders**. In this source checkout, orders and physical baskets are counted separately: the Strict paired plan covers **131 complete orders (261 physical baskets)** vs **126 complete orders (251 physical baskets)** with FEFO (`+5` orders, `+10` physical baskets), keeps **123 of the 126 FEFO promises**, and leaves **48 fewer component units at risk** than FEFO. The snapshot holds **389 open orders (787 physical baskets)**. This is the input population.

## Keep 131 and restore two earlier promises

On **Strict (> 21 days)**, open **Compare paired plan · 131 baskets** (older published label for 131 complete orders). Inside that panel, choose **Download the paired-plan receipt (JSON)**. The separate original plan covers 131 complete orders, retains 121 FEFO promises, and leaves 22 fewer component units at risk. The paired plan covers 131 complete orders (261 physical baskets) vs 126 complete orders (251 physical baskets) for FEFO, retains 123 FEFO promises, and leaves 48 fewer component units at risk. The original and alternative use the same snapshot, the same 96 reserved orders, and the same simulated 117-unit PART001 receipt. The assumed 13 January 2027 expiry still needs confirmation in SCO.

| Strict-case plan | Complete orders | Keeps orders covered by FEFO | Units at risk vs FEFO |
| --- | ---: | ---: | ---: |
| Same-input FEFO | 126 | 126 | 0 |
| Original RushProof | 131 | 121 | −22 |
| Earlier-promise alternative | 131 | 123 | −48 |

Check these order prefixes in the [paired receipt](../judge-demo/receipts/paired-promises.json).

- **Back on plan** · Dec 18 `fc94b526`, Dec 19 `c0e8da11`.
- **Leave the original plan** · Dec 20 `3865e46e`, Dec 21 `6edd1874`.

The Dec 22 target `50e1fd5c` stays covered. Three FEFO promises remain outside the paired plan, one each on Dec 17, 18 and 19. The inclusive case has its own unchanged result.

**Why does my screen look different?** The 11 December videos show an earlier layout. Match the [paired receipt](../judge-demo/receipts/paired-promises.json) by its SHA-256 prefix `36e5f21192a9`. It still shows 123 of 126 FEFO promises kept. The v1.1.0 ZIP shows the original plan with 121. Both plans assume the incoming lot expires on 13 January 2027. SCO has yet to confirm that date.

### Check the file you downloaded

In the Strict panel, choose **Download the paired-plan receipt (JSON)**. The v1.1.0 ZIP has no `tools` or `judge-demo` folder, so this check uses two folders.

1. **In the v1.1.0 package folder**, with the SCO package running, export the snapshot and note its full path:

   ```bash
   docker compose cp rushproof:/proof/runtime/snapshot.json snapshot.json
   ```

2. **In a source checkout of this repository**, work from the folder that contains `tools` and `judge-demo`. List the options first:

   ```bash
   python3 -m tools.build_judge_promise_receipt --help
   ```

   If the list shows `--receipt`, this source can check your download. Replace the two example paths with yours:

   ```bash
   python3 -m tools.build_judge_promise_receipt --snapshot "/path/to/snapshot.json" --receipt "/path/to/paired-promises.json"
   ```

   If `--receipt` is missing, that source checks only its bundled plan, `judge-demo/receipts/paired-promises.json`. Compare the files first. Continue only if the first command prints `Match`. A mismatch means the bundled result cannot verify your download.

   ```bash
   python3 -c "import filecmp,sys; print('Match') if filecmp.cmp(sys.argv[1], 'judge-demo/receipts/paired-promises.json', shallow=False) else sys.exit('Mismatch')" "/path/to/paired-promises.json"
   python3 -m tools.build_judge_promise_receipt --snapshot "/path/to/snapshot.json"
   ```

Expect 131 orders, 126 for FEFO, 123 FEFO promises kept, 96 protected reservations and a risk difference of −48 units versus FEFO. With `--receipt`, the check matches the exact download to this checkout’s manifest, rebuilds FEFO and checks the saved allocation against stock, shelf life and reserved lots. Renaming the file works. Reformatting it changes its bytes.

The command checks the declared snapshot source when given a download. It cannot authenticate the export or confirm the arrival lot’s expiry.

### Recount orders and physical baskets in Docker (this source version)

Use a running image built from this checkout with `scripts/verify_paired_units.py`. The v1.1.0 ZIP predates the verifier. From the project root, run this in a POSIX shell or Windows Command Prompt (`cmd.exe`). In PowerShell, open `cmd.exe` first for input redirection.

```sh
docker compose exec -T -w /opt/rushproof rushproof python3 -m scripts.verify_paired_units --paired - < judge-demo/receipts/paired-promises.json
```

The command reads the local SCO snapshot and official CSVs. Only the paired receipt enters through standard input. Expect **131 complete orders (261 baskets)** versus **126 (251)** with FEFO. The January 13 expiry is hypothetical. Confirm it in SCO before acting.

The first line identifies the strict paired plan and unconfirmed 117 units of PART001. The last line reports the units receipt SHA-256 `1ea61ed1adbd11ae2da7622a52ffe7b1cf9819a5757de26a2caad6d0074f5f53`. It covers the verified counts. The input file has a separate digest.

If Python reports `No module named scripts.verify_paired_units`, check that the file exists in this checkout. Rebuild the matching service with `docker compose up --build` and wait for the Monday panel. If evidence is missing or rejected, check the local receipt and snapshot before trying again. Nothing ships during this check.

### Replay five shipment scenarios

**What changes if only 74 units arrive?** With the assumed January 13 expiry, 75 units of PART001 keep all 131 orders in the paired plan. At 74, one order drops out. FEFO covers 126 in both cases.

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

Read **Held** first. **Conditional** includes orders that require other items to be available for reassignment. Each **FEFO** result uses that row's shipment and the same strict rule. All expiry dates are hypothetical. If verification fails, check the local service and use the matching checkout and export.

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

Each row holds the orders covered by that row's FEFO plan. The higher shelf life is the minimum across the ingredients assigned to each basket at its promised ship date. The [expiry evidence](../judge-demo/receipts/expiry-evidence.json) links the assumptions, evidence hashes and counts. Keep live decisions on hold until receiving verifies the physical lot.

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

1. Start the SCO package from [release 1.1.0](https://github.com/rafaorlando3/rushproof-is50/releases/tag/v1.1.0). Run `docker compose cp rushproof:/proof/runtime/snapshot.json snapshot.json` from that package to export the local snapshot.
2. From the main branch of this repository, run the comparison with the exported snapshot. Use a directory containing `case.json` and both downloaded receipts at their original paths. The saved app files in `judge-demo` already contain that pair.

   ```bash
   python3 -m scripts.build_judge_public_demo \
     --snapshot /path/to/snapshot.json --context judge-demo/context.json \
     --output judge-demo --verify
   ```

3. The verifier rebuilds the plans from the same receipt and stock, verifies the two fingerprints, and checks that the simulated results match the saved receipts. A receipt fingerprint detects content changes.
