# One-Click & Empty-Cache Acceptance Protocol (macOS, Windows 11, Ubuntu)

- **Source identity:** Record the exact Git SHA or source bundle hash before starting.
- **Single prerequisite:** Docker (Docker Desktop on macOS / Windows 11; Docker Engine + Compose v2 plugin on Ubuntu Linux)
- **Launch commands:** Use each system’s entry in the README. The common terminal alternative is `docker compose up --build`.
- **Landing URL:** `http://127.0.0.1:8762/monday.html`
- **Status:** Protocol prepared; clean empty-cache runs on macOS, Windows 11, and Ubuntu are **pending** independent execution on the integrated candidate.

---

## 1. Ground Rules for Independent Acceptance

1. **README-only execution:** The tester follows **only** `README.md` from a fresh unpack/clone, without consulting internal notes, private scripts, or developer workarounds.
2. **True empty cache:** Use a new dedicated Docker engine or guest. Before starting the stopwatch, record that the project, pinned SCO image and its build cache are absent. Keep other engines, caches, containers and volumes out of the test.
3. **Read-only guarantee:** After the installer loads the official snapshot into its isolated SCO instance, confirm demo interactions leave inventory and basket state unchanged. The Monday Panel must display **389 of 389 baskets analyzed, each with a verified decision** (`95` complete today, `192` held by expiry, `102` held by competition), and any 60-day (`366/389`) or 66-day (`389/389`) gain must remain explicitly labeled as a **simulated scenario** contingent on arriving shipments meeting expected quantity, date, and shelf life.
4. **No premature claims:** Record an OS pass only after checking its receipt. A panel replay can illustrate the flow when clearly labeled as a replay.

---

## 2. Stopwatch Milestones (Click / Command to First Verified Monday Panel)

Record wall-clock timestamps (UTC) and elapsed seconds from `T0` for every OS run:

| Milestone | Definition | Target evidence |
| --- | --- | --- |
| `T0` | Double-click launcher (macOS / Windows 11), choose **Run as a Program** in Files (Ubuntu Desktop), or run `sh scripts/compose_start.sh` (Ubuntu Server) | Terminal/console start timestamp |
| `T1` | Docker image pull + local build finished | Compose log line showing container creation |
| `T2` | SCO container healthy and contest dataset imported | Health check `healthy` + import completion log |
| `T3` | API ready: `GET http://127.0.0.1:8762/api/reviewer-build` and `GET http://127.0.0.1:8762/api/monday` return HTTP `200` | HTTP status + `snapshot_sha256` + `waterfall` counts (`389 / 95 / 192 / 102`) |
| `T4` | First verified Monday Panel rendered in browser at `http://127.0.0.1:8762/monday.html` | Screenshot + verified DOM counts + simulation disclosure visible |

---

## 3. Acceptance Receipt Schema (One JSON per OS Run)

Save each completed run as `receipt-<os>-<YYYYMMDD-HHMMZ>.json`:

```json
{
  "schema": "is50-one-click-acceptance-receipt-v1",
  "commit_sha": "<exact tested candidate SHA>",
  "os": "macos | windows11 | ubuntu",
  "os_version": "e.g. macOS 15.x / Windows 11 24H2 / Ubuntu 24.04 LTS",
  "arch": "arm64 | amd64",
  "docker_version": "Docker version string",
  "docker_context": "default | desktop-linux | rootless",
  "empty_cache_verified": true,
  "launch_method": "double_click_command | double_click_cmd | posix_launcher",
  "readme_only_followed": true,
  "timings_seconds": {
    "t0_to_t1_pull_build": 0,
    "t0_to_t2_sco_healthy": 0,
    "t0_to_t3_api_200": 0,
    "t0_to_t4_monday_panel_verified": 0
  },
  "verified_url": "http://127.0.0.1:8762/monday.html",
  "reviewer_build_source_sha256": "<64-hex>",
  "snapshot_sha256": "<64-hex>",
  "monday_waterfall": {
    "total": 389,
    "served_today": 95,
    "lost_expiry": 192,
    "lost_competition": 102
  },
  "simulation_disclosure_visible": true,
  "negative_tests": {
    "docker_missing": "PASS | FAIL | PENDING",
    "docker_stopped": "PASS | FAIL | PENDING",
    "docker_storage_low": "PASS | FAIL | PENDING",
    "download_blocked": "PASS | FAIL | PENDING",
    "port_8762_busy": "PASS | FAIL | PENDING",
    "path_with_spaces": "PASS | FAIL | PENDING",
    "os_specific_guard": "PASS | FAIL | PENDING",
    "clean_shutdown_compose_down": "PASS | FAIL | PENDING"
  },
  "verdict": "PASS | FAIL | BLOCKED",
  "notes": ""
}
```

---

## 4. Local & Negative Tests by Operating System

### Common checks (all 3 OSes)
1. **Docker daemon stopped:** Stop Docker Desktop / Engine and launch. Expected: clear, human-readable error telling the user to start Docker; non-zero exit; no hung terminal or partial background server.
2. **Port `8762` already occupied:** Bind a local dummy listener on `127.0.0.1:8762` before launch. Expected: clear port-conflict error on the fixed local port without silent failure.
3. **Low Docker storage and broken download:** Use only the dedicated disposable test engine. Record the storage check before a large image pull, then test a blocked registry download and confirm the error is visible.
4. **Path with spaces:** Unpack or clone into a folder named `Holiday Rush Source` and launch from there. Expected: full startup succeeds without word-splitting errors.
5. **Read-only & clean teardown:** Open Monday Panel, click one guided case, return to Monday Panel, then stop the detached launcher with `docker compose down`. Expected: zero orphan containers on port `8762` and zero stock mutations.

### macOS specific
- **Double-click `Start Holiday Rush.command`:** Verify executable bit (`chmod +x`) and document exact Gatekeeper/quarantine behavior on a downloaded ZIP (e.g., Control-click → Open if quarantined).
- **Docker Desktop context:** Verify `desktop-linux` context detection without requiring `sudo`.

### Windows 11 specific
- **Double-click `Start Holiday Rush.cmd`:** Verify SmartScreen prompt behavior, CRLF line endings, and clean execution from Explorer (not only PowerShell).
- **WSL2 / Docker Desktop backend stopped:** Verify actionable error message when WSL2 or Docker Desktop is not running.
- **Loopback reachability:** Confirm `http://127.0.0.1:8762/monday.html` loads cleanly in Edge/Chrome without firewall prompts blocking loopback.

### Ubuntu Linux specific
- **Ubuntu Desktop:** In Files, choose **Run as a Program** for `Start Holiday Rush.sh` from the extracted folder. Confirm the terminal and the five-step progress page open, and the browser opens the verified panel at the end. Record the dialog or permission step if the OS requests one.
- **Compose v2 availability:** Verify `docker compose up --build` works with standard Docker Engine + Compose plugin (no Python or Node host prerequisite).
- **Socket permission denied (negative):** Test as a user without Docker socket access. Expected: clear message pointing to `docker` group or rootless Docker context, never running `sudo` automatically.
- **Headless / no browser:** Confirm terminal prints `http://127.0.0.1:8762/monday.html` clearly even when `xdg-open` is absent.

---

## 5. Walkthrough evidence

[The current demonstration clip](monday-panel.gif) was captured in Chrome from the running Monday panel with a pinned SCO replay. It shows the 389-basket overview, the waterfall, and the shelf-life simulation. It does not record a Docker installation.

For installation evidence, capture the ready URL, the first verified panel, a guided basket and its return to the panel. Keep the OS receipt and recorded snapshot identity with the recording.

## 6. Remaining checks

- Record each cold-start time. It includes downloading the pinned SCO image and building the local reviewer image.
- Run the occupied-port check on each system. The launcher uses fixed local port 8762 and reports a bind failure.
- Record any operating-system warning on the extracted macOS or Windows shortcut. Use the README's Compose launch if a local policy restricts the shortcut.
- Identify the independent tester, issue the exact private package, and keep one separate receipt per operating system.
