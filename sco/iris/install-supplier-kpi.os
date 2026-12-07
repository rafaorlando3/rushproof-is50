set sc=$SYSTEM.OBJ.Load("/tmp/RushProof.SupplierDeliveryCube.cls","ck") if $SYSTEM.Status.IsError(sc) { write "IS50_CUBE_LOAD_ERROR",! halt }
set sc=##class(%DeepSee.Utils).%BuildCube("IS50SupplierDelivery",0,1) if $SYSTEM.Status.IsError(sc) { write "IS50_CUBE_BUILD_ERROR",! halt }
write "IS50_CUBE_READY",!
halt
