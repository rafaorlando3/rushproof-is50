# Reviewer walkthrough

Meet the [local demo prerequisites](../README.md#start-rushproof), then start the reviewer and save the stock for both replay paths.

```sh
python3 -m scripts.review_start --snapshot-out snapshot.json
```

Choose a new snapshot filename and open the printed loopback URL. If you used **Start Holiday Rush.command** on macOS, use the snapshot path printed in Terminal in place of `snapshot.json` in the replay commands. Keep the export with the proofs from that run. The walkthrough uses the pinned CrunchCo snapshot dated 2026-12-11.

If the opening screen stays on **Loading warehouse cases**, choose **Open guided example** from the starting page. To keep an order you already opened, choose **Reload this page** on that order. **Order queue** opens all available orders. If a receipt form does not load, choose **Reload this page** in its notice. The page reopens the same order with a fresh rehearsal. Keep the basket on hold while you check the receipt. If the shift note is unavailable, use **Download two-receipt rehearsal proof** to save the JSON for replay.

## Verify a coverage gain under the same receipt

On the first screen, choose **Start guided case**. From the order, choose **Next: incoming stock** (or **View incoming stock** if the lot check needs a retry), then **Next: test the receipt** and **Inspect alternative**. You can also find this order in the queue with `50e1fd5c`. **Current action** keeps the basket on hold until receiving verifies the lot, quantity and expiry. **Simulation result** shows 131 complete orders, including this basket, versus 126 for FEFO under the same receipt assumption. It keeps the protected reservations and leaves 22 fewer units at risk in the planning window. **Dispatch impact** shows that ten orders are covered only by the alternative, with the earliest due on December 20. Five orders due earlier, from December 17 to 19, are covered only by FEFO under that receipt. The 96 existing reservations are held in both plans. The capacity check uses the same simulated receipt. After those reservations, the target basket and earlier orders that FEFO covers include 17 orders due through December 22 that need 28 units of PART004. At most 26 units are eligible for those orders. The shortage limits which of those promises can be kept together.

To replay the 131-order alternative after **Inspect alternative**, choose **Download this scenario's proof** below the result heading. With a keyboard, press Tab once from the heading, then Enter. Save that JSON with the `snapshot.json` created at startup. Copy the download to the source folder as `receipt.json`. In a second terminal in that folder, run:

```sh
python3 -m scripts.verify_recovery_receipt receipt.json --snapshot snapshot.json
```

The report shows `"snapshot_replayed": true` when the run reproduces both totals, the at-risk counts and the 96 protected reservations from the snapshot.

**Second supplier lead to confirm** shows the SCO shipment with an ETA of December 13. The extra rehearsal holds the 96 reservations and covers the target and 29 earlier FEFO orders if two PART004 units arrive on that date and expire on or after January 8. Open **What if the second lot expires one day earlier?** to see which order loses its allocation on January 7. Open **What if one fewer eligible unit arrives?** to confirm that one of the two eligible units covers only 29 of the 30 selected orders and leaves the target basket incomplete. In **Keep the basket on hold**, compare the two receiving actions without opening the detailed rehearsals. If the eligible quantity arrives in full, follow **Check both lots in receiving**. Use the receiving record and each lot label to verify arrival and expiry. **View first shipment purchase record** opens the planned ETA for the first shipment and keeps the same order on screen. Reassess using updated stock. If an eligible unit is missing, keep the basket on hold and confirm that unit.

To replay both hypotheses, choose **Download two-receipt proof** in the same session that saved the stock. Run this in a second terminal.

```sh
python3 -m scripts.verify_dual_receipt two-receipt-proof.json --snapshot snapshot.json
```

Replace `two-receipt-proof.json` with your downloaded filename. The command checks that the stock data matches the receipt and rebuilds the shortage and both plans. It uses the shipment details captured in the receipt. Live supplier status is outside the replay. To check the recorded source as well, save the same order’s JSON from `/api/inbound-recovery?order_id=ORDER_ID` in a trusted SCO demo session and pass it as `--native-order native-order.json`. The verifier then compares the recorded lead with that separate capture. Add `--rehearse-shorter-expiry` to reconstruct the January 7 plan from the snapshot and list the incomplete orders. Use `--rehearse-partial-receipt` to rebuild the one-unit-short scenario. The report says which reconstructions matched the separate capture.

To inspect a trade-off, find `02a33955` and follow **Next: incoming stock**, then **Next: test the receipt**. Under **Compare receipt quantities**, the first allocation of the full announced 117 units keeps the existing plan. Choose **Inspect alternative**. The competing allocation uses the same hypothetical lot and dates, keeps the 96 protected lot reservations, and covers the target basket among 143 complete orders. FEFO covers 140 orders with that receipt. The gain comes with 53 more units at risk in the planning window.

Download the alternative's record and check the scenario ID `coverage_repair`. Open the second supplier lead to compare 44 selected orders covered at the minimum expiry with 43 at one day less. Two of the three eligible units also cover 43 of 44 selected orders at the minimum expiry. Both controls leave the target basket incomplete and preserve the same 96 reservations. The basket stays on hold until the arriving lot and its shelf life are verified.

From **Find an order**, try `75fdec50` and `87dc1ecf` in separate runs. Follow steps 2 and 3, then choose **Inspect alternative**. The plans cover 141 and 139 orders respectively, including the selected basket. Each plan's FEFO comparison covers 132 orders with identical stock and receipt inputs. The alternatives preserve the same 96 reservations and leave 58 and 23 fewer units at risk, respectively. The 117 units announced in SCO remain an unverified purchase lead. Receiving must confirm the lot, quantity and expiry before releasing either basket. In both runs, test the full announced quantity, expiry on the cutoff and arrival after dispatch to see the existing plan preserved.

To check both examples from the command line, run `python3 -m scripts.check_judge_demo http://127.0.0.1:8762 --additional-coverage`, using the loopback URL printed at startup. Add `--build-identity --stock-snapshot snapshot.json` to replay the comparisons from the saved stock and verify the running build.

## Follow one order through the warehouse decision

This second example tests a two-unit hypothetical receipt for a different basket.

1. Open **Order queue**. Search for `5dd8951b` and select the matching order. The basket is on hold because other orders already hold some of the stock. Choose **Show why** and open **Lot check**. Compare the physical units in the lot with the eligible units left after the pick plan. Use the full basket's evidence to decide whether it can ship.
2. Choose **Next: incoming stock**. Read the announced units and ETA beneath the same basket. Expand **More shipment details** for the shipment reference. Confirm the physical receipt and its shelf life before treating the stock as available.
3. Choose **Next: test the receipt**. The first scenario assumes two units arrive at the recorded ETA and expire after the cutoff. The selected basket is complete in the rehearsal. Both plans cover 97 baskets and the proposed plan leaves four fewer units at risk. The 96 orders covered in the starting plan keep their exact allocations.
4. Select the scenario that expires on the cutoff. It keeps the original plan. Repeat with the scenario that arrives the day after dispatch. **Show technical proof** exposes the snapshot, result fingerprint and protected orders. Download the simulation record to reproduce the result.

Under **Show why → Lot check**, use **Recheck lot in SCO** to refresh the first eligible physical lot for that ingredient. If its evidence has changed since the saved plan, keep the basket on hold and rebuild the plan from current stock. The decision download records the difference. A matching lot still leaves the earlier basket decision in place.

## Test a change to the purchase lead

Choose **Test your own receipt** beside the purchase lead. Enter **58 units** of the 117 announced, set arrival to **2026-12-11** and use the assumed expiry for your order. Choose **Run receipt simulation**, then **Download simulation proof**.

| Order | Assumed expiry | Complete orders | Same-input FEFO |
| --- | --- | ---: | ---: |
| `50e1fd5c` (guided case) | 2027-01-13 | 128 | 122 |
| `02a33955` | 2027-01-18 | 133 | 122 |

**Check which promises change.** Both plans keep the 96 existing reservations. Open **Dispatch trade-off** to see the order IDs and deadlines. The first order covered only by the alternative is due on December 20 in both examples.

| Order | Only in the alternative | Only in FEFO | Of those, due before Dec 20 |
| --- | ---: | ---: | ---: |
| `50e1fd5c` | 11 | 5 | 5 of 5 |
| `02a33955` | 20 | 9 | 8 of 9 |

For `02a33955`, the alternative covers 11 more orders overall. Of the nine orders covered only by FEFO, eight are due earlier and one is due on December 20.

**Check why the date matters.** Change only the expiry on `02a33955` to 2027-01-13. The basket stays on hold and the existing 96 reservations stand. Restore 2027-01-18 to reproduce 133. Keep these 58-unit simulations separate from **Inspect alternative**, which uses 117 units. Entering 117 in the form can produce the same total with different orders and expiry risk. Use the proof from the plan you are reviewing.

**Check what is missing.** The 17 orders in the stock check need 28 units of PART004 in the first example and 29 in the second. At most 26 are eligible after reservations. **Ingredient shortages by deadline** checks all 27 orders in each comparison group. PART001 covers 58 of the 59 units required in the first example and 58 of 60 in the second. Set expiry to the order's cutoff and try the minimum quantity to see the basket remain on hold.

The three entered values describe a simulation. Keep the basket on hold until receiving confirms the physical lot and its expiry. The form leaves SCO stock unchanged. **Download simulation proof** saves those values and the comparison. Replay with `python3 -m scripts.verify_recovery_receipt RECEIPT --snapshot snapshot.json`. Replace `RECEIPT` with the downloaded filename and use the snapshot from the same run. The replay report shows the resulting plan and FEFO totals for the same receipt, including expiry risk and the count of reservations kept. For a download with a dispatch trade-off, capacity limit or ingredient shortage, the replay also confirms those values against the snapshot.

## Rehearse two receipts together

1. In either editable example, run the first receipt with 58 units. Open **Test two receipts together** under **Ingredient shortages by deadline**. This keeps the same basket and earlier FEFO orders from the first simulation.
2. Enter 59 units for the first shipment in the first example, or 60 in the second. For the second shipment, use 2 or 3 units respectively, arrival **2026-12-13**, expiry **2027-01-08**. Run the rehearsal. The result should show that all 27 orders fit, with the 96 original orders kept on their reserved lots.
3. Read **Conditional date limits for the second shipment**. With expiry fixed at **2027-01-08**, arrival can be as late as **2026-12-17**. With arrival fixed at **2026-12-13**, the lot needs an expiry of **2027-01-08** or later. Keep the other date and the quantity shown for each check. A change to both dates needs a new rehearsal.
4. Change the second expiry to **2027-01-07** and try again. The same group is short 2 or 3 units of PART004. The result shows that **2027-01-08** is the earliest expiry that completes the group with the same arrivals and quantities. Keep the basket on hold and verify both physical lots.
5. Save **Download two-receipt rehearsal proof** from both runs. Using the original SCO export from `review_start --snapshot-out`, run `python3 -m scripts.verify_joint_receipt SHORT.json --snapshot STOCK.json --completing-receipt COMPLETE.json`. Replace the names with your files. The replay checks both results and verifies that only the second expiry changed. To compare the second shipment to a captured order response too, pass `--native-order ORDER.json`, saved from `/api/inbound-recovery?order_id=…`.

Use **Download shift handoff (.txt)** to pass on the two assumptions, shortage dates, and physical checks. Keep the basket on hold in either case. The handoff includes the fingerprint of its JSON receipt, which remains the file for replay.

## Try a different order

Return to the queue and search for `0543916a`. Open the same supplier and simulation flow. With the four-unit minimum receipt, the proposed priority is blocked because FEFO completes 98 baskets under the same assumptions. The screen keeps the original plan. Changing the assumed quantity can change this result.

Each simulation starts independently. The shipment's ETA and announced quantity come from SCO. Receipt, accepted quantity and expiry in a rehearsal are hypothetical. The at-risk count is a stock measure. Values cannot be added across these scenarios.


## Optional guarded allocation

Start a separate local rehearsal from this checkout and save its stock under a new filename.

```sh
python3 -m scripts.review_start --open-browser --guarded-capacity \
  --snapshot-out guarded-snapshot.json
```

Follow the guided case `50e1fd5c` through **Inspect alternative**. Then find `02a33955` and open its alternative. For each order, RushProof and FEFO use the same hypothetical lot, quantity and dates against the same SCO stock snapshot. Both plans keep the 96 existing reservations. Keep each basket on hold until receiving verifies the physical lot, quantity and expiry.

| Order | RushProof complete orders | FEFO complete orders | Fewer units at risk |
| --- | ---: | ---: | ---: |
| `50e1fd5c` | 133 | 126 | 51 |
| `02a33955` | 148 | 140 | 11 |

With this rehearsal still running, pass its printed loopback URL to the checker from a second terminal.

```sh
python3 -m scripts.check_judge_demo http://127.0.0.1:8762 --guarded-capacity \
  --build-identity --stock-snapshot guarded-snapshot.json --native-kpi --joint-receipt
```

Choose **Download this scenario's proof** next to each alternative's result. Save the two downloads as `guarded-50e1fd5c.json` and `guarded-02a33955.json` in the source folder. Keep them with the stock exported from this launch.

```sh
python3 -m scripts.verify_recovery_receipt guarded-50e1fd5c.json --snapshot guarded-snapshot.json
python3 -m scripts.verify_recovery_receipt guarded-02a33955.json --snapshot guarded-snapshot.json
```

Both replays report `"snapshot_replayed": true`. Keep any standard-run receipts with the snapshot from that run.

## Check a purchase with two follow-up actions

**25 December projection.** Assume no new receipts after 11 December. For PART003, trace the 186 units linked to a shipment and ask supplier SUP-0005 to check the link for the other 114. A missing link alone is no reason to order another 300 units.

This optional check uses Python 3.10+ in the source checkout. Replace the path with the [official dataset folder](https://github.com/isc-chlangle/sc-developer-contest-setup/tree/90f15b90705043aab2cd79092db925acc3604a62/dataset). The command checks five CSV files offline.

```sh
python3 -m tools.purchase_followup --dataset "/path/to/dataset" --as-of 2026-12-25 --order 02f10989-fe6a-4834-9bd4-5f27ebf747d4 --brief
```

Read **Trace** and **Reconcile**. The last line identifies the full JSON for this purchase. Remove only `--brief` to reproduce that JSON. Its SHA-256 covers the exact UTF-8 output with LF line endings, including the final newline. A text editor or shell that rewrites line endings can change the hash.

Remove both `--brief` and the `--order` filter to see 138 incomplete purchases. The 50 needing both actions count once each. With the unfiltered command, change the date to `2026-12-11` for the 32 incomplete purchases due by the snapshot date. This example is due on 15 December, so it falls outside that earlier view. Neither view adds stock.

<details>
<summary>Compare the purchase quantity with the receiving plan</summary>

In the example command, replace the order ID with `a36c54a0-c2d9-46e8-a04c-f40aa2cddf27`. Trace 390 PART007 units in the projection. Check the separate 240 PART006 units with SUP-0006.

On the Monday panel, open **More** and **Check receiving for all orders**. Select shipment `36e86923-ca13-47e2-ae82-f5d4acee8d44`. The conditional plan needs at least **96** of those 390 PART007 units with expiry on or after 16 February 2027. Verify expiry at receiving. Neither number confirms a delivery.

</details>

## Check the demo setup

With the local reviewer still running, open a second terminal in the checkout. Pass the printed loopback URL to the checker.

```sh
python3 -m scripts.check_judge_demo http://127.0.0.1:8762 --coverage-repair --joint-receipt
```

The checker exercises the documented orders, the native lot lookups, the coverage gain, the editable receipt, the dispatch trade-off, both two-receipt outcomes, the hold controls and the receipt fingerprints. Use the URL printed by the launcher if it selected a different port.

To verify that a hosted link serves the same candidate you have locally, add `--build-identity` from that candidate's source checkout. In the local rehearsal, launch with `--snapshot-out reviewer-stock.json` to save a normalized SCO export at a new path. Then run:

```sh
python3 -m scripts.check_judge_demo http://127.0.0.1:8762 \
  --build-identity --stock-snapshot reviewer-stock.json --native-kpi --coverage-repair
```

The identity check compares the startup source fingerprint with the local source, fetches the actual site assets, and ties the queue and two live receipt rehearsals to the same stock fingerprint for the ready and held outcomes. Supply the export for an independent stock comparison. Use `--source-root PATH` to compare a separate unpacked candidate. The footer link shows the startup fingerprint and asset hashes. The fingerprints describe the selected content and do not authenticate the host.

### Verify a released HTTPS endpoint

From a separate network, run this command in the checkout of the hosted candidate. Replace the example URL with the hosted HTTPS link and supply the stock export from that launch.

```sh
python3 -m scripts.check_judge_demo https://demo.example.org/ \
  --build-identity --stock-snapshot reviewer-stock.json --require-no-store \
  --contextual --native-kpi --coverage-repair --additional-coverage \
  --editable-receipt --joint-receipt --humidity-advisory
```

This checks the public TLS certificate with system trust, compares the served assets and startup stock with the candidate, and verifies the three contest workflows. Keep the JSON report and the stock export from the same launch. `--ca-file PATH` is available for private rehearsals with a local test authority.

### Optional offline replay of a short delivery

What if the December 13 shipment contains 429 of the 430 planned PART001 units? In the full receiving simulation, the January 25 basket `f528eaa3` loses coverage. Check whether 28 of the 260 units announced for December 12 qualify instead of 27. This restores 389 of 389 under both policies **only under the simulated receiving assumptions**. Arrival and expiry remain unconfirmed. Each run uses the same FEFO rule within its policy. This is separate from the guided case.

Use the December 11 startup snapshot and the official CSV directory from setup. Run from the source folder.

```sh
python3 -m tools.receiving_shortfall --snapshot snapshot.json --dataset PATH_TO_DATASET
```

Check the lot labels before acting. If all 28 share an expiry, the earliest that works is January 5, 2027 under strict (>21 days) or January 4 under inclusive (≥21 days). One day earlier leaves only 381 baskets covered. If the original 27 retain the assumed February 16 expiry, a separate extra unit can expire as early as January 3 or January 2, respectively. FEFO uses that unit early and preserves longer-dated stock for later baskets.

#### Has picking started?

Replay the same shortage from December 11. Keep the original 27 units at their assumed February 16 expiry and test a separate extra unit available on December 12.

```sh
python3 -m tools.pick_lock --snapshot snapshot.json --dataset PATH_TO_DATASET
```

| What is fixed? | Earliest expiry, strict | Earliest expiry, inclusive | Existing baskets whose lot assignments change |
|---|---|---|---|
| Before picking, full FEFO replay | Jan 3, 2027 | Jan 2, 2027 | 7 |
| Before picking, one exchange | Jan 3, 2027 | Jan 2, 2027 | 1 |
| Keep all 388 allocations fixed | Feb 16, 2027 | Feb 15, 2027 | 0 |

Each row covers all 389 at its own threshold. With the same short-dated extra unit, the first two cover 389 and the locked plan covers 388.

Check `one_swap.changes`. Basket `0832d2ad` uses the extra unit on December 12 and gives up one longer-dated unit. Basket `f528eaa3` can then use that unit on January 25 along with its other three components. All 387 other assignments stay intact. This is a historical simulation. Never reopen a picked or shipped basket on this evidence. Confirm the actual receiving time and expiry first.
