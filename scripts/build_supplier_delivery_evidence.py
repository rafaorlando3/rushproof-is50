"""Read historical shipment and purchase order evidence from the review SCO snapshot."""

from rushproof.supplier_delivery_evidence import build_evidence
from scripts.build_supplier_coverage import _date, _normalized


DELIVERED_WITH_PURCHASE_ORDERS = """
SELECT s.uid AS shipment_id,
       s.supplierId AS supplier_id,
       s.committedTimeOfArrival AS committed_on,
       s.deliveredDateTime AS delivered_on,
       po.uid AS purchase_order_id
FROM SC_Data.SupplyShipment s
JOIN SC_Data.SupplyShipmentLine l ON l.supplyShipmentId = s.uid
JOIN SC_Data.PurchaseOrder po ON po.uid = l.purchaseOrderId AND po.supplierId = s.supplierId
JOIN SC_Data.PurchaseOrderLine pol ON pol.uid = l.purchaseOrderLineId
    AND pol.purchaseOrderId = po.uid AND pol.productId = l.productId
WHERE s.destinationLocationId = ?
  AND UPPER(TRIM(s.status)) = 'DELIVERED'
  AND s.committedTimeOfArrival IS NOT NULL
  AND s.deliveredDateTime IS NOT NULL
  AND LENGTH(TRIM(s.uid)) > 0
  AND LENGTH(TRIM(s.supplierId)) > 0
  AND CAST(s.deliveredDateTime AS DATE) <= CAST(? AS DATE)
""".strip()


def read_supplier_delivery_evidence(client, performance, warehouse):
    rows = [
        _normalized(row) for row in client.query(
            " ".join(DELIVERED_WITH_PURCHASE_ORDERS.split()),
            [warehouse, performance["as_of"]],
        )
    ]
    for row in rows:
        row["committed_on"] = _date(row["committed_on"])
        row["delivered_on"] = _date(row["delivered_on"])
    return build_evidence(rows, performance, warehouse)
