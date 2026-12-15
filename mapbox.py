"""
The server's own access to Mapbox.

The page and the server need different tokens. The page's (`MAPBOX_TOKEN`) is
public and locked to the site's address, so nobody else can use it — but
Mapbox enforces that lock with the Referer header, which only a browser sends.
The server's requests were answered 403, every one: scheduled drives, walks
and rides could not be planned, so their alerts never went out, and calendar
addresses never resolved. It worked on a laptop, whose token has no lock.

`MAPBOX_SERVER_TOKEN` is a second token with no URL restriction, set only on
the server and never sent to a browser.
"""

from __future__ import annotations

import os
import threading
import time

import requests

_PROBE = "https://api.mapbox.com/directions/v5/mapbox/walking/-122.4056,37.7785;-122.4036,37.7795"
_PROBE_EVERY_S = 3600
_lock = threading.Lock()
_last: dict = {"at": 0.0, "token": None, "status": None}


def server_token() -> str:
    return (os.environ.get("MAPBOX_SERVER_TOKEN") or os.environ.get("MAPBOX_TOKEN") or "").strip()


def status() -> str:
    """Can the server plan routes? "ok", "refused" (the token is locked to the
    website), "no token", or "unreachable". Asked of Mapbox at most hourly."""
    token = server_token()
    if not token:
        return "no token"
    with _lock:
        if _last["token"] == token and time.monotonic() - _last["at"] < _PROBE_EVERY_S:
            return _last["status"]
        try:
            code = requests.get(_PROBE, params={"access_token": token, "overview": "false"}, timeout=8).status_code
            result = "ok" if code == 200 else "refused" if code in (401, 403) else "unreachable"
        except Exception:
            result = "unreachable"
        # A hiccup is asked again soon; a real answer stands for the hour.
        at = time.monotonic() - (_PROBE_EVERY_S - 60 if result == "unreachable" else 0)
        _last.update(at=at, token=token, status=result)
        return result
