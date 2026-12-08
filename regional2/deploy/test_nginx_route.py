import re
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import nginx_route


class NginxRouteTests(unittest.TestCase):
    def server_details(self, content):
        structure = nginx_route.structure_only(content)
        match = re.search(r"\bserver\s*\{", structure)
        opening = structure.find("{", match.start(), match.end())
        closing = nginx_route.matching_brace(structure, opening)
        return structure, opening, closing

    def test_selects_domain_tls_server(self):
        content = """
server {
    listen 443 ssl;
    server_name cmsmaju.my.id www.cmsmaju.my.id;
}
"""
        structure, opening, closing = self.server_details(content)
        directives = list(nginx_route.direct_children(content, structure, opening, closing))
        self.assertTrue(nginx_route.is_tls_server(directives))

    def test_recognizes_existing_redirect_and_proxy(self):
        content = """
server {
    location = /regional2 {
        return 301 /regional2/;
    }
    location /regional2/ {
        proxy_pass http://127.0.0.1:3011/;
    }
}
"""
        structure, opening, closing = self.server_details(content)
        self.assertEqual(
            nginx_route.location_state(content, structure, opening, closing),
            (True, True),
        )

    def test_rejects_an_existing_route_to_the_wrong_service(self):
        content = """
server {
    location /regional2/ {
        proxy_pass http://127.0.0.1:3010/;
    }
}
"""
        structure, opening, closing = self.server_details(content)
        with self.assertRaisesRegex(ValueError, "does not proxy"):
            nginx_route.location_state(content, structure, opening, closing)

    def test_adds_only_missing_route_blocks(self):
        additions = nginx_route.route_additions(False, True, "")
        self.assertNotIn("location = /regional2 {", additions)
        self.assertIn("location /regional2/ {", additions)
        self.assertIn("proxy_pass http://127.0.0.1:3011/;", additions)

    def test_configure_is_idempotent(self):
        content = """
server {
    listen 443 ssl;
    server_name cmsmaju.my.id;
    location / {
        proxy_pass http://127.0.0.1:3010/;
    }
}
"""
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / "site.conf"
            config.write_text(content)

            def write_config(path, updated, _original_stat):
                path.write_text(updated)

            with mock.patch.object(nginx_route, "active_config_files", return_value=[config]), \
                    mock.patch.object(nginx_route, "install_atomic", side_effect=write_config), \
                    mock.patch.object(nginx_route.subprocess, "run"):
                nginx_route.configure()
                nginx_route.configure()

            updated = config.read_text()
            self.assertEqual(updated.count("location /regional2/ {"), 1)
            self.assertEqual(updated.count("location = /regional2 {"), 1)


if __name__ == "__main__":
    unittest.main()
