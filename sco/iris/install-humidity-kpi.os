set sc=$SYSTEM.OBJ.Load("/tmp/RushProof.HumidityIssueCube.cls","ck") if $SYSTEM.Status.IsError(sc) { do $SYSTEM.Status.DisplayError(sc) halt }
set sc=##class(%DeepSee.Utils).%BuildCube("IS50HumidityIssues",0,1) if $SYSTEM.Status.IsError(sc) { do $SYSTEM.Status.DisplayError(sc) halt }
write "IS50_HUMIDITY_CUBE_READY",!
