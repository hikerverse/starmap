import json
import unittest
from html.parser import HTMLParser
from unittest.mock import patch
from xml.etree import ElementTree

import app


class HeadParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = []
        self.json_ld = []
        self._in_json_ld = False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        self.tags.append((tag, attrs))
        if tag == "script" and attrs.get("type") == "application/ld+json":
            self._in_json_ld = True

    def handle_data(self, data):
        if self._in_json_ld:
            self.json_ld.append(json.loads(data))

    def handle_endtag(self, tag):
        if tag == "script":
            self._in_json_ld = False


class SearchMetadataTests(unittest.TestCase):
    def setUp(self):
        self.client = app.app.test_client()

    def test_sitemap_robots_and_canonical_pages(self):
        with patch.object(app, "PUBLIC_URL", "https://galacticmap.org"):
            robots = self.client.get("/robots.txt")
            self.assertEqual(robots.mimetype, "text/plain")
            self.assertIn("Sitemap: https://galacticmap.org/sitemap.xml", robots.get_data(as_text=True))
            sitemap = self.client.get("/sitemap.xml")
            self.assertEqual(sitemap.mimetype, "application/xml")
            root = ElementTree.fromstring(sitemap.data)
            urls = [item.text for item in root.findall("{*}url/{*}loc")]
            self.assertEqual(urls, ["https://galacticmap.org/", "https://galacticmap.org/about"])
            for path, url in zip(("/", "/about"), urls):
                response = self.client.get(path, headers={"Host": "unexpected.example"})
                self.assertEqual(response.status_code, 200)
                parser = HeadParser()
                parser.feed(response.get_data(as_text=True))
                self.assertIn(("link", {"rel": "canonical", "href": url}), parser.tags)
                self.assertTrue(any(tag == "meta" and attrs.get("name") == "description"
                                    and attrs.get("content") for tag, attrs in parser.tags))
                self.assertTrue(any(tag == "meta" and attrs.get("property") == "og:url"
                                    and attrs.get("content") == url for tag, attrs in parser.tags))
                if path == "/":
                    self.assertEqual({item["@type"] for item in parser.json_ld[0]["@graph"]},
                                     {"WebSite", "WebApplication"})
                    self.assertIn('href="/about"', response.get_data(as_text=True))
                    self.assertIn("<noscript>", response.get_data(as_text=True))

    def test_api_noindex_does_not_block_html_or_static_content(self):
        self.assertEqual(self.client.get("/api/neutron-stars").headers["X-Robots-Tag"], "noindex")
        for path in ("/", "/about", "/static/style.css", "/robots.txt", "/sitemap.xml"):
            response = self.client.get(path)
            self.assertNotIn("X-Robots-Tag", response.headers)
            response.close()

    def test_optional_controls_follow_ui_settings(self):
        parser = HeadParser()
        parser.feed(self.client.get("/").get_data(as_text=True))
        tags = {attrs.get("id"): attrs for _, attrs in parser.tags if attrs.get("id")}
        self.assertIn("hidden", tags["frame-select-row"])
        self.assertIn("hidden", tags["open-motion"])
        self.assertIn("hidden", tags["open-subspace"])
        self.assertIn("hidden", tags["sovereignty-option"])

        with patch.object(app, "UI_SETTINGS", {
            "show_frame_selector": True,
            "show_stellar_motion": True,
            "show_subspace_disturbance": True,
            "show_sovereignty": True,
        }):
            parser = HeadParser()
            parser.feed(self.client.get("/").get_data(as_text=True))
        tags = {attrs.get("id"): attrs for _, attrs in parser.tags if attrs.get("id")}
        self.assertNotIn("hidden", tags["frame-select-row"])
        self.assertNotIn("hidden", tags["open-motion"])
        self.assertNotIn("hidden", tags["open-subspace"])
        self.assertNotIn("hidden", tags["sovereignty-option"])

    def test_top_bar_actions_include_star_list(self):
        html = self.client.get("/").get_data(as_text=True)
        top_menu = html.split('<nav id="top-menu"', 1)[1].split("</nav>", 1)[0]
        actions, view_menu = top_menu.split('<details id="view-menu"', 1)
        for action in ('open-star-list', 'reset-view', 'show-all', 'clear-saved-data'):
            with self.subTest(action=action):
                self.assertIn(f'id="{action}"', actions)
                self.assertNotIn(f'id="{action}"', view_menu)

    def test_site_origin_validation(self):
        self.assertEqual(app.public_url("https://example.com/"), "https://example.com")
        for invalid in ("", "example.com", "https://example.com/path", "https://example.com/?q=1",
                        "https://user@example.com", "https://example.com/#fragment", "https://bad host",
                        "https://example.com?", "https://example.com#"):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                app.public_url(invalid)


if __name__ == "__main__":
    unittest.main()
