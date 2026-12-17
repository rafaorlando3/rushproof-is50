# RushProof | Dispatch proof

[Review the six dates in your browser](changes.md) · Saved results, no install.

**Open [RushProof.pbix](RushProof.pbix) in Power BI Desktop on Windows.** Start on **01 Dispatch proof**. You can explore the saved results without signing in or connecting to the warehouse. Skip Refresh unless you have set up your own read-only connection. This report only simulates dispatch decisions.

1. Compare **131 proposed** with **126 FEFO**. On 11 Dec 2026 we assume a shipment of 117 PART001, expiring 13 Jan 2027. Its physical expiry is unconfirmed. The strict rule requires more than 21 days at dispatch.
2. In the changes table select order **5dd8951b** for 17 Dec. Inspect the FEFO lots. The plan loses this order and two others, but covers eight different orders. Both approaches keep all 96 protected orders within the 123 shared. Filter by ship date to explore the trade.
3. Switch to **Diagnostics**. Product and ship date narrow order value. Part narrows stock and inbound receipts. Supplier affects receiving performance only. This evidence cannot identify the supplier of a particular stock lot.

The operating window contains 389 orders and 787 physical baskets. The 11 earlier open orders have no linked dispatch in the supplied data. They are due before the window, not confirmed late deliveries. Sales lines total USD 39,962.13 within the window. No invoices were provided. Realized revenue stays blank.

At 11 Dec, 64,569 of 117,692 valid units expire during the following 21 days. Exclude the hypothetical receipt. Count distinct inbound shipment IDs, with actual arrival day no later than committed day. The six suppliers have 994 on time out of 1,667. The 2,602 shipment and part combinations are not distinct shipments.

**Why simulate 117 units?** Only one PART001 line had a Dec 11 ETA (shipment `a91f55ee`, SUP-0005). The paired plan tests what happens if those 117 units arrive that day. Diagnostics keeps them out of on-hand stock.

Shipment `d9882c88` (SUP-0003) had a Dec 8 ETA. Only 440 of its 870 units are PART001. Its ETA has passed, so the Monday forecast excludes it. Both shipments still show `Shipped` with no delivery date. Confirm receipt and lot expiry before promising an order.

## Match the evidence to the plan

| Strict simulation | Complete orders | FEFO orders kept | Component units at risk versus FEFO |
| --- | ---: | ---: | ---: |
| [Original video](https://youtu.be/sN6hGfBTZEA) | 131 | 121 | 22 fewer |
| [Paired receipt](../judge-demo/receipts/paired-promises.json) and this report | 131 | 123 | 48 fewer |

[All dates](proof-dispatch.jpg) · [Dec 17](proof-dec17.jpg) · [Diagnostics](proof-diagnostics.jpg) · [Animated walkthrough](RushProof.gif)

On Dec 17 the plan fills 12 orders against 13 with FEFO. On Dec 22 it fills 10 against 5. Clear the date to see all 389. The saved inventory check covers the original run only. A successful file open does not check live stock. The three images in the animation show captured states, not elapsed time.

[Saved SCO check](refresh-check.json) · [Inventory query](check_inventory.pq) · [Control measures](control.dax)

## Rebuild from the repository root

Use a fresh, private working directory. The project-scoped Docker context must use SSH. No public IRIS listener is needed. The extraction reads SC_Data. Sales amounts are joined from the contest CSV by verified active line ID, order, product, date and quantity.

```sh
python3 -m sco.terminal --docker-context "$CONTEXT" --container "$CONTAINER" > "$WORK/review-native.json"
python3 -m bi.extract "$CONTAINER" "$CONTEXT" "$WORK"
python3 -m bi.build "$WORK" "$DATASET" "$WORK/offline"
python3 -m bi.build "$WORK" "$DATASET" "$WORK/native" --live
python3 -m unittest discover -s tests -p 'test_powerbi*.py'
```

The native build adds a mandatory refresh check via InterSystems Health Insight at 127.0.0.1 port 12972, namespace SC. Use a loopback-only SSH tunnel and the x64 IRIS ODBC driver. Supply the read-only database login in Desktop. Never save credentials in this folder. Desktop 2.161.732.0 with the IRIS ODBC35 driver exposed an additional SQL Tables level. The query checks for a single matching inventory table. The native inventory check must match every observed lot by ID, item, quantity and expiry. The decision itself remains pinned to its original receipt. A changed inventory requires a new receipt.

For a rebuild without the database check, open the offline RushProof.pbip and refresh the embedded tables. Run control.dax in DAX query view. The native build also checks inventory on refresh. It does not recompute dispatch or certify future stock. A Windows test matched 119 lots and 122,783 units. After closing the connection, the saved PBIX reproduced all 11 DAX query sets from the connected run. A cached check is evidence of that refresh only.

Keep local .pbi files, caches and credentials out of version control. No cloud account is needed to view this snapshot in Desktop.
