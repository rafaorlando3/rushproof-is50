"""Require order-specific actions to be inactive in the initial markup."""
from html.parser import HTMLParser
from pathlib import Path
import unittest


class ElementsById(HTMLParser):
    def __init__(self, filename):
        super().__init__()
        self.elements = {}
        self.feed((Path(__file__).resolve().parents[1] / "operator" / filename).read_text(encoding="utf-8"))

    def handle_starttag(self, tag, attributes):
        props = dict(attributes)
        if "id" in props:
            self.elements[props["id"]] = (tag, props)


class ContextualNavigationTests(unittest.TestCase):
    def test_destination_requires_verified_order_context(self):
        for filename, link_id, hidden_id in (
            ("triage.html", "supplier-case-link", "supplier-case-link"),
            ("suppliers.html", "supplier-recovery-link", "supplier-cta-row"),
        ):
            with self.subTest(filename=filename):
                elements = ElementsById(filename).elements
                tag, link = elements[link_id]
                self.assertEqual(tag, "a")
                self.assertNotIn("href", link)
                self.assertIn("hidden", elements[hidden_id][1])
