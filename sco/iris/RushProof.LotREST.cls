Class RushProof.LotREST Extends %CSP.REST
{
Parameter UseSession = 0;

XData UrlMap
{
<Routes>
  <Route Url="/lot" Method="GET" Call="GetLot" />
</Routes>
}

ClassMethod GetLot() As %Status
{
    set sku = %request.Get("sku")
    set warehouse = %request.Get("warehouse")
    set asOf = %request.Get("as_of")
    set shipBy = %request.Get("ship_by")
    if shipBy="" { set shipBy=asOf }
    set %response.ContentType = "application/json"
    do %response.SetHeader("Cache-Control", "no-store")
    if (sku="")!($length(sku)>80)!(warehouse="")!($length(warehouse)>80) {
        set %response.Status = "400 Bad Request"
        write {"status":"invalid_request","error":"sku and warehouse are required"}.%ToJSON()
        quit 1
    }
    if '..ParseDate(asOf,.date)!('..ParseDate(shipBy,.shipDate)) {
        set %response.Status = "400 Bad Request"
        write {"status":"invalid_request","error":"as_of and ship_by must be ISO dates"}.%ToJSON()
        quit 1
    }
    if shipDate<date {
        set %response.Status = "400 Bad Request"
        write {"status":"invalid_request","error":"ship_by must be on or after as_of"}.%ToJSON()
        quit 1
    }
    set result = ..Find(sku,warehouse,asOf,shipBy,$zdate(shipDate+21,3))
    if (result.status="unavailable") { set %response.Status = "503 Service Unavailable" }
    write result.%ToJSON()
    quit 1
}

ClassMethod ParseDate(value As %String, Output parsed) As %Boolean
{
    if value'?4N1"-"2N1"-"2N { quit 0 }
    set valid=0
    try {
        set parsed=$zdateh(value,3)
        set valid=($zdate(parsed,3)=value)
    } catch ex {
        set valid=0
    }
    quit valid
}

ClassMethod Find(sku As %String, warehouse As %String, asOf As %String, shipBy As %String, cutoff As %String) As %DynamicObject
{
    set result = {}
    do result.%Set("sku",sku),result.%Set("warehouse",warehouse)
    do result.%Set("as_of",asOf),result.%Set("ship_by",shipBy),result.%Set("cutoff_exclusive",cutoff)
    set sql = "SELECT TOP 1 uid, TO_CHAR(expirationDate,'YYYY-MM-DD'), quantity FROM SC_Data.ProductInventory "
    set sql = sql_"WHERE productId = ? AND siteLocationId = ? AND quantity > 0 "
    set sql = sql_"AND (storageDate IS NULL OR CAST(storageDate AS DATE) <= CAST(? AS DATE)) "
    set sql = sql_"AND CAST(expirationDate AS DATE) > CAST(? AS DATE) "
    set sql = sql_"ORDER BY CAST(expirationDate AS DATE), uid"
    set stmt = ##class(%SQL.Statement).%New()
    set sc = stmt.%Prepare(sql)
    if $SYSTEM.Status.IsError(sc) {
        set result.status="unavailable"
        quit result
    }
    set rs = stmt.%Execute(sku,warehouse,asOf,cutoff)
    if rs.%Next() {
        set result.status="eligible"
        do result.%Set("lot_id",rs.%GetData(1)),result.%Set("expires_on",rs.%GetData(2))
        do result.%Set("quantity",rs.%GetData(3),"number")
    } elseif rs.%SQLCODE<0 {
        set result.status="unavailable"
    } else {
        set result.status="no_eligible_lot"
        do result.%Set("lot_id","","null")
        do result.%Set("expires_on","","null")
        do result.%Set("quantity","","null")
    }
    quit result
}
}
