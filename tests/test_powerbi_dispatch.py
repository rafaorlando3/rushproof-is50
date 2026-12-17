"""Offline checks for the exact tables embedded in the Power BI candidate."""
import base64
from collections import Counter
from itertools import combinations
import json
from pathlib import Path
import re
import unittest
import zlib

from bi.build import model
from bi.dispatch import audit_plan

BI = Path(__file__).resolve().parents[1] / 'bi'
REPORT = BI / "RushProof.Report/definition"
BIM = BI / "RushProof.SemanticModel/model.bim"


def read_rows(t):
    m = t["partitions"][0]["source"]["expression"]
    encoded = "".join(re.findall('"([A-Za-z0-9+/=]+)"', m[1]))
    rows = json.loads(zlib.decompress(base64.b64decode(encoded), -15))
    keys = [col["name"] for col in t["columns"]]
    return [dict(zip(keys, r, strict=True)) for r in rows]


class DispatchTest(unittest.TestCase):
    def test_past_due_quotes_earlier_dax_function(self):
        table = next(t for t in self.model['tables'] if t['name'] == 'Earlier')
        measure = next(m for m in table['measures'] if m['name'] == 'Past due')
        self.assertEqual(measure['expression'], "COUNTROWS('Earlier')")

    @classmethod
    def setUpClass(cls):
        cls.model = json.loads(BIM.read_bytes())["model"]
        cls.data = {t["name"]:read_rows(t) for t in cls.model["tables"]}

    def test_totals_are_by_order_not_trace_or_line(self):
        orders = self.data["Orders"]
        self.assertEqual(len(orders), len({r["OrderID"] for r in orders}))
        self.assertEqual((389,787),(len(orders),sum(r['Baskets'] for r in orders)))
        self.assertEqual(Counter(o['Change'] for o in orders),
                         {'Shared':123,'Displaced':3,'Added':8,'Outside both':255})
        for name, coverage, count, units in [('FEFO','InFEFO',126,251),('Plan','InPlan',131,261)]:
            ids = {o['OrderID'] for o in orders if o[coverage]}
            lines = [r for r in self.data['Trace'] if r['Method'] == name]
            self.assertGreater(len(lines), count)
            self.assertEqual({r['OrderID'] for r in lines}, ids)
            self.assertEqual(len(ids), count)
            self.assertEqual(sum(o["Baskets"] for o in orders if o[coverage]), units)

    def test_changes_and_ship_filter(self):
        swaps = self.data['Swaps']
        self.assertEqual(len(swaps),11)
        self.assertEqual({s['OrderID'] for s in swaps},
                         {o['OrderID'] for o in self.data['Orders'] if o['InPlan'] != o['InFEFO']})
        self.assertEqual([(s['Order'],s['ShipDate']) for s in swaps if s['Change']=='Displaced'],
                         [('5dd8951b','2026-12-17'),('b6e91426','2026-12-18'),('f43b0052','2026-12-19')])
        for s in swaps:
            methods = {r['Method'] for r in self.data['Trace'] if r['OrderID']==s['OrderID']}
            self.assertEqual(methods,{'FEFO'} if s['Change']=='Displaced' else {'Plan'})

    def test_receipts_not_lines(self):
        rows = self.data['Receipts']
        self.assertEqual(1667,len({r['ShipmentID'] for r in rows}))
        self.assertEqual(994,len({r['ShipmentID'] for r in rows if r['Timely']}))
        self.assertEqual(6,len({r['Supplier'] for r in rows}))
        self.assertGreater(len(rows),1667)
        self.assertFalse(any('Supplier' in r for r in self.data['Stock']+self.data['Trace']))
        self.assertEqual({r['Part'] for r in self.data['Parts']}, {r['Part'] for r in rows})

    def test_expiry_excludes_assumption(self):
        lots = self.data['Stock']
        self.assertTrue(any(l['Lot']=='Assumed' for l in self.data['Trace']))
        self.assertEqual(len(lots),119)
        self.assertFalse(any(l['LotID'].startswith("hypothetical:") for l in lots))
        self.assertEqual(64569,sum(l['Units'] for l in lots if '2026-12-11'<l['Expiry']<='2027-01-01'))
        self.assertEqual(117692,sum(l['Units'] for l in lots if l['Valid']))

    def test_sales_and_earlier(self):
        self.assertEqual(len(self.data['Earlier']),11)
        self.assertTrue(all(r['ShipDate']<'2026-12-11' for r in self.data['Earlier']))
        self.assertEqual(787,len(self.data['Sales']))
        self.assertEqual(3996213,sum(r['Cents'] for r in self.data['Sales']))
        self.assertEqual({r['OrderID'] for r in self.data['Sales']},{r['OrderID'] for r in self.data['Orders']})
        measures = {m['name']:m['expression'] for t in self.model['tables'] for m in t.get('measures',[])}
        self.assertEqual(measures['Realized revenue'],'BLANK()')
        self.assertIn('DISTINCTCOUNT', measures['Inbound'])

    def test_negative_stock_bom_and_expiry(self):
        orders={'a':dict(ship_by='2026-12-11',demand={'X':2})}
        lot=dict(quantity=2,expires_on='2027-01-02',available_on='2026-12-11',sku='X')
        plan=[dict(order_id='a',lot_id='l',quantity=2)]
        self.assertEqual(audit_plan(plan,orders,{'l':lot}),{'a'})
        for patch in [dict(quantity=1),dict(expires_on='2027-01-01'),dict(available_on='2026-12-12'),dict(sku='Y')]:
            with self.subTest(patch=patch),self.assertRaises(ValueError):
                audit_plan(plan,orders,{'l':dict(lot,**patch)})

    def test_relationships_and_no_supplier_leakage(self):
        for r in self.model['relationships']:
            self.assertEqual(r['crossFilteringBehavior'],'oneDirection')
            keys=[o[r['toColumn']] for o in self.data[r['toTable']]]
            self.assertEqual(len(set(keys)),len(keys))
            self.assertTrue({o[r['fromColumn']] for o in self.data[r['fromTable']]} <= set(keys))
            if r['fromTable']=='Receipts':
                self.assertEqual(r['toTable'],'Parts')

    def test_native_mode_requires_loopback_and_explicit_check(self):
        tables = model({k:[] for k in self.data},live=True)['model']['tables']
        expr = '\n'.join(tables[-1]['partitions'][0]['source']['expression'])
        self.assertIn('IntersystemsHealthInsight.Database("127.0.0.1", 12972, "SC"',expr)
        self.assertIn("JoinKind.LeftAnti",expr)
        self.assertIn("then error",expr)
        self.assertNotIn('IntersystemsHealthInsight', BIM.read_text())

    def test_native_inventory_navigation_is_bounded_and_unambiguous(self):
        tables = model({key: [] for key in self.data}, live=True)['model']['tables']
        query = chr(10).join(tables[-1]['partitions'][0]['source']['expression'])
        for fragment in ('[IsLeaf]? = false', 'Text.Contains(Label(_),"TABLE")',
                         'Label(_) = "SC_DATA"', 'List.Count(hits) = 1',
                         'List.IsEmpty(hits) and List.Count(step) = 1 and depth < 4',
                         'else error ("Expected one SC_Data.ProductInventory.'):
            self.assertIn(fragment, query)

    def test_layout_and_bindings(self):
        tables = {t['name']:{i['name'] for i in t['columns'] + t.get('measures',[])}
                  for t in self.model['tables']}
        pages=list(REPORT.glob('pages/*/page.json'))
        self.assertEqual(len(pages),2)
        for page in pages:
            rects=[]
            for file in page.parent.glob('visuals/*/visual.json'):
                spec=json.loads(file.read_bytes())
                config=spec['visual']
                self.assertIn('general',config['visualContainerObjects'])
                for obj in config['query']['queryState'].values():
                    for field in obj['projections']:
                        table, prop=field['queryRef'].split('.')
                        self.assertIn(prop,tables[table])
                r=spec['position']
                rects.append((r['x'],r['y'],r['x']+r['width'],r['y']+r['height']))
            self.assertTrue(all(0<=x<xx<=1280 and 0<=y<yy<=720 for x,y,xx,yy in rects))
            for a,b in combinations(rects,2):
                self.assertTrue(a[2]<=b[0] or a[3]<=b[1] or b[2]<=a[0] or b[3]<=a[1])

    def test_protected_are_part_of_shared(self):
        fixed = [r for r in self.data['Orders'] if r['Fixed']]
        self.assertEqual(96,len(fixed))
        self.assertTrue(all(r['Change'] == 'Shared' for r in fixed))
        for date in {r['ShipDate'] for r in self.data['Orders']}:
            group = [r for r in self.data['Orders'] if r['ShipDate'] == date]
            changes = Counter(r['Change'] for r in group)
            self.assertEqual(sum(r['InPlan'] - r['InFEFO'] for r in group),
                             changes['Added'] - changes['Displaced'])

    def test_supplier_and_part_filter_has_no_duplicate_deliveries(self):
        rows = self.data['Receipts']
        pairs = {(r['Supplier'], r['Part']) for r in rows}
        for supplier, part in pairs:
            subset = [r for r in rows if r['Supplier']==supplier and r['Part']==part]
            self.assertEqual(len(subset),len({r['ShipmentID'] for r in subset}))
            self.assertTrue(0 <= sum(r['Timely'] for r in subset) <= len(subset))

    def test_trace_balances_for_both_methods_separately(self):
        limits = {r['LotID']:r['Units'] for r in self.data['Stock']}
        assumed = {r['LotID'] for r in self.data['Trace'] if r['Lot']=='Assumed'}
        self.assertEqual(len(assumed),1)
        limits[next(iter(assumed))]=117
        for method in ['Plan','FEFO']:
            consumed=Counter()
            for r in self.data['Trace']:
                if r['Method']==method:
                    consumed[r['LotID']]+=r['Units']
            self.assertTrue(all(0 < q <= limits[lot] for lot,q in consumed.items()))
