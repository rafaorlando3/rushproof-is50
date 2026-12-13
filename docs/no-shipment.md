# Which orders can we keep without a shipment?

The public demo (RushProof 131 vs FEFO 126) assumes a shipment with unconfirmed Jan 13, 2027 expiry. This offline simulation uses Dec 11 stock alone, without live SCO.

**Keep two Dec 16 orders or cover two more baskets?** Of 146 open orders due by Dec 24, 2026, the chronological plan covers 82.

- Reference keeps 75 of 82 and covers 182 baskets.
- Alternative keeps 77 of 82 and covers 180 baskets. It retains two Dec 16 orders instead of one each due Dec 17 and 19. Nominal CSV value falls USD 79.98.

Both cover 89 orders, 11 already overdue. Totals match under Strict (more than 21 days left at shipment) and Inclusive (at least 21).

Breaking FEFO ties by expiry time instead of lot ID changes the PART006 lot for 19 orders. Orders and quantities stay the same.

Create `contest-data/dataset` in the project root. Copy `salesOrders.csv`, `salesOrderLines.csv`, `BOM.csv` and `productInventory.csv` from the [pinned dataset](https://github.com/isc-chlangle/sc-developer-contest-setup/tree/90f15b90705043aab2cd79092db925acc3604a62/dataset) into it. Run from the root with Python 3.10+ only.

```sh
python3 -B -m scripts.compare_promises contest-data/dataset
```

`--example` shows IDs. Check saved `--json` output with `--verify FILE`.

[Reviewer walkthrough](../README.md#reviewer-walkthrough)
