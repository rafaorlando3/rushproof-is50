"""Read-only IRIS extracts for B8. Run into a fresh private directory."""
from sco.terminal import TerminalSQLClient,TerminalConfig
from pathlib import Path
import json, argparse

QUERIES = {
'supply':"""SELECT DISTINCT s.uid AS ShipmentKey, s.supplierId AS Vendor, TO_CHAR(s.deliveredDateTime,'YYYY-MM-DD') AS ActualDay, TO_CHAR(s.committedTimeOfArrival,'YYYY-MM-DD') AS DueDay, link.productId AS PartKey
FROM SC_Data.SupplyShipment s JOIN SC_Data.SupplyShipmentLine link ON link.supplyShipmentId=s.uid
JOIN SC_Data.PurchaseOrder po ON po.uid=link.purchaseOrderId AND s.supplierId=po.supplierId
JOIN SC_Data.PurchaseOrderLine pol ON pol.uid=link.purchaseOrderLineId AND pol.purchaseOrderId=po.uid AND pol.productId=link.productId
WHERE s.destinationLocationId='LOC-WARE-001' AND UPPER(TRIM(s.status))='DELIVERED'
AND LENGTH(TRIM(s.uid))>0 AND LENGTH(TRIM(s.supplierId))>0 AND s.committedTimeOfArrival IS NOT NULL AND s.deliveredDateTime IS NOT NULL AND CAST(s.deliveredDateTime AS DATE)<=CAST('2026-12-11' AS DATE)""",
'lines':"""SELECT so.uid AS OrderKey, TO_CHAR(so.committedShipDate,'YYYY-MM-DD') AS DueDay, so.orderValue AS OrderUSD, sl.uid AS SaleKey, sl.productId AS ProductKey, sl.quantity AS Qty, sl.value AS LineUSD, sl.valueCurrency AS MoneyUnit FROM SC_Data.SalesOrder so JOIN SC_Data.SalesOrderLine sl ON sl.salesOrderId=so.uid WHERE so.orderStatus='Open' AND sl.status='Active'""",
'ship':"""SELECT DISTINCT sl.salesOrderId AS OrderKey, sl.salesOrderLineId AS SaleKey, ss.uid AS ShipmentKey, TO_CHAR(ss.actualShipDate,'YYYY-MM-DD') AS ActualDay, sl.quantityShipped AS Qty FROM SC_Data.SalesShipment ss JOIN SC_Data.SalesShipmentLine sl ON sl.salesShipmentId=ss.uid JOIN SC_Data.SalesOrder so ON so.uid=sl.salesOrderId WHERE so.orderStatus='Open' AND ss.actualShipDate IS NOT NULL AND CAST(ss.actualShipDate AS DATE)<=CAST('2026-12-11' AS DATE) AND sl.quantityShipped>0 AND UPPER(ss.status) IN ('DELIVERED','SHIPPED')"""}

def main():
    args = argparse.ArgumentParser()
    args.add_argument('container')
    args.add_argument('context')
    args.add_argument('output',type=Path)
    opt=args.parse_args()
    opt.output.mkdir(parents=True,exist_ok=True)
    c=TerminalSQLClient(TerminalConfig.for_target(opt.context,opt.container))
    for key,query in QUERIES.items():
     rows=c.query(' '.join(query.split()));print(key,len(rows),flush=True)
     (opt.output/('review-'+key+'.json')).write_text(json.dumps(rows,sort_keys=True))


if __name__ == "__main__":
    main()
