from __future__ import annotations

import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.verify_site import audit_site

ROOT = Path(__file__).resolve().parents[1]
DOMAIN = "https://hynoeflicks.com"
PAGES = [
    "index.html",
    "booking.html",
    "nightlife-photographer-chicago.html",
    "portrait-photographer-chicago.html",
    "event-photographer-chicago.html",
    "music-photographer-chicago.html",
    "brand-photographer-chicago.html",
    "photo-editing-retouching.html",
]


def text(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


class SiteStructureTests(unittest.TestCase):
    def audit_email_fixture(
        self,
        public_contact="hynoe.flicks@gmail.com",
        schema_contact="hynoe.flicks@gmail.com",
        delivery_contact="hynoe.flicks@gmail.com",
    ):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "index.html").write_text(
                f"""<!doctype html><html><head>
                <title>Hynoe Flicks</title>
                <meta name="description" content="Photography in Chicago.">
                <link rel="canonical" href="{DOMAIN}/">
                <meta property="og:title" content="Hynoe Flicks">
                <meta property="og:url" content="{DOMAIN}/">
                <meta property="og:image" content="{DOMAIN}/photo.jpg">
                <meta name="twitter:card" content="summary_large_image">
                <script type="application/ld+json">
                {{"@context":"https://schema.org","@graph":[
                    {{"@type":"Organization","contactPoint":{{"email":"{schema_contact}"}}}}
                ]}}
                </script></head><body><h1>Hynoe Flicks</h1>
                <a href="mailto:{public_contact}?subject=Request&amp;body=Reply%20to%20customer%40example.test">Email</a>
                </body></html>""",
                encoding="utf-8",
            )
            (root / "robots.txt").write_text(f"Sitemap: {DOMAIN}/sitemap.xml", encoding="utf-8")
            (root / "sitemap.xml").write_text(f"<urlset><url><loc>{DOMAIN}/</loc></url></urlset>", encoding="utf-8")
            (root / "assets/css").mkdir(parents=True)
            (root / "assets/css/site.css").write_text("@media(prefers-reduced-motion:reduce){}", encoding="utf-8")
            (root / "assets/js").mkdir(parents=True)
            (root / "assets/js/booking.js").write_text(
                f"const BOOKING_EMAIL = '{delivery_contact}';\n"
                "const email = 'customer@example.test';\nconst reply_to = payload.email;",
                encoding="utf-8",
            )
            with patch("scripts.verify_site.PRODUCTION_PAGES", ["index.html"]):
                return audit_site(root)

    def test_email_audit_accepts_customer_reply_to_and_email_draft_contents(self):
        self.assertEqual(self.audit_email_fixture(), [])

    def test_email_audit_rejects_wrong_public_mailto_recipient(self):
        errors = self.audit_email_fixture(public_contact="wrong@example.test")
        self.assertTrue(any("index.html" in error and "contact email" in error for error in errors), errors)

    def test_email_audit_rejects_wrong_nested_schema_contact(self):
        errors = self.audit_email_fixture(schema_contact="wrong@example.test")
        self.assertTrue(any("index.html" in error and "structured data email" in error for error in errors), errors)

    def test_email_audit_rejects_wrong_booking_delivery_constant(self):
        errors = self.audit_email_fixture(delivery_contact="wrong@example.test")
        self.assertTrue(any("booking.js" in error and "BOOKING_EMAIL" in error for error in errors), errors)

    def test_required_pages_exist(self):
        for page in PAGES:
            with self.subTest(page=page):
                self.assertTrue((ROOT / page).exists(), page)

    def test_each_page_has_one_h1_and_custom_domain_canonical(self):
        for page in PAGES:
            path = ROOT / page
            if not path.exists():
                continue
            html = path.read_text(encoding="utf-8")
            h1s = re.findall(r"<h1\b", html, flags=re.I)
            self.assertEqual(len(h1s), 1, f"{page}: expected exactly one H1")
            canonical = re.search(r'<link[^>]+rel=["\']canonical["\'][^>]+href=["\']([^"\']+)', html, flags=re.I)
            self.assertIsNotNone(canonical, f"{page}: missing canonical")
            self.assertTrue(canonical.group(1).startswith(DOMAIN), f"{page}: wrong canonical")

    def test_no_github_pages_hostname_in_production_metadata(self):
        for page in PAGES:
            path = ROOT / page
            if path.exists():
                self.assertNotIn("hynoegeshi.github.io", path.read_text(encoding="utf-8").lower(), page)

    def test_robots_and_sitemap_use_custom_domain(self):
        robots = text("robots.txt")
        sitemap = text("sitemap.xml")
        self.assertIn(f"Sitemap: {DOMAIN}/sitemap.xml", robots)
        self.assertNotIn("hynoegeshi.github.io", robots)
        self.assertNotIn("hynoegeshi.github.io", sitemap)
        for page in PAGES:
            expected = f"{DOMAIN}/" if page == "index.html" else f"{DOMAIN}/{page}"
            self.assertIn(expected, sitemap, page)


if __name__ == "__main__":
    unittest.main()
