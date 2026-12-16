set r=##class(%SQL.Statement).%ExecDirect(,"SELECT COUNT(*) FROM SC_Data.ProductInventory WHERE siteLocationId = ?","WH-XMAS") do r.%Next() write "COUNT=",r.%GetData(1),!
if (r.%SQLCODE'=0)!(r.%GetData(1)'=0) { write "FIXTURE_BUSY",! halt }
tstart
set r=##class(%SQL.Statement).%ExecDirect(,"INSERT INTO SC_Data.ProductInventory (uid,productId,siteLocationId,quantity,storageDate,expirationDate) VALUES (?,?,?,?,?,?)","star-long","star","WH-XMAS",4,"2026-12-20 00:00:00","2027-01-20 00:00:00") write "INSERT=",r.%SQLCODE,!,r.%Message,!
set r=##class(%SQL.Statement).%ExecDirect(,"INSERT INTO SC_Data.ProductInventory (uid,productId,siteLocationId,quantity,storageDate,expirationDate) VALUES (?,?,?,?,?,?)","star-plus-22","star","WH-XMAS",6,"2026-12-20 00:00:00","2027-01-14 00:00:00") write "INSERT=",r.%SQLCODE,!,r.%Message,!
set r=##class(%SQL.Statement).%ExecDirect(,"INSERT INTO SC_Data.ProductInventory (uid,productId,siteLocationId,quantity,storageDate,expirationDate) VALUES (?,?,?,?,?,?)","star-plus-21","star","WH-XMAS",6,"2026-12-20 00:00:00","2027-01-13 00:00:00") write "INSERT=",r.%SQLCODE,!,r.%Message,!
set r=##class(%SQL.Statement).%ExecDirect(,"INSERT INTO SC_Data.ProductInventory (uid,productId,siteLocationId,quantity,storageDate,expirationDate) VALUES (?,?,?,?,?,?)","star-late","star","WH-XMAS",12,"2026-12-25 00:00:00","2027-02-02 00:00:00") write "INSERT=",r.%SQLCODE,!,r.%Message,!
set r=##class(%SQL.Statement).%ExecDirect(,"INSERT INTO SC_Data.ProductInventory (uid,productId,siteLocationId,quantity,storageDate,expirationDate) VALUES (?,?,?,?,?,?)","ribbon-ready","ribbon","WH-XMAS",2,"2026-12-20 00:00:00","2027-02-01 00:00:00") write "INSERT=",r.%SQLCODE,!,r.%Message,!
set r=##class(%SQL.Statement).%ExecDirect(,"INSERT INTO SC_Data.ProductInventory (uid,productId,siteLocationId,quantity,storageDate,expirationDate) VALUES (?,?,?,?,?,?)","ribbon-late","ribbon","WH-XMAS",8,"2026-12-25 00:00:00","2027-02-10 00:00:00") write "INSERT=",r.%SQLCODE,!,r.%Message,!
set r=##class(%SQL.Statement).%ExecDirect(,"SELECT COUNT(*) FROM SC_Data.ProductInventory WHERE siteLocationId = ?","WH-XMAS") do r.%Next() write "COUNT=",r.%GetData(1),!
write ##class(RushProof.ExpiryDecision).CompareWithNative("star","WH-XMAS","2026-12-20","2026-12-23"),!
write ##class(RushProof.ExpiryDecision).CompareWithNative("star","WH-XMAS","2026-12-20","2026-12-24"),!
trollback
set r=##class(%SQL.Statement).%ExecDirect(,"SELECT COUNT(*) FROM SC_Data.ProductInventory WHERE siteLocationId = ?","WH-XMAS") do r.%Next() write "COUNT=",r.%GetData(1),!
halt
