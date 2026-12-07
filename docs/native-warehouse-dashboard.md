# Native warehouse dashboard (IRIS BI)

RushProof ships one InterSystems IRIS Business Intelligence dashboard, separate from the operational Monday panel. It reads the two analytics cubes that the review install already builds from the official SCO snapshot.

| Item | Native identity in namespace `SC` |
| --- | --- |
| Dashboard | `RushProof/Warehouse.dashboard` |
| Pivot table | `RushProof/Supplier delivery timing.pivot` on cube `IS50SupplierDelivery`: shipments by supplier and timing (on time or late) |
| Pivot table | `RushProof/Open weather advisories.pivot` on cube `IS50HumidityIssues`: open regional weather issues by warehouse |
| Container class | `RushProof.WarehouseDashboard`, which extends `%DeepSee.UserLibrary.Container` |

## Install and verify

With the demo running, from the RushProof folder:

```sh
docker compose exec -T -w /opt/rushproof rushproof python3 -m scripts.native_warehouse_dashboard
```

The command does five things:

1. Compiles the container class in `SC`, which creates or replaces the three folder items.
2. Reads the dashboard back from IRIS: its ID, its class and the pivot behind each widget.
3. Runs each pivot in IRIS.
4. Requires every cell to equal two independent sources:
   - a direct SQL count over `SC_Data`, with the same population and the same on-time rule as the cube;
   - the installed SCO Business KPIs `RushProofSupplierPunctuality` and `RushProofOpenWeatherAdvisories`.
5. Prints a JSON receipt with the dashboard ID and two metrics:
   - supplier shipments on time at `LOC-WARE-001` up to 2026-12-11, as a count and a percentage;
   - open regional weather advisories at `LOC-WARE-001`.

Any difference stops the command, explains the reason and exits with code 1.

### Supplier on-time KPI: numerator and denominator

The receipt has an `on_time_kpi` block. It contains:
- the rule: supply shipments delivered at `LOC-WARE-001` by 2026-12-11, linked to a purchase order line of the same supplier and product, and on time when delivered no later than the committed civil day;
- the numerator and denominator from each source: the dashboard pivot, direct SQL and the `RushProofSupplierPunctuality` Business KPI by supplier;
- the overall KPI value.

The three pairs must be identical, and the overall value must equal their ratio.

To compare an outside figure, pass it in the form numerator/denominator:

```sh
docker compose exec -T -w /opt/rushproof rushproof python3 -m scripts.native_warehouse_dashboard --compare-external 994/1667
```

The receipt reports whether it matches and never fails because of it. Another count can use another population, such as every delivered shipment or the requested day when no commitment exists.

### Negative control

```sh
docker compose exec -T -w /opt/rushproof rushproof python3 -m scripts.native_warehouse_dashboard --negative-control
```

The control passes only if both of these are reported as missing:
- a dashboard name that does not exist, read in `SC`;
- the real dashboard, read in the `USER` namespace.

## Open it

The dashboard opens in the InterSystems User Portal of the `SC` namespace:

```
/csp/sc/_DeepSee.UserPortal.DashboardViewer.zen?DASHBOARD=RushProof/Warehouse.dashboard
```

The review Compose file publishes only the RushProof panel on `127.0.0.1:8762`, so the IRIS web server is not reachable from the host by default. Two ways to reach it:
- from the Management Portal of an SCO install where that port is available;
- from SCO Workbench.

Under **Analytics**, then **User Portal**, the folder is **RushProof**.

## Format and portability

InterSystems documents BI container classes for moving dashboards and pivot tables between systems:
- `%DeepSee.UserLibrary.Utils.%ExportContainer()` writes the items to a container class;
- `%ImportContainer()` loads them;
- compiling the class creates or overwrites its folder items.

([Packaging Business Intelligence Elements into Classes](https://docs.intersystems.com/supplychain20261/csp/docbook/DocBook.UI.Page.cls?KEY=D2IMP_ch_moving), SCO 2026.1)

The XML was written for RushProof and sets only what this dashboard needs:
- names, folder and titles;
- the cube and the level specs of each pivot;
- for each widget, its pivot and its place on the grid.

Every other property keeps its class default, so there are no `owner`, `resource`, `createdBy`, `filterState` or `localDataSource` values to clean up before moving the class.

To confirm the format on a real system, export the same items in the Folder Manager:
1. Select the three RushProof items.
2. Choose **Create Container Class For Export**.

Then compare the folder items and the attributes with this class.

## Limits

- The dashboard has two metrics from the existing cubes. Expiring inventory, late sales orders and revenue by product would need their own cubes.
- The command above is the evidence. Until it runs in a fresh SCO container, none of these is proven there:
  - the compile;
  - the folder item and result set properties it reads;
  - the agreement between direct SQL and the cube restriction;
  - the shape of the overall KPI response.
