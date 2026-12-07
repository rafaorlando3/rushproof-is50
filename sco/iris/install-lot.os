set app="/is50"
set sc=$SYSTEM.OBJ.Load("/tmp/RushProof.LotREST.cls","ck")
if $SYSTEM.Status.IsError(sc) { do $SYSTEM.Status.DisplayError(sc) halt }
zn "%SYS"
if ##class(Security.Applications).Exists(app) { write "IS50_WEB_APP_PRESENT",! halt }
set prop("NameSpace")="SC"
set prop("DispatchClass")="RushProof.LotREST"
set prop("AutheEnabled")=32
set sc=##class(Security.Applications).Create(app,.prop)
if $SYSTEM.Status.IsError(sc) { do $SYSTEM.Status.DisplayError(sc) halt }
write "IS50_WEB_APP_READY",!
halt
