set sc=$SYSTEM.OBJ.Load("/tmp/RushProof.WarehouseDashboard.cls","ck") if $SYSTEM.Status.IsError(sc) { write !,"IS50_DASHBOARD_LOAD_ERROR",! do $SYSTEM.Status.DisplayError(sc) halt }
write !,"IS50_DASHBOARD_INSTALLED",!
halt
