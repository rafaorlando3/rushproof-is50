# Which promises change?

**If any 17–19 Dec promise is firm, keep FEFO and replan.** The paired plan drops three early orders and adds eight later ones. Both plans protect the same 96 orders in this simulation.

**Check PART004.** Keeping the 131 planned orders and covering all three requires 9 extra units in stock by these dates. No receipt is confirmed.

| Ship by | Units | Expiry on or after |
| --- | ---: | --- |
| 17 Dec | 3 | 8 Jan |
| 18 Dec | 4 | 9 Jan |
| 19 Dec | 2 | 10 Jan |

**Why 10 Jan?** A 9 Jan 2027 expiry leaves exactly 21 days on 19 Dec. Strict requires more than 21 days at dispatch.

We assume 117 PART001 arrive on 11 Dec 2026 and expire on 13 Jan 2027. Verify the lot and expiry in SCO.

## Choose a ship date

Paired plan first, FEFO second. Open a date to see which orders differ. Order IDs are shortened to eight characters.

<details>
<summary>17 Dec · 12 vs 13 orders</summary>

Whole day · 25 vs 28 physical baskets.

**FEFO only**

- `5dd8951b` · 3 baskets · short **3 eligible PART004 units** with the 131 allocations held fixed. The latest remaining PART004 lot expires Jan 4 (18 days left, below the required 22).

</details>

<details>
<summary>18 Dec · 7 vs 8 orders</summary>

Whole day · 19 vs 22 physical baskets.

**FEFO only**

- `b6e91426` · 3 baskets · short **4 eligible PART004 units** with the 131 allocations held fixed. The latest remaining PART004 lot expires Jan 4 (17 days left, below the required 22).

</details>

<details>
<summary>19 Dec · 14 vs 15 orders</summary>

Whole day · 32 vs 35 physical baskets.

**FEFO only**

- `f43b0052` · 3 baskets · short **2 eligible PART004 units** with the 131 allocations held fixed. The latest remaining PART004 lot expires Jan 4 (16 days left, below the required 22).

</details>

<details>
<summary>20 Dec · 8 vs 6 orders</summary>

Whole day · 15 vs 12 physical baskets.

**Paired only**

- `c9929157` · 2 baskets
- `ed886607` · 1 basket

</details>

<details>
<summary>21 Dec · 8 vs 7 orders</summary>

Whole day · 13 vs 11 physical baskets.

**Paired only**

- `e2b16fbc` · 2 baskets

</details>

<details>
<summary>22 Dec · 10 vs 5 orders</summary>

Whole day · 23 vs 9 physical baskets.

**Paired only**

- `2bd26664` · 3 baskets
- `50e1fd5c` · 3 baskets
- `8b00bb2b` · 2 baskets
- `cb2a2da5` · 3 baskets
- `cf31c678` · 3 baskets

</details>

## Check the full window

**The paired plan first pulls ahead on Dec 22.** The three earlier orders remain out of the plan. The table shows cumulative differences through each date, paired minus FEFO.

| Ship by | Orders | Baskets |
| --- | ---: | ---: |
| 19 Dec | -3 | -9 |
| 21 Dec | 0 | -4 |
| 22 Dec | +5 | +10 |

The same orders are covered on the other 40 ship dates. Across all 389 orders, the paired plan fills 131 and FEFO fills 126. They share 123 orders. The physical totals are 261 and 251 baskets out of 787.

These are saved results. [Inspect the 17 Dec screen](proof-dec17.jpg) or [open the interactive Power BI report](README.md) and filter **Ship date**. To check the earlier orders, compare the plan with [the paired allocation](../judge-demo/receipts/paired-promises.json) using the [verification guide](../docs/judge-online.md).
