"""
The page's own scripts must parse. A syntax error anywhere stops the map from
loading — and every Python test still passes, because none of them run the
browser code. That happened while adding multi-stop trips: one dropped line in
the transit itinerary left a bare `<li>` in the script.

The scripts in static/app share one global scope, in the order the page loads
them, so they are also checked joined together: a name declared twice parses
fine file by file and kills the second file in the browser.
"""

import re
import shutil
import subprocess

import pytest


def page(client):
    return client.get("/").get_data(as_text=True)


def test_every_asset_on_the_page_exists_and_can_be_cached(client):
    urls = re.findall(r'(?:src|href)="(/static/app/[^"]+)"', page(client))
    assert len(urls) > 5
    for url in urls:
        resp = client.get(url)
        assert resp.status_code == 200, url
        assert "immutable" in resp.headers["Cache-Control"]


@pytest.mark.skipif(not shutil.which("node"), reason="needs Node to parse the scripts")
def test_page_scripts_parse(client, tmp_path):
    html = page(client)
    scripts = re.findall(r"<script>(.*?)</script>", html, flags=re.S)      # inline
    scripts += [client.get(u).get_data(as_text=True) for u in re.findall(r'src="(/static/app/[^"]+)"', html)]
    path = tmp_path / "page.js"
    path.write_text("\n;\n".join(scripts))
    result = subprocess.run(["node", "--check", str(path)], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr


def test_every_handler_and_id_the_page_uses_exists(client):
    # onclick="..." names a global function; a renamed one fails only when tapped.
    html = page(client)
    js = "\n".join(client.get(u).get_data(as_text=True) for u in re.findall(r'src="(/static/app/[^"]+)"', html))
    for name in set(re.findall(r'on(?:click|change|submit)="(?:event\.\w+\(\);\s*)?(\w+)\(', html + js)):
        assert re.search(rf"function {name}\b|const {name}\b", js), f"{name}() is not defined"
    ids = set(re.findall(r'id="([\w-]+)"', html + js))
    for used in set(re.findall(r'getElementById\("([\w-]+)"\)', js)):
        assert used in ids, f"#{used} is not on the page"
