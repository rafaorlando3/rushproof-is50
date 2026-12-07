"""Contract checks for the shared operator frame and the guided summary card."""
import json
from pathlib import Path
import re
import subprocess
import unittest

OPERATOR = Path(__file__).resolve().parents[1] / "operator"
PAGES = ("triage.html", "queue.html", "suppliers.html", "recovery.html", "public-cases.html", "humidity.html")
SHELL_LABELS = (
    "Guided case", "Guided", "Orders", "Simulations", "Simulate", "More", "Sections", "Order {order}",
)
CARD_LABELS = (
    "Checking", "Check failed", "Do not ship", "Next: incoming stock", "Next: test the receipt", "Summary",
    "Listen", "Pause", "Verified rule", "Read-only", ": no stock changes.", "Basket",
    "Incoming", "Test", "No audio", "Full analysis", "Back to the basket", "Due {date}",
)


def messages():
    script = "require(process.argv[1]); process.stdout.write(JSON.stringify(globalThis.HolidayRushMessages));"
    output = subprocess.run(["node", "-e", script, str(OPERATOR / "messages.js")],
                            check=True, capture_output=True, text=True, timeout=20).stdout
    return json.loads(output)


class OperatorShellTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.messages = messages()

    def test_every_page_loads_frame_before_page_scripts(self):
        for name in PAGES:
            with self.subTest(page=name):
                html = (OPERATOR / name).read_text(encoding="utf-8")
                self.assertIn('<link rel="stylesheet" href="/shell.css" />', html)
                scripts = re.findall(r'<script src="([^"]+)"', html)
                self.assertIn("/shell.js", scripts)
                position = scripts.index("/shell.js")
                page_scripts = [src for src in scripts if src not in ("/messages.js", "/language.js")]
                self.assertEqual(page_scripts[0], "/shell.js", "shell must run before page scripts")
                self.assertLess(scripts.index("/language.js"), position)
                self.assertIn('id="operator-language"', html)
                # Every page gets the same order search drawer, bound after the frame adds its button.
                self.assertIn("/triage-search.js", scripts)
                self.assertLess(position, scripts.index("/triage-search.js"))

    def test_new_labels_are_translated(self):
        for label in SHELL_LABELS + CARD_LABELS:
            with self.subTest(label=label):
                entry = self.messages.get(label)
                self.assertIsInstance(entry, list)
                self.assertEqual(len(entry), 3)
                self.assertTrue(all(isinstance(text, str) and text.strip() for text in entry))
                self.assertNotIn("—", label + "".join(entry))

    def test_guided_card_keeps_workflow_ids(self):
        html = (OPERATOR / "triage.html").read_text(encoding="utf-8")
        for element_id in ("decision-section", "ship-status-badge", "ship-answer", "plain-cause", "plain-next-action",
                           "supplier-case-link", "btn-show-why", "rule-summary-text", "rp-brief", "rp-brief-play",
                           "guided-receiving", "guided-to-simulation", "guided-back-to-basket"):
            with self.subTest(element=element_id):
                self.assertEqual(html.count(f'id="{element_id}"'), 1)
        self.assertEqual(html.count('data-triage-summary="basket"'), 1)
        self.assertEqual(html.count('data-triage-summary="receiving"'), 1)
        self.assertNotIn('target="_blank"', html)

    def test_status_badge_has_no_em_dash(self):
        script = (OPERATOR / "triage.js").read_text(encoding="utf-8")
        for badge in re.findall(r'setBadge\(els\.shipStatusBadge, "([^"]+)"', script):
            with self.subTest(badge=badge):
                self.assertNotIn("—", badge)

    def test_summary_requests_the_paid_voice_only_from_a_click(self):
        script = (OPERATOR / "triage-summary.js").read_text(encoding="utf-8")
        # The shared card holds every audio rule; each guided step only passes its verified sources.
        brief = script[script.index("function mountBriefCard(cfg)"):script.index("function textOf(node)")]
        click = brief.index('play.addEventListener("click"')
        cedar = brief[brief.index("async function requestCedar()"):brief.index("let shownKey")]
        before_cedar = brief[:brief.index("async function requestCedar()")]
        # The hosted voice name is sent from requestCedar only, and requestCedar runs only from the click handler.
        self.assertIn('requestWave(text, "cedar"', cedar)
        self.assertNotIn('"cedar", controller', before_cedar)
        self.assertEqual(brief.count("requestCedar()"), 2)
        self.assertGreater(brief.rindex("requestCedar()"), click)
        self.assertNotIn("autoplay", brief)
        # Playback starts only after a click: in the click handler or once the clicked Cedar clip arrives.
        self.assertNotIn(".play()", before_cedar)
        self.assertNotIn(".play()", brief[brief.index("let shownKey"):click])
        # Discovery is a free GET; nothing paid runs on load, re-render or language change.
        self.assertIn('fetch("/api/summary-voices"', before_cedar)


if __name__ == "__main__":
    unittest.main()


class OperatorThemeTest(unittest.TestCase):
    """Theme and language controls are shared by all operator pages."""

    @classmethod
    def setUpClass(cls):
        cls.messages = messages()
        cls.shell_js = (OPERATOR / "shell.js").read_text(encoding="utf-8")
        cls.shell_css = (OPERATOR / "shell.css").read_text(encoding="utf-8")

    def test_theme_labels_have_three_translations(self):
        for label in ("Dark theme", "Language"):
            with self.subTest(label=label):
                entry = self.messages.get(label)
                self.assertIsInstance(entry, list)
                self.assertEqual(len(entry), 3)
                self.assertTrue(all(isinstance(text, str) and text.strip() for text in entry))

    def test_header_theme_control_is_an_accessible_toggle_next_to_language(self):
        self.assertIn('button.setAttribute("aria-label", "Dark theme")', self.shell_js)
        self.assertIn('button.setAttribute("aria-pressed"', self.shell_js)
        self.assertIn('if (language) tools.append(language);\n  tools.append(themeToggle());', self.shell_js)
        self.assertIn('"rushproof-theme"', self.shell_js)

    def test_globe_uses_page_languages_and_updates_the_current_option(self):
        self.assertIn('el("details", "rp-language-menu")', self.shell_js)
        self.assertIn('trigger.setAttribute("aria-label", "Language")', self.shell_js)
        self.assertIn('for (const option of nativePicker.options)', self.shell_js)
        self.assertIn('globalThis.HolidayRushLanguage.setLanguage(button.value)', self.shell_js)
        self.assertIn('button.setAttribute("aria-current", "true")', self.shell_js)

    def test_light_is_default_and_dark_needs_the_opt_in_attribute(self):
        self.assertIn("html body.rushproof {", self.shell_css)
        self.assertIn('html[data-rp-theme="night"] body.rushproof {', self.shell_css)
        self.assertIn("color-scheme: dark", self.shell_css)

    def test_page_title_and_back_link_sit_inside_a_named_region(self):
        self.assertIn('head.setAttribute("role", "region")', self.shell_js)
        self.assertIn('head.setAttribute("aria-labelledby", title.id)', self.shell_js)

    def test_receiving_step_has_its_own_page_heading(self):
        html = (OPERATOR / "triage.html").read_text(encoding="utf-8")
        self.assertRegex(html, r'<h1 id="guided-receiving-heading"[^>]*>Can incoming stock cover the shortage\?</h1>')

    def test_ui_copy_has_no_em_dash(self):
        for label in ("Dark theme", "Language"):
            for text in [label, *self.messages[label]]:
                self.assertNotIn("—", text)
