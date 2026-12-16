# Can Sam use the same lot on December 24?

This is a synthetic example, separate from the 389 contest orders. No supplier or customer records were imported. The generator in [christmas_eve.py](christmas_eve.py) defines four orders, six inventory lots and two arrivals. Inventory uses the columns of SC_Data.ProductInventory. Orders and component requirements are inputs to the planner only. The two timely ribbons cap throughput at two orders. Neither plan beats the other.

Use a fresh disposable RushProof Compose project only. The following commands use its local SC namespace. They load an optional read-only selector and test six synthetic rows inside a transaction which rolls back. Never run this fixture in a shared database.

From the project folder after startup, run the same command in PowerShell, Command Prompt, Terminal or a Linux shell. Only Docker Compose is needed on the host.

```sh
docker compose exec -T -w /opt/rushproof rushproof python3 -m sco.verify_christmas_eve
```

Look for **RESULT PASS** and exit code 0. The check compares FEFO and the candidate with the oracle (two orders each), tests ten cases in Embedded Python, checks 16 inventory pairs twice and verifies both dispatch dates. It refuses a nonempty WH-XMAS, checks all six inserts and verifies the row counts before, during and after rollback (0, 6, 0). On any failure, keep the diagnostic and stop. Do not retry against shared data.

The transaction in [christmas-eve.os](iris/christmas-eve.os) mirrors the six inventory_rows() records. With a December 20 stock check, star-plus-22 is usable on December 23, but expires exactly 21 days after December 24. The strict rule then selects star-long. The planner may use announced stock by dispatch, while the inventory lookup requires stock already present on the check date. The second delivery is on December 25, too late in either case. Nothing is dispatched.
