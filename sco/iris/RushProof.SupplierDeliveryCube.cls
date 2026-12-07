Class RushProof.SupplierDeliveryCube Extends %DeepSee.CubeDefinition
{
XData Cube [ XMLNamespace = "http://www.intersystems.com/deepsee" ]
{
<cube name="IS50SupplierDelivery" sourceClass="SC.Data.SupplyShipment" defaultListing="ShipmentDetails" buildRestriction="destinationLocationId = 'LOC-WARE-001'
    AND UPPER(TRIM(status)) = 'DELIVERED' AND LENGTH(TRIM(uid)) &gt; 0 AND LENGTH(TRIM(supplierId)) &gt; 0
    AND committedTimeOfArrival IS NOT NULL AND deliveredDateTime IS NOT NULL AND CAST(deliveredDateTime AS DATE) &lt;= CAST('2026-12-11' AS DATE)
    AND uid IN (SELECT link.supplyShipmentId FROM SC_Data.SupplyShipmentLine link
      JOIN SC_Data.PurchaseOrder po ON po.uid = link.purchaseOrderId
      JOIN SC_Data.PurchaseOrderLine pol ON pol.uid = link.purchaseOrderLineId AND pol.purchaseOrderId = po.uid AND pol.productId = link.productId
      JOIN SC_Data.SupplyShipment sh ON sh.uid = link.supplyShipmentId AND sh.supplierId = po.supplierId)">
  <dimension name="Supplier">
    <hierarchy name="H1">
      <level name="Id" sourceProperty="supplierId"/>
    </hierarchy>
  </dimension>
  <dimension name="DeliveryTiming">
    <hierarchy name="H1">
      <level name="Status" sourceExpression="##class(RushProof.SupplierDeliveryCube).Timing(%source.deliveredDateTime,%source.committedTimeOfArrival)"/>
    </hierarchy>
  </dimension>
  <listing name="ShipmentDetails" fieldList="uid,supplierId,deliveredDateTime,committedTimeOfArrival" orderBy="uid"/>
</cube>
}

ClassMethod OnTime(delivered As %String, committed As %String) As %Integer
{
    set deliveredDay=$zdateh($extract(delivered,1,10),3)
    set committedDay=$zdateh($extract(committed,1,10),3)
    quit (deliveredDay<=committedDay)
}

ClassMethod Timing(delivered As %String, committed As %String) As %String
{
    quit $select(..OnTime(delivered,committed):"ONTIME",1:"LATE")
}
}
