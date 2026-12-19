# RushProof · Sam's Monday in SCO

Sam runs CrunchCo's gift-basket warehouse. On a December Monday he has five minutes at the morning huddle, a phone in his hand, and no time to read. RushProof gives him four things to do and one decision to make, and each one lives in InterSystems Supply Chain Orchestrator (SCO).

**[Try it, no login](https://holiday-rush.78-17-93-244.sslip.io/judge/?v=b0b6a5e30106#sams-monday)** · [Video](https://youtu.be/sN6hGfBTZEA) · [Install with Docker](#start-rushproof)

| Sam asks | RushProof answers | In SCO |
| --- | --- | --- |
| Who do I call first? | **Prairie Crunch Snacks.** 153 of 267 deliveries on time, and their 117 candy canes decide the shortage. Ask for the label date. | Business KPI on a supplier cube |
| Which lot do I pack? | **Switch gingerbread to lot 258f96f8 on Dec 14.** Lots with 21 days left or less never ship. | REST API on SCO inventory |
| Will damp air hurt the cookies? | **Read the indoor sensor.** Outdoor humidity held at 80% or more for an hour. | Issue from a weather feed |
| How is the warehouse doing? | **One screen:** 994 of 1,667 deliveries on time, one open weather alert. | IRIS BI dashboard |
| Stock is short. What ships? | **Pack 131 orders instead of 126 by Jan 25.** Due by Dec 20 that is 71 against 72, because three earlier orders wait: Evergreen Grocers (Dec 17), Snowcap Outfitters (Dec 18), Main Street Market (Dec 19). Sam picks one option and SCO closes the issue in his name. | Issue analysis with two action scenarios |

**What is technically interesting**

- The short-stock choice is a real SCO issue. A custom issue-analysis process writes two action scenarios, and Sam's choice closes the issue with his name and the option he picked.
- Every number above is recounted from the SCO snapshot and the official CSVs by an independent check. If anything differs, RushProof stops and says why.
- One-click install: a setup page shows each step and its real state, and the issue opens by itself when setup finishes.

Nothing is shipped or reserved. The candy-cane expiry (Jan 13) is a simulation input until Sam reads the label.

Every judge sees the same Monday. The cards are built for the Monday after the snapshot date (Monday, Dec 14), so the numbers match SCO on whatever day you open the demo.


## Start RushProof

[**Open demo (no login)**](https://holiday-rush.78-17-93-244.sslip.io/judge/?v=b0b6a5e30106#sams-monday)

[See the three steps](#verify-the-result-in-three-steps).

**Use the source that comes with this guide.** Extract the ZIP into a new folder (Windows Explorer → **Extract All**). Open the folder containing `compose.yaml` and `scripts/verify_paired_units.py`. Start Docker with Compose v2.

**Missing the verifier?** Stop here. Use the source archive for the same release as this guide before checking the paired plan. The Dec 7, 2026 ZIP (v1.1.0) runs the original plan only.

| System | Start |
| --- | --- |
| macOS | Double-click **Start Holiday Rush.command**. |
| Windows 11 | Double-click **Start Holiday Rush.cmd** with Docker Desktop in Linux container mode. The same setup page opens in your default browser. For the WSL 2 backend, the Linux guest must expose the x86-64 CPU features required by SCO, including AVX and AVX2. |
| Ubuntu Desktop | In Files, right-click **Start Holiday Rush.sh** and choose **Run as a Program**. |
| Ubuntu Server or SSH | Run `sh scripts/compose_start.sh` from the project folder. |

If Ubuntu Files hides **Run as a Program**, open the shortcut’s **Properties**, turn on **Executable as Program**, then open the menu again.

The launcher checks Docker, local port **8762**, and free space visible to the Docker engine before the SCO build. Leave at least **11 GiB** there and connect to the internet for the first build. The download and verification can take several minutes. Keep the launcher open until it opens the [Monday morning panel](http://127.0.0.1:8762/monday.html) or displays the setup error.

On macOS and on an Ubuntu desktop, the launcher also opens a setup page in your browser. It follows five steps: check Docker, port and space; download and prepare the SCO image; start SCO; load the official data and run the checks; verify the Monday panel. Each step shows its real state and elapsed time, without an estimated percentage. On Ubuntu Desktop, this page opens the verified panel in the same tab when setup finishes. If a step fails, the page names the problem and what to do, and **Show the setup log** opens the Docker output, which stays on your computer. Press Enter in the launcher window to try again. Without a desktop, for example over SSH, the same steps print in the terminal.

If your system blocks the shortcut, open a terminal in the extracted folder and run `docker compose up --build`. Open the address after **Reviewer demo at** to start the guided case. The launcher opens the Monday panel instead. Stop the demo from the same folder with `docker compose down`, or stop the **rushproof-is50** project in Docker Desktop.

**After the Monday panel opens on this computer** (port 8762), try these checks in English.

- [Supplier on-time KPI for the guided order](http://127.0.0.1:8762/suppliers.html?order_id=50e1fd5c-cc22-4c90-be89-cb95d2ae6820) → **Supplier performance and delivery history** → **History** in the **Prairie Crunch Snacks** row (153 of 267 on time).
- [Next eligible lot](http://127.0.0.1:8762/docs) → switch from Dec 13 to Dec 14. Nothing is reserved.
- [Outdoor humidity](http://127.0.0.1:8762/humidity.html) → **Show evidence**. Setup recorded this historical advisory in local SCO.
- [Dashboard receipt (JSON)](http://127.0.0.1:8762/api/warehouse-dashboard-proof) → look for `"verified": true` for supplier timing and weather alerts. [Opening the dashboard](docs/native-warehouse-dashboard.md#open-it) requires separate IRIS portal access.

## Monday morning panel

**389 open orders analyzed (787 physical baskets total), each with a verified decision** on the pinned InterSystems Supply Chain Orchestrator (SCO) snapshot. Of these orders, **95** can be completed with eligible stock already in the warehouse.

In the original guided plan, with the same simulated receipt, RushProof completes **131 orders vs 126 with FEFO**, keeps **96 orders from the initial plan covered**, and leaves **22 fewer component units at risk**. [Reproduce the comparison](docs/judge-walkthrough.md#verify-a-coverage-gain-under-the-same-receipt). [Original plan · 76 s with English captions](https://youtu.be/sN6hGfBTZEA).

The simulation projects **366 of 389** orders on time with **60 days** of shelf life on arrival and **389 of 389** orders with **66 days**. The 66-day scenario assumes the announced shipments arrive on the expected date, in the announced quantities, with that shelf life. Decisions stay in simulation until receiving verifies the physical stock.

![Short replay of the Monday panel, basket waterfall, and shelf-life simulation](docs/monday-panel.gif)

The clip shows a replay of the captured SCO data.

[Walkthrough screenshots and captions in English, Português, Español and 简体中文](docs/project-gallery.md)

Developer Community articles: [English](https://community.intersystems.com/post/can-single-receipt-recover-more-holiday-orders-sco) · [Português](https://pt.community.intersystems.com/post/o-lote-chega-tempo-cesta-j%C3%A1-pode-sair).

[One-click acceptance protocol and status](docs/one-click-acceptance.md)

## Warehouse humidity

**Check the indoor sensor.** The historical alert comes from outdoor readings at [NOAA/NWS station KMDT](https://api.weather.gov/stations/KMDT). They cannot identify a damp zone. The alert changes no stock.

**Why the alert?** On Nov 29, 2026, six readings met the 80% threshold over a full hour. The longest gap was 26 minutes. A gap over 45 minutes breaks the sequence. The weather and stock snapshots have different dates.

| Nov 29 UTC | Outdoor humidity |
|---|---:|
| 07:56 | 81.58% |
| 08:15 | 80.38% |
| 08:20 | 86.39% |
| 08:25 | 86.39% |
| 08:30 | 86.39% |
| 08:56 | 88.92% |

[Check the source and SHA-256](sco/weather/provenance.json) · [20 archived readings](sco/weather/kmdt-historical-local-replay.json) · [NWS data terms](https://www.weather.gov/index.php/disclaimer)

**In Docker** · [Open Warehouse humidity](http://127.0.0.1:8762/humidity.html) → **Show evidence**. For this snapshot, check **1 open alert** for **LOC-WARE-001**.

1. Match the ID in the [saved alert](http://127.0.0.1:8762/api/humidity-advisory) with the screen. Expect `IS50-HUMIDITY-dff6bb24d097206e5697c7`.
2. Check the same warehouse and count under `open_weather_advisories` in the [dashboard receipt](http://127.0.0.1:8762/api/warehouse-dashboard-proof). Both links replay setup checks. [Verify in IRIS](docs/native-warehouse-dashboard.md).

**Trace the alert** · Python checks the archived readings. [The adapter](scripts/native_humidity_advisory.py) sends a new [external issue](https://docs.intersystems.com/supplychain20261/csp/docbook/DocBook.UI.Page.cls?KEY=SCINTRO_issuemgmt) through the SCO Data API, checks the stored issue twice with SQL and reconciles the Business KPI. Raw readings stay in the file.

## Dashboard receipt

After setup, [open the warehouse checks](http://127.0.0.1:8762/api/warehouse-dashboard-proof). Look for `"verified": true`. This setup receipt compares the IRIS BI pivots with SQL and the SCO KPIs. [Open the visual dashboard](docs/native-warehouse-dashboard.md#open-it) separately in the IRIS portal or Workbench.

## Reviewer walkthrough

1. From the Monday panel, choose **Guided case** (**Guided** on mobile) in the navigation, then **Start guided case**. Read why order `50e1fd5c` is on hold. **Open guided case** under **What to do today** follows the day’s priority order, which can differ. Choose **Next: incoming stock** (or **View incoming stock** if the lot check needs a retry), then **Next: test the receipt**.
2. Choose **Inspect alternative** near the top. In this simulation, the original plan covers **131** orders against **126** for FEFO. It protects **96** orders, keeps **121** FEFO promises and leaves **22** fewer units at risk. The paired replay keeps **123** and leaves **48** fewer units at risk. **Dispatch impact** shows **10** orders covered only by RushProof and **5** only by FEFO. The earliest exclusive promise is in the FEFO plan. Keep the basket on hold until receiving checks the lot, quantity and expiry.
3. After **Inspect alternative**, choose **Download this scenario's proof** below the result heading. With a keyboard, press Tab once from the heading, then Enter. Save the file as `receipt.json` in the RushProof folder. You can replay it in the running Docker demo from that folder.

   ```sh
   docker compose cp receipt.json rushproof:/tmp/rushproof-receipt.json
   docker compose exec -T -w /opt/rushproof rushproof python3 -m scripts.verify_recovery_receipt /tmp/rushproof-receipt.json --snapshot /proof/runtime/snapshot.json
   ```

   The replay uses the stock from the running demo and prints `"snapshot_replayed": true` with both totals and the protected count.

The counts describe one plan over the dated 389-order snapshot with a specific simulated receipt. See [two more orders and three controls](docs/judge-walkthrough.md#verify-a-coverage-gain-under-the-same-receipt) to compare the same-input FEFO results and verify when the original plan stays in place.

[No incoming shipment? Compare promises for 146 orders offline.](docs/no-shipment.md)

### Try another receipt

In the guided case (order `50e1fd5c`), choose **Test your own receipt** beside the purchase lead. Enter **58 units**. Set arrival to **2026-12-11** and assumed expiry to **2027-01-13**. Choose **Run receipt simulation**. This receipt yields **128** complete orders against **122** with FEFO. Use **Download simulation proof** in the editable form. **Download alternative proof** belongs to a separate plan. Under **Ingredient shortages by deadline**, choose **Test two receipts together** to test one-day expiry changes. The [walkthrough](docs/judge-walkthrough.md#rehearse-two-receipts-together) gives the inputs and both results.

Use **Show why** on the decision screen to open **Evidence**, **Lot check**, or **Compare with AI**. Open **AI help** for a short explanation, the suggested next step, and actions you can choose. The modal prepares one audio player. Press Play when you want to hear it. On reopen, the tab can reuse the last online recording for two minutes if the case, step, language, voice, and guidance still match. If the server cannot prepare an audio file, the modal offers a compatible device voice when available and keeps the guidance visible.

The Docker-only quick start uses the fixed rule and device speech where available. For the advanced reviewer launcher, the demo operator can enable OpenAI voices by installing the optional `websocket-client` package for the launcher’s Python and setting `SCO_SUMMARY_OPENAI_API_KEY` in its environment. Opening **AI help** requests audio in Cedar by default when the service is configured. Only the short guidance text is sent for speech generation. The launcher can fall back to its installed macOS or eSpeak NG voices. To start with a different basket, choose **Find an order** and search by order ID or blocking cause without leaving triage. Set `SCO_TRIAGE_OPENAI_API_KEY` on the server to enable online suggestions at the basket decision and in **Compare with AI**. RushProof validates the action and cited evidence against the verified case and keeps the fixed rule available. The incoming-stock step gets its suggested action from the recorded shipment checks.

Each demo process allows up to 16 GPT voice attempts, including failed provider attempts. Local playback has a separate path. When starting `scripts.serve_triage` directly, set `--voice-budget` to adjust the limit or use `--voice-budget 0` to disable GPT voice.

**Run live AI check** is available under the evidence when configured by the demo operator. The browser never asks visitors for a key.

The demo reads stock in a private, dated SCO snapshot. The browser never receives an IRIS or model credential. The local launcher binds to loopback. Lot requests are limited to cases in the loaded snapshot, including the two reviewer examples. These are read-only decisions.

**Read the basket decision file.** In **Show why → Evidence**, choose
**Download decision evidence**. The basket stays on hold. Read
`operator_guidance` first. The original `decision` describes the saved snapshot.

| `plan_action` | What to do |
| --- | --- |
| `rebuild_pick_plan` | Stock changed. Rebuild the plan from current SCO stock, even if a later check failed. |
| `follow_snapshot` | Use the saved recommendation for review only. Retry any failed check. |
| `manual_review` | Review the basket manually because the saved action is unknown. |

`lot_check` describes the latest query. `received` means SCO answered.
Physical delivery and expiry still require confirmation. During a pending or
failed retry, `last_verified` marks the earlier observation. Save each file
separately to keep a history.

Keep the snapshot and scenario fingerprints with the
receipt to compare repeated runs. They identify the data, and are not
signatures or proof of who issued a receipt. Recompute the SHA-256 over the
compact, sorted-key JSON as produced by Python's `json.dumps` with
`sort_keys=True, separators=(",", ":")`, then encode as UTF-8. Omit the
top-level `source` from the normalized planning snapshot, and omit `sha256`
from the scenario retrieved from `/api/scenarios` or `/api/order-case`. An older catalog may omit a
fingerprint.

### Optional guarded allocation

For an opt-in rehearsal on the pinned SCO snapshot, the guided case completes **133** orders against **126** with FEFO and leaves **51** fewer units at risk. Order `02a33955` completes **148** against **140** with FEFO and leaves **11** fewer units at risk. In each comparison, both plans use the same hypothetical receipt and protect the same **96** orders in simulation. Keep the basket on hold until receiving checks the physical lot, quantity and expiry. [Run, check and replay the optional rehearsal](docs/judge-walkthrough.md#optional-guarded-allocation).

## Rehearse dispatch recovery

From the reviewer demo, open **Explore tools**, then select **Recovery examples**. The queue exposes four rehearsals derived from the pinned SCO inventory. Select one to see feasibility, the protected orders and the result against FEFO with the same input. The added lot in a receipt case is hypothetical. Both plans get the same supply, and hashes describe the scenario and decisions. This app makes no change to warehouse stock.

From the Monday panel, open **More** and choose **Check receiving for all orders** to inspect a conditional plan for the entire dated snapshot. The published shipment records provide quantities and expected arrival dates. Their lot expiry dates still need confirmation. Choose a shipment to compare the order count if it is removed and see which replacement shipments could restore coverage. Each line shows the quantity and minimum expiry to check physically at receiving. The downloadable JSON binds the comparison to the dated stock fingerprint.

**Separate PART001 simulation in this source version.** Below the 389-order plan, open **Example: who relies on new stock?**, then **What if only 6 of the 7 units arrive, or none?** Under **Compare one deferral**, select **Download the 6 and 7 unit simulation proof (JSON)**. This file covers both choices under an assumed expiry. It records no physical receipt or live SCO run. The public paired-plan receipt and the v1.1.0 installer are separate.

Optional offline check with Python 3.10+ from this source folder (replace the filename with the path to your download):

```sh
python3 scripts/verify_arrival_example.py rushproof-part001-simulation-175d7d9b1286.json
```

Exit 0 verifies the exact file pinned in this version. To independently recalculate the example, set `IS50_DATASET` to the contest CSV folder and run `python3 -m unittest tests.test_arrival_example`.

For **Example: how many lot swaps if PART004 arrives?**, [rebuild the two-shipment comparison](docs/proof-contract.md#check-the-two-shipment-example) using the existing local setup. The result shows which deadlines are missed and how many planned orders change lots.

From **Explore tools**, select **Public cases** to repeat the comparison on recorded purchases with simulated stock and receipt conditions. Choose a tested day or the full sample, then compare the timely, expiry-cutoff and late-arrival replays under the same assumptions. **Sources and method** states the source, license and stock policy. The comparison download contains daily counts, provenance and the evidence digest. Reconcile the downloaded counts and verify the digest with `python3 -m rushproof.public_case_audit <comparison.json>`. Engel, Gaol, Kurniawan & Budiharto, [Anonymous Transactional Dataset v2](https://data.mendeley.com/datasets/kcgf45y24m/2). Dingdong-Inc, [FreshRetailNet-50K](https://huggingface.co/datasets/Dingdong-Inc/FreshRetailNet-50K). Both use [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

Copy the browser address after selecting a store-day and receipt condition to reopen the same comparison. On the demo host, `/public-cases.html?day=SHOP001-2025-07-01&condition=expiry_boundary` opens one shelf-life cutoff replay.

To reproduce the public-case comparison from raw purchases, download `Transactions.csv` from Anonymous Transactional Dataset v2. Run the following command from the source folder with SciPy available in that Python environment. The optional replay rebuilds each day's simulated stock from its prior purchases, checks the allocation and proves the coverage ceiling with exact rational arithmetic. The regular demo uses the bundled comparison and requires no SciPy installation.

```sh
python3 -m scripts.replay_public_cases "/path/to/Transactions.csv"
```

From a specific order's supplier view, choose **Simulate inbound recovery for this order** when a shipment in the snapshot can cover the single-item shortage. Compare the minimum simulated quantity with arrival after dispatch, expiry on the cutoff, and no receipt. When two quantities are available, **Compare receipt quantities** shows the minimum and announced total for the same shipment. Each card shows the resulting plan and its FEFO comparison. Select **Inspect minimum** or **Inspect announced total** to open its details and download the corresponding receipt. Each simulation protects the same 96 complete orders in this snapshot. The shipment ETA and announced units come from SCO. The assumed arrival, quantity available and expiry are simulation inputs. The downloadable record keeps them with the order and the result. Save the scenario download as `receipt.json` to verify its content fingerprints with `python3 -m scripts.verify_recovery_receipt receipt.json`. Add `--snapshot snapshot.json` with the stock from that run to replay the simulation. The fingerprints can detect edits and do not authenticate the sender.

If a scenario remains blocked, the final plan shown preserves the original coverage. The same-input FEFO total can differ because it considers the same hypothetical receipt. The technical proof exposes which previously uncovered orders each plan would cover. When the announced quantity's first allocation blocks, the demo may show a verified alternative under the same hypothetical receipt. It keeps each protected lot reservation, covers the target and either serves more complete orders than FEFO or reduces the units at risk when coverage ties.

## Review inbound supplier evidence

After setup, [open the guided order’s suppliers](http://127.0.0.1:8762/suppliers.html?order_id=50e1fd5c-cc22-4c90-be89-cb95d2ae6820). Expand **Supplier performance and delivery history**, then select **History** in the **Prairie Crunch Snacks** row (153 of 267 on time). Compare promised and actual delivery dates. These past deliveries cannot confirm the incoming shipment. An overdue shipment still in transit is excluded from the completed-delivery rate.

The blocked order queue shows 24 results at a time. Search and cause filters cover the full queue. **Show more orders** adds the next set, and returning from an order restores the visible results and focus.

For a single-item shortage, open **Next: incoming stock** and expand **More shipment details**, or choose **Suppliers** in its queue row to inspect shipped purchase-order lines. The list uses ETA from the dated SCO snapshot and shows the shipment, purchase order and supplier together. Ask the supplier to confirm the arriving lot and expiry. ETA alone provides no allocatable stock.

On-time delivery compares each completed shipment with its committed calendar date. Open overdue shipments remain visible in exclusions. The standard SCO review install builds the `IS50SupplierDelivery` analytics cube for the official warehouse and snapshot. The cube links supply shipments to purchase orders, and the `RushProofSupplierPunctuality` Business KPI returns counts for the warehouse and each supplier. The app verifies those counts against a separate shipment query before it marks the figures as verified. Supplier names are display labels from the pinned official dataset. The history shows up to five late arrivals per supplier, with verified purchase order IDs.

## Initial recovery study

Recover complete holiday basket orders from warehouse inventory in InterSystems Supply Chain Orchestrator. Compare an exact 12-order recovery window against eligible FEFO with atomic allocation by order. The proof preserves prior pick allocations, reschedules the selected window and checks that the gain persists when later orders return to FEFO.

In the pinned CrunchCo snapshot, the candidate with a one-displacement cap fulfills 7 complete orders versus 6 under eligible FEFO in the recovery window. Two orders gain coverage and one loses it. The independent oracle verifies both objectives under the same cap.

| 389-order horizon replay | Complete orders | Units remaining at risk |
| --- | ---: | ---: |
| Eligible FEFO by promise date and order ID | 95 | 116,461 |
| Eligible FEFO, breaking same-day ties by lower bottleneck usage | 96 | 116,453 |
| Optimized window with one displacement, then FEFO | 96 | 116,440 |

The uncapped window displaces three orders for a further 15-unit reduction in the expiry-risk proxy. No dispatch or physical spoilage was measured.

## Technology Bonus Table

| Bonus Title | Proof | Added |
| --- | --- | :---: |
| Build Your Own Dataset | [Christmas Eve inventory](sco/christmas-eve.md) · Six synthetic lots in SCO. Two dispatch dates make the same lot pass at 22 days and fail at 21. | + |
| Business Intelligence Visualization | [Power BI Desktop](bi/RushProof.pbix) · [Six dates from the saved run](bi/changes.md) · [Three views](bi/RushProof.gif) · [SCO check](bi/refresh-check.json) · [Guide](bi/README.md). In the offline report, filter Dec 17 to find 5dd8951b (12 vs 13 FEFO). Paired plan keeps 123 FEFO orders. Original video keeps 121. | + |
| Embedded Python | [Run the next lot check in IRIS](sco/christmas-eve.md) · Compare the Python decision with the native selector in the same SC namespace. | + |
| Docker Container Usage | [Compose](compose.yaml) · [Dockerfile](Dockerfile). Run `docker compose up --build` in the project folder. Open the address after **Reviewer demo at**. If you used the launcher, choose **Guided case** (**Guided** on mobile) in the Monday panel navigation. Select **Start guided case** to see why order `50e1fd5c` is on hold. | + |
| IPM Package Deployment |  |  |
| Online Demo | [Open Sam’s case](https://holiday-rush.78-17-93-244.sslip.io/judge/?v=b0b6a5e30106#native-proof) · No login. Review the saved SCO results. Under **Three promises left out**, choose **Download plan receipt** or **Inspect orders**. Use Docker for native SCO. | + |
| Implement an InterSystems Community Idea | [DPI-I-767](https://ideas.intersystems.com/ideas/DPI-I-767) · Docker only. [Compare two dispatch dates](#reviewer-demo-with-native-lot-lookup). After Compose reports ready, open `http://127.0.0.1:8762/docs`. On Dec 14 the first lot fails Strict at exactly 21 days. Its replacement has 31 days left. | + |
| Find a Bug in Supply Chain Orchestrator | [sco-bug-reports #100](https://github.com/intersystems-community/sco-bug-reports/issues/100) · `closeissue` answers HTTP 500 `<UNDEFINED> statusCode` for API-role users while an analysis runs (an admin gets the intended 400). Found while closing Sam's short-stock issue; RushProof reads the issue back instead of trusting the status code. | + |
| Complete the Survey | [Contest survey](https://forms.cloud.microsoft/r/AGuRKF5Jpn) · Completed on Dec 17, 2026. | + |
| First Article on Developer Community | [Can a single receipt recover more holiday orders in SCO?](https://community.intersystems.com/post/can-single-receipt-recover-more-holiday-orders-sco) | + |
| Second Article on Developer Community | [O lote chega a tempo. A cesta já pode sair?](https://pt.community.intersystems.com/post/o-lote-chega-tempo-cesta-j%C3%A1-pode-sair) | + |
| Video | [Sam’s Monday shift, 76 s](https://youtu.be/sN6hGfBTZEA) · Original plan, 121 FEFO promises kept, 22 fewer units at risk. [Paired tour, 66 s](https://youtu.be/5Daqf0q-K04) · 123 kept, 48 fewer. Both show 131 orders vs 126 FEFO under Strict. “Baskets” in the narration means orders. [Captions in four languages](docs/project-gallery.md#paired-tour) | + |

## Christmas Eve in SCO
Run these optional checks only in the disposable contest container after startup. Leave real inventory alone. No external services are needed. See [the synthetic inventory and lot decision](sco/christmas-eve.md).

## Reproduce

Run from the repository root with Python 3.10+ and Docker. The Docker host needs enough space for the official SCO image. The bundled operator review runs as a static HTML file. Start with the synthetic check to verify the tools locally.

```sh
python3 -m unittest discover -s tests -q
python3 -m rushproof tests/fixtures/recovery.json --output recovery-report.json
python3 operator/render.py --report recovery-report.json --out recovery-operator.html
```

### Native SCO run

Use a new, dedicated container. These commands leave the container disconnected from external networks and require no published ports. If you use a remote Docker context, set the Docker CLI context before running and pass the same name to the extraction command.

```sh
docker run -d --name is50-sco-proof \
  --label org.odin.workspace=intersystems-50 \
  --network none --cpus 1.5 --memory 2g --pids-limit 384 \
  containers.intersystems.com/intersystems/supplychainorchestrator-community@sha256:b3f81d4a530251b9ed937125599b5f9c1fbde8f9b965b1a9f2098ec1febf6197

docker inspect --format '{{.State.Health.Status}}' is50-sco-proof
```

When the health status is `healthy`, load the published snapshot into this empty instance. The importer refuses nonempty target tables.

```sh
git clone https://github.com/isc-chlangle/sc-developer-contest-setup.git contest-data
git -C contest-data checkout --detach 90f15b90705043aab2cd79092db925acc3604a62
python3 scripts/load_crunchco.py contest-data/dataset > load-crunchco.os
docker exec -i is50-sco-proof iris session IRIS -U SC < load-crunchco.os > seed.log
grep '^IS50_IMPORT_OK$' seed.log
```

Read and compare the native snapshot. Supply availability comes from the seeded on-hand stock, with the snapshot date set to December 11, 2026. The recovery wave uses six orders before the first FEFO rejection and includes the first rejection. Replay later orders with FEFO and the remaining stock.

```sh
python3 -m sco.terminal --docker-context default > snapshot.json
python3 -m scripts.first_shortage snapshot.json --orders 12 --look-back 6 \
  --max-displaced 1 --horizon-check horizon.json > recovery-window.json
python3 -m rushproof recovery-window.json --max-displaced 1 --output report.json
python3 -m rushproof.brief report.json --focus dispatch --output brief-report.json
python3 operator/render.py --report brief-report.json --out operator-view.html
```

Open `operator-view.html`, compare the plans and inspect allocation rows by order or lot ID. The order changes table identifies recovered and displaced orders and their remaining eligible component shortages. The report includes the source mode, selected cohort, allocation lines, oracle result and exclusions. Use `--look-back 0` to reproduce the window beginning at the first rejection. In that window both methods completed one order.

### Reviewer demo with native lot lookup

**Why switch PART004 lots with 77 units left?** After Compose is ready, open [the local API explorer](http://127.0.0.1:8762/docs). Change Dec 13 to **2026-12-14**. The first lot now has exactly 21 days left. Strict requires more than 21. Expand the JSON receipt for the full lot ID. The lookup reserves nothing.

Match the order and lot prefixes in this folder’s [paired simulation](judge-demo/receipts/paired-promises.json). It assumes the incoming PART001 lot expires Jan 13, 2027 (unconfirmed in SCO).

- **Dec 13** · Order `d83a06f7` uses **3 units** from lot `7c6c1fec` (22 days left, 93 in stock on Dec 11).
- **Dec 14** · Order `917afa56` uses **3 units** from lot `258f96f8` (31 days left, 50 in stock on Dec 11).

Through Dec 13 the plan uses 16 of 93 units from the first lot. On Dec 14, 6 orders use 14 units from the second lot. A different lot (`d205327a`, 70 units) already had just 21 days left on Dec 11. Strict excludes it from the start.

For [Community Idea DPI-I-767](https://ideas.intersystems.com/ideas/DPI-I-767), RushProof generates [OpenAPI](http://127.0.0.1:8762/docs/openapi.json) at startup from the [REST class](sco/iris/RushProof.LotREST.cls) and its annotated GET route. The local UI builds its choices from that document. The automatic explorer runs within the RushProof Compose application. Only two read-only examples can reach the private service through this explorer. The hosted replay has no access to it.

Each class in `sco/iris` that directly extends `%CSP.REST` and annotates a literal GET route with `/// @openapi` gets a [request preview](http://127.0.0.1:8762/docs/classes/RushProof.LotREST) at `/docs/classes/<class>` and a matching `/openapi.json` suffix on startup. Use the same UrlMap format and string query examples as the lot class. Rebuild and restart Compose after editing the source. New classes get a local request builder only. Automatic documentation never grants permission to execute a new route.

From the Monday panel, choose **Guided case** (**Guided** on mobile) → **Start guided case** → **Show why** → **Lot check**. Check the first eligible lot in stock. An expected shipment is not on hand.

`GET /is50/lot` on the private IRIS gateway accepts `sku`, `warehouse`, and ISO `as_of`, plus optional `ship_by` (defaults to `as_of`). It returns the first on-hand lot expiring strictly after `ship_by + 21 days`, with stable lot ID as a tie-breaker. It returns `no_eligible_lot` with null lot fields when the cutoff rules out every lot. Inventory or gateway errors surface as errors.

For a Dec 11 ship date, a lot expiring Jan 1 has exactly 21 days left and fails this strict check. Jan 2 clears the date rule. The Inclusive comparison in the replay does not change the API.

**Optional setup for a separate native run**

After the native run, keep the isolated container and `snapshot.json`. In the project root, set a locally generated password in the environment for the dedicated read-only IRIS service account. The install script requires an isolated container with no network or published ports. The reader role has database read access and a table-level `SELECT` grant for SCO inventory. The installer checks that grant and refuses a reader with broader inventory privileges before loading the endpoint. Use the same credential if you reinstall in an existing proof container.

```sh
read -s SCO_LOT_PASSWORD
export SCO_LOT_PASSWORD
python3 -m scripts.private_lot --docker-context default --install
python3 -m rushproof.triage snapshot.json --priority-sku PART001 --output triage-native.json
python3 -m scripts.build_triage_scenarios triage-native.json triage-scenarios.json
python3 -m scripts.serve_triage triage-scenarios.json \
  --lot-command "python3 -m scripts.private_lot --docker-context default"
```

Open `http://127.0.0.1:8762/`. The bundle works with fixed rules and an authenticated live SCO lookup. To opt in to model comparisons, configure `IS50_MODEL_COMMAND` on the demo server. It must read a request on stdin and emit one JSON object with an allowed `action_id` and its exact `evidence_ids`. Supply provider credentials through the demo server's secret store. `--live-budget` limits model calls for each demo process and defaults to 16. The prototype display shows live or fallback status and elapsed model time.

```sh
python3 -m unittest discover -s tests -q
python3 -m scripts.score_triage_ai --self-test
```

### AI-assisted review

Pass an already configured CLI that accepts a prompt on standard input and returns JSON. For example, with Claude Code already authenticated:

```sh
python3 -m rushproof.brief report.json --focus dispatch \
  --model-command "claude -p --model opus --tools '' --no-session-persistence" \
  --output brief-report.json
```

The model receives a small set of aggregate findings and selects two finding IDs. The operator sees evidence and actions generated from the validated comparison. Invalid model output falls back to a rules-based brief. The solver does not depend on the provider.

## Check the numbers yourself

### The full comparison


**Sam’s Monday in SCO** · Suppliers delivered 994 of 1,667 shipments on time. Switch PART004 lots on Dec 14. Check indoor humidity after the outdoor alert. The dashboard shows one open alert.

[Open the saved SCO run without signing in](https://holiday-rush.78-17-93-244.sslip.io/judge/?v=b0b6a5e30106#native-proof). The four checks open automatically. Scroll to **Three promises left out** for the shortfall by date. Choose **Inspect orders** to audit the plan.

[Compare orders when stock runs short](https://holiday-rush.78-17-93-244.sslip.io/judge/?v=b0b6a5e30106#paired-plan) · [Paired plan · 66 s](https://youtu.be/5Daqf0q-K04) · [Install with Docker](#start-rushproof)

**Would you switch plans if three early orders had to wait?** With the same stock and shipment, Strict (>21 days) fills **131 orders vs 126 FEFO** out of 389. Five more orders, but **three FEFO promises due Dec 17–19 drop out**. PART001 expiry on Jan 13, 2027 is assumed and unconfirmed. Keep FEFO and replan if those dates are firm. The paired plan keeps 123 of 126 FEFO orders. The 123 include all 96 orders protected in this simulation. Eight other orders enter. Check the label on arrival.

**Inclusive (≥21 days)** · 144 orders each. RushProof leaves five more component units at risk than FEFO under this rule.

**Sam’s shift · After Docker setup**

- [Supplier KPI](#review-inbound-supplier-evidence) tracks punctuality.
- [Next lot API](#reviewer-demo-with-native-lot-lookup) skips ≤21 days at dispatch (defaults to as-of).
- [High outdoor humidity](#warehouse-humidity) prompts an indoor sensor check. SCO records the alert.
- [Warehouse dashboard](#dashboard-receipt) checks supplier timing and weather alerts.


## Verify the result in three steps

1. In **English**, keep **Strict** and the default 117 units. If **Compare paired plan · 131** is closed, open it.
2. Select **Check 3 FEFO promises left out**.
3. Open **What is missing for the three orders?** Match each order to its ship date and PART004 shortage.

**Can Sam switch plans?** If any of those dates is firm, keep FEFO until you replan. Keeping allocations fixed for all 131 orders leaves the three earlier orders short of **9 PART004 units** (3, 4 and 2 on Dec 17, 18 and 19). [Compare by ship date](bi/changes.md).

**One unit short?** [Check which order to hold with 74 instead of 75 units](docs/judge-online.md#replay-five-shipment-scenarios). See the shipment guide.

**Optional audit** · **Download the paired-plan receipt (JSON)** saves `rushproof-paired-promises.json`. **Verify published evidence** checks six file hashes (**6 of 6**). [Recount orders in Docker](docs/judge-online.md#recount-orders-and-physical-baskets-in-docker-this-source-version).

**RushProof vs FEFO under Strict** · Of the same 389 open orders, eight are covered only by the paired plan and three only by FEFO. The paired plan leaves 48 fewer component units at risk than FEFO.

The replay counts orders. In **physical baskets**, that’s **261 vs 251** with FEFO (**+10**) out of **787**. Nothing is dispatched. Confirm expiry in SCO before acting.

[Two earlier promises return](docs/judge-online.md#check-the-three-earlier-promises-before-choosing-131-orders) · Compared with the original plan, Dec 18 and 19 replace Dec 20 and 21. [Separate risk alternative](docs/judge-online.md#alternative-with-74-fewer-units-at-risk) · [Technical article](https://community.intersystems.com/post/same-131-baskets-two-more-fefo-promises-kept)

[Paired tour and captions](docs/project-gallery.md#paired-tour) · English, [Português](https://youtu.be/ZroGp7ZUj3A), [Español](https://youtu.be/fDvHow36a7E) and 简体中文. The recordings call orders “baskets”.

### Local guided case · Original plan

[Start RushProof](#start-rushproof) with Docker. In the Monday panel, choose **Guided case** (**Guided** on mobile) → **Start guided case**. Check incoming stock, test the receipt and choose **Inspect alternative** → **Download this scenario's proof**.

The **v1.1.0 ZIP** shows the original plan. It also covers **131 complete orders**, keeps **121/126 FEFO promises** and leaves **22 fewer component units at risk** than FEFO. Both plans keep the same 96 orders fixed in the simulation. Nothing is reserved in SCO.

**Why does Monday show 95?** With stock alone, Monday breaks same-day ties by order ID. The guided case prioritizes smaller PART001 requests on the same day. On Dec 17, the same two units cover two orders instead of one.

For the **paired plan (123/126)**, [start this version with Docker](#start-rushproof). Use that same folder to [check the downloaded receipt](docs/judge-online.md#check-the-file-you-downloaded).

**Recount the paired plan in Docker.** Use a running image built from a checkout that contains `scripts/verify_paired_units.py`. The v1.1.0 ZIP predates these optional proofs. From the project root, run this in a POSIX shell or Windows Command Prompt (`cmd.exe`). In PowerShell, open `cmd.exe` first for input redirection.

```sh
docker compose exec -T -w /opt/rushproof rushproof python3 -m scripts.verify_paired_units --paired - < judge-demo/receipts/paired-promises.json
```

The command reads the local SCO snapshot and official CSVs. Only the paired receipt enters through standard input. Expect **131 complete orders (261 baskets)** versus **126 (251)** with FEFO. The January 13 expiry is hypothetical. Confirm it in SCO before acting.

See [the expected checksum and troubleshooting](docs/judge-online.md#recount-orders-and-physical-baskets-in-docker-this-source-version).


## Proof scope

- An order must receive every BOM ingredient. Usable stock is available at the planned ship date and expires strictly after the ship date plus 21 days.
- The original dataset uses one warehouse. This run takes 400 open orders, keeps 389 eligible with an applicable ship date, and uses 119 positive dated lots out of 120 imported rows.
- This is a frozen-snapshot replay with fixed ship dates. It models on-hand inventory and excludes future inbound lots without a verified expiry.
- The exact candidate searches up to 14 orders at a time. The full queue result covers a single optimized wave followed by FEFO. It does not establish a full-horizon optimum.
- The configured cap permits one FEFO-covered order to lose its allocation inside the window. Use `--max-displaced 0` to require the candidate to retain all FEFO-covered orders in the window.

### Triage an open order

On the triage proof branch, run the same typed rules on a snapshot with a different
date and different lots before running the native snapshot.

```sh
python3 -m rushproof.triage tests/fixtures/triage.json --output triage-demo.json
python3 -m rushproof.triage snapshot.json --priority-sku PART001 --output triage-native.json
```

For each unfilled order, compare the original eligible stock with the eligible
stock left after the plan. A structural shortage stays infeasible even with
exclusive access to the snapshot's stock. An allocation conflict depends on the
current plan. The component row records the required units, validity cutoff,
units by eligibility bucket and the oldest eligible lot with units remaining.

## Advanced native rehearsal with Python

The native developer tools use Python 3.10 or newer and Docker. The default setup uses Git to download the public dataset. With a local dataset supplied through `--dataset`, Git is optional.

For the default local launch, check the engine with `docker --context default version` in the terminal you will use for setup. On Docker Desktop installations with a local `desktop-linux` context, use `docker --context desktop-linux version`. Look for a **Server** section. The plain `docker version` command reports the active context, which may point to a remote engine. If you plan to pass `--docker-context <name>` to the launcher, check that same context with `docker --context <name> version`. On Linux, if access to the Docker socket is denied, switch to an approved rootless context or ask your administrator for access. The launcher needs a Docker connection from your account and does not run `sudo` on the host.

On macOS, run the shortcut with an explicit native option such as `--verify-only` to use the Python launcher.

For a terminal start, replace the example path with your Git checkout or unpacked source folder. Keep the quotes so paths with spaces work. Run the commands one at a time in the same terminal.

```sh
cd "/path/to/Holiday Rush source"
python3 -m scripts.review_start --open-browser --snapshot-out snapshot.json
```

In Windows PowerShell, use your Windows path and replace `python3` with `py -3` if that is how you invoke Python.

This advanced command prepares SCO, loads the contest data, and opens the guided review in your browser. If your terminal cannot open a browser, use the address printed after **Reviewer demo at**. The launcher uses the local Docker Desktop engine when detected. Pass `--docker-context <name>` explicitly to target another Docker engine. For a remote `DOCKER_HOST`, use `--docker-context default` to confirm that choice. The launcher uses port 8762 if available and chooses a free local port if it is busy. Press Ctrl+C when you finish.

On an online start, the launcher downloads or validates the contest data before starting SCO. If the image is missing, Docker shows pull and extraction progress in the terminal. A cached image skips the transfer. With the local dataset and `--offline`, the launcher proceeds to local container setup and data import.

The default setup starts the pinned vendor image directly and mounts a fresh Docker data volume for the run. Press Ctrl+C to clean up the rehearsal container and volume. The storage preparation step allows up to 15 minutes for Docker on an online run and 6 minutes offline. If an online download exceeds the limit, run the pinned `docker pull` command shown in the terminal and reopen the shortcut or repeat the original start command.

The launcher waits for the pinned image's Docker health check before importing inventory. If IRIS reports an alert during setup or Docker reports an unhealthy container while the demo is open, press Ctrl+C and try the optional `--prepare-sco-image` path below. If the alert persists, inspect the IRIS System Monitor.

If `snapshot.json` already exists, choose an unused filename for `--snapshot-out`. You can also use `--snapshot-dir review-proofs` to give each launch its own folder. When the macOS shortcut opens the demo, it defaults to `--snapshot-dir review-proofs` and saves `snapshot.json` in a new folder. Keep it with the proof from the same launch.

If the inventory download stops, run the same command again. The launcher validates the CSV files before starting a fresh SCO container. To use a local copy, pass `--dataset /path/to/contest-data/dataset`. The [native SCO instructions](#native-sco-run) show how to obtain the pinned copy.

### Run without dependency downloads (`--offline`)

To start the demo without downloading the dataset or pulling the SCO image, pass `--offline` with a local copy of the pinned dataset:

```sh
python3 -m scripts.review_start --offline --dataset /path/to/dataset
```

`--offline` requires both the pinned dataset copy at `/path/to/dataset` and the pinned SCO image already loaded in the selected Docker context (the detected local Docker Desktop engine, `default`, or an explicit `--docker-context <name>`). Add `--verify-only` to prepare the isolated container, validate the import and catalogs, and exit without keeping the server running.

`--offline` stops dependency downloads from GitHub and the container registry; it is separate from Docker transport. Using a remote `--docker-context` still talks to that remote Docker engine, where the pinned SCO image must already be present.

### Prepare a private SCO image (`--prepare-sco-image`)

This opt-in option prepares a private copy of the digest-pinned SCO image before starting a rehearsal with a fresh volume. The copy keeps the original IRIS System Monitor configuration and Docker health check. On exit, the launcher removes its temporary container, image, and volume.

From the source folder, use the macOS shortcut in Terminal or call the Python launcher directly. Each command opens the demo and saves a snapshot for that run.

```sh
"./Start Holiday Rush.command" --prepare-sco-image
```

```sh
python3 -m scripts.review_start --open-browser --prepare-sco-image --snapshot-dir review-proofs
```

For offline preparation, add `--offline --dataset "/path/to/dataset"` when the pinned dataset is available at that path and the pinned image is already loaded on the selected Docker engine.

In a clean Linux rehearsal with the pinned inputs downloaded during setup, both launch modes produced the same stock, decisions, and replay receipts. The prepared mode reported zero IRIS System Monitor alerts during the observed run. Startup time depends on the registry connection and host resources.

## License and data sources

The entry source is prepared under the [MIT License](LICENSE). The SCO Community Edition distribution retains its own terms. The [official CrunchCo setup](https://github.com/isc-chlangle/sc-developer-contest-setup) is a separate upstream dependency pinned in the instructions above. The repository does not redistribute the SCO container. The public-case comparison is derived from CC BY 4.0 data. The comparison page and JSON identify the original creators and describe the transformations.
