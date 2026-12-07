Class RushProof.HumidityIssueCube Extends %DeepSee.CubeDefinition
{
XData Cube [ XMLNamespace = "http://www.intersystems.com/deepsee" ]
{
<cube name="IS50HumidityIssues" sourceClass="SC.Data.Issue" defaultListing="IssueDetails"
      buildRestriction="status = 'open' AND triggerType = 'API' AND impactedObjectType = 'Location'
      AND uid LIKE 'IS50-HUMIDITY-%' AND LENGTH(TRIM(impactedObjectId)) &gt; 0">
  <dimension name="Warehouse">
    <hierarchy name="H1">
      <level name="Id" sourceProperty="impactedObjectId"/>
    </hierarchy>
  </dimension>
  <listing name="IssueDetails" fieldList="uid,status,impactedObjectId" orderBy="uid"/>
</cube>
}
}
