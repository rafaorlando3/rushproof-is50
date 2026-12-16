# Which orders can we keep if a lot goes on hold?

This simulation is independent of the outdoor humidity alert. It withholds 60 units of PART004 from the lot expiring January 24, 2027. It assumes 117 incoming units of PART001 on December 11, 2026 with **unconfirmed** expiry on January 13, 2027. Nothing is reserved or shipped.

## Check the installed example

This command is for the local candidate that includes `scripts.inspect_installed`.
The published v1.1.2 listing and the v1.1.0 installer do not establish that
this command is available in an older image.

Once the Monday panel is ready, open a terminal in the same project folder.
Use the same local Docker context that started RushProof. If the context
points to a remote host, stop. Run this single line on macOS, Windows or Linux.

```sh
docker compose exec -T -w /opt/rushproof rushproof python3 -B -m scripts.inspect_installed --policy strict --portfolio RushProof
```

Look for the first order short before replanning. For order `f892a603`, only
the volume-first plan covers it. Choosing commitments first instead keeps
seven more original commitments at the cost of eleven complete orders.

For a second check, change `strict` to `inclusive`. To compare starting
portfolios under the same rule, change `RushProof` to `FEFO`.

The command uses Python in the running container. It reads the installation
snapshot and checks the reconstructed receipt against a pinned digest. It
does not export the snapshot, query SCO again or change stock. If setup is
in progress, wait for the panel. If verification fails, check the candidate
version and dataset. Keep the lot on hold.

## Verify a receipt from a full checkout

Use Python 3.10 or later in the checkout root with the original 389-order SCO export used for the demo. Replace `snapshot.json` with its path. Pick a new output filename to preserve earlier runs.

```sh
python3 -m scripts.verify_inspection --snapshot snapshot.json --policy strict --portfolio RushProof > inspection.json
python3 -m scripts.verify_inspection --snapshot snapshot.json --policy strict --portfolio RushProof --verify inspection.json
```

The first command prints a simulation receipt. The second reconstructs the decision, checks the receipt and prints a summary. A mismatched export, policy, portfolio or receipt fails verification. The program uses only local files.

## Will the first order with a shortage still be covered?

Add `--explain` to the verification command. The receipt must pass verification
before this view can appear. It follows the first affected order through all
three plans and compares commitments first with volume first.

```sh
python3 -m scripts.verify_inspection --snapshot snapshot.json --policy strict --portfolio RushProof --verify inspection.json --explain
```

For the inclusive example, generate a separate receipt using `--policy inclusive`
and verify it under that same rule. Order `70f9eb4f` initially falls three units
short. Both replanned selections still cover it. A shortage in the running draw
alone cannot tell you which order a plan drops.

## Read the result

- **First partial shortage** shows where a running draw first runs short. That order may still be kept after replanning.
- **By date** uses the earliest eligible expiry first and rolls back each incomplete order.
- **Commitments first** prioritizes 96 existing commitments, then the total number of complete orders.
- **Volume first** reverses those priorities.

In the strict RushProof case, switching from date order to commitments first changes the total from 101 to 102. It adds 15 orders and displaces 14. Original commitments retained rise from 76 to 86. Volume first keeps 113 orders but only 79 of the original commitments.

Try `--policy inclusive` for at least 21 days remaining at shipment. Strict requires more than 21. Use `--portfolio FEFO` for the alternative starting set. Keep both arguments identical when verifying. Under commitments first the two starting sets converge to the same retained IDs for each policy in this particular hold.

## Audit scope

Each row lists order ID, ship date, PART004 demand, partial shortfall and three yes/no decisions in the order above. The kept and displaced lists cover only the 96 original commitments. The quantities count complete orders, which may contain multiple baskets.

The verifier checks the original snapshot against the demo digest, excluding installation-specific source metadata. It reconstructs the initial portfolio, replays the partial and atomic draws, and checks PART004 feasibility for the two precomputed selections. The strict RushProof case uses the paired allocation because the standalone strict case has a different order set with the same total.

The selection file pins the exclusions and digests from the original study. This replay checks the exact identity of the receipt against a trusted checkout. It does not rerun optimization, independently verify all other components, certify the incoming expiry or authorize a dispatch.
