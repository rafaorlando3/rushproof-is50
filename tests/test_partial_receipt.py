"""Partial arrival. More complete orders need not mean more original promises kept."""
import json
import os
import unittest
from copy import deepcopy
from pathlib import Path
RECEIPT = Path(__file__).resolve().parents[1] / 'operator' / 'arrival-example.json'
INTS = ('orders', 'original_kept', 'frozen_without', 'replay_without', 'baskets', 'cents')
LISTS = ('added', 'deferred', 'exposed')
FIELDS = ('simulation',) + INTS + LISTS


def load_partial():
    return json.loads(RECEIPT.read_text())['partial']


def consistent(node):
    if set(node) != {'units', 'keep', 'defer', 'deferred_due', 'replay_original'}:
        return False
    if node['units'] != 6 or node['deferred_due'] != '2026-12-15':
        return False
    if node['replay_original'] != {'keep': 82, 'defer': 81}:
        return False
    keep, defer = node['keep'], node['defer']
    if keep['exposed'] != defer['exposed'] or len(keep['exposed']) != 3:
        return False
    for block, holds in ((keep, False), (defer, True)):
        if set(block) != set(FIELDS) or block['simulation'] is not True:
            return False
        if any(type(block[k]) is not int or block[k] < 0 for k in INTS):
            return False
        if any(type(block[k]) is not list or any(type(i) is not str or not i for i in block[k]) for k in LISTS):
            return False
        if block['orders'] != block['original_kept'] + len(block['added']):
            return False
        if len(set(block['exposed'])) != 3 or block['frozen_without'] != block['orders'] - 3:
            return False
        if len(block['deferred']) != int(holds) or block['original_kept'] != 82 - int(holds):
            return False
        if holds != any(i.startswith('76eb37dc') for i in block['deferred']):
            return False
    return True


class PartialReceiptTest(unittest.TestCase):
    def test_copy_tamper_breaks_consistency(self):
        node = load_partial()
        self.assertTrue(consistent(node))
        forged = deepcopy(node)
        forged['keep']['exposed'][0] += '~'
        self.assertFalse(consistent(forged))
        forged = deepcopy(node)
        forged['replay_original']['defer'] += 1
        self.assertFalse(consistent(forged))

    def test_recompute_against_plan(self):
        dataset = os.environ.get('IS50_DATASET')
        if not dataset:
            self.skipTest('requires pinned contest dataset')
        from rushproof.partial_frontier import plan
        base = Path(dataset)
        node = load_partial()
        kw = dict(units=6, expiry='2027-01-05', available='2026-12-14')
        sides = [plan(base, policy='strict', allow_deferral=flag, **kw) for flag in (False, True)]
        self.assertEqual([node['keep'], node['defer']], sides)
        for flag, side in zip((False, True), sides):
            other = plan(base, policy='inclusive', allow_deferral=flag, **kw)
            self.assertEqual(side, other)
