/// RushProof warehouse dashboard for the review install, written for this project: one IRIS BI dashboard
/// and the two pivot tables it shows, as a Business Intelligence container class. Compiling it creates
/// or overwrites these folder items in SC. Only the attributes RushProof sets are written; the rest keep
/// the class defaults. They read the existing IS50SupplierDelivery and IS50HumidityIssues cubes.
Class RushProof.WarehouseDashboard Extends %DeepSee.UserLibrary.Container
{

XData Contents [ XMLNamespace = "http://www.intersystems.com/deepsee/library" ]
{
<items>
<pivot xmlns="http://www.intersystems.com/deepsee/library" name="Supplier delivery timing" folderName="RushProof" title="Supplier shipments by delivery timing" cubeName="IS50SupplierDelivery">
  <rowLevel spec="[Supplier].[H1].[Id].Members"/>
  <columnLevel spec="[DeliveryTiming].[H1].[Status].Members"/>
  <measure spec="[Measures].[%COUNT]"/>
</pivot>
<pivot xmlns="http://www.intersystems.com/deepsee/library" name="Open weather advisories" folderName="RushProof" title="Open regional weather advisories by warehouse" cubeName="IS50HumidityIssues">
  <rowLevel spec="[Warehouse].[H1].[Id].Members"/>
  <measure spec="[Measures].[%COUNT]"/>
</pivot>
<dashboard xmlns="http://www.intersystems.com/deepsee/library" name="Warehouse" folderName="RushProof" title="RushProof warehouse dashboard">
  <widget name="SupplierTiming" type="pivot" subtype="pivot" title="Supplier shipments on time and late" dataSource="RushProof/Supplier delivery timing.pivot" homeRowL="0" homeColL="0" colSpanL="6" rowSpanL="5"/>
  <widget name="WeatherAdvisories" type="pivot" subtype="pivot" title="Open regional weather advisories" dataSource="RushProof/Open weather advisories.pivot" homeRowL="0" homeColL="6" colSpanL="4" rowSpanL="5"/>
</dashboard>
</items>
}

}
