// Requires a loopback-only SSH tunnel, IRIS ODBC x64 and a read-only SC account.
// The receipt is simulated. Only the 119 observed lots are matched here.
let
    Source = IntersystemsHealthInsight.Database("127.0.0.1", 12972, "SC", "No", "Yes"),
    // Some drivers insert a SQL Tables folder before the schema.
    Normalize = (v as any) as text => if v = null then "" else Text.Upper(Text.Trim(Text.From(v)), "en-US"),
    Label = (r as record) as text => Normalize(r[Item]? ?? r[Name]?),
    Resolve = (nav as table, depth as number, inSchema as logical) as table =>
        let
            rows = Table.ToRecords(nav),
            hits = List.Select(rows, (r) =>
                List.Contains({"SC_DATA.PRODUCTINVENTORY","SC_DATA:PRODUCTINVENTORY"}, Label(r)) or
                (Label(r) = "PRODUCTINVENTORY" and (Normalize(r[Schema]?) = "SC_DATA" or (inSchema and Normalize(r[Schema]?) = "")))),
            schemas = List.Select(rows, each Label(_) = "SC_DATA"),
            dbs = List.Select(rows, each Label(_) = "SC" or (Normalize([Kind]?) = "DATABASE" and List.Count(rows) = 1)),
            folders = List.Select(rows, each [IsLeaf]? = false and (Text.Contains(Label(_),"TABLE") or Text.Contains(Label(_),"SQL"))),
            step = if not List.IsEmpty(schemas) then schemas else if not List.IsEmpty(dbs) then dbs else folders,
            labels = Text.Combine(List.Transform(List.FirstN(rows,4), each Label(_) & ":" & Normalize([ItemKind]?)), ", "),
            result = if List.Count(hits) = 1 then hits{0}[Data]
                else if List.IsEmpty(hits) and List.Count(step) = 1 and depth < 4 then
                    @Resolve(step{0}[Data], depth + 1, inSchema or not List.IsEmpty(schemas))
                else error ("Expected one SC_Data.ProductInventory. Level " & Text.From(depth)
                    & ", entries " & Text.From(List.Count(rows)) & ", " & labels)
        in result,
    Inventory = Resolve(Source, 0, false),
    Names = Table.TransformColumnNames(Inventory, Text.Lower),
    Required = Table.SelectColumns(Names, {"uid","productid","quantity","expirationdate","sitelocationid"}),
    Local = Table.SelectRows(Required, each [sitelocationid] = "LOC-WARE-001" and [quantity] > 0 and [productid] <> null and [productid] <> ""),
    Actual = Table.Buffer(Table.TransformColumns(Local, {
        {"uid", Text.Lower, type text},
        {"expirationdate", each Date.ToText(Date.From(_), "yyyy-MM-dd", "en-US"), type text}
    })),
    Missing = Table.NestedJoin(Stock, {"LotID","Part","Units","Expiry"}, Actual,
        {"uid","productid","quantity","expirationdate"}, "Matches", JoinKind.LeftAnti),
    Result = if Table.RowCount(Actual) <> Table.RowCount(Stock) or not Table.IsEmpty(Missing)
        then error "Inventory drift. Rebuild the SCO receipt before using this report."
        else #table(type table [VerifiedLots = Int64.Type], {{Table.RowCount(Actual)}})
in
    Result
