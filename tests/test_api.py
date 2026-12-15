"""
The HTTP surface: input validation, what's public, what's gated.
"""

import os
from unittest import mock

import pytest


def test_health_reports_without_secrets(client):
    data = client.get("/api/health").get_json()
    for key in ("transit_agencies", "transit_data_until", "requests_511", "events"):
        assert key in data
    assert data["transit_agencies"] >= 7


def test_removed_mock_parking_stays_removed(client):
    # It served invented availability and break-in risk.
    assert client.get("/api/parking?lat=37.79&lon=-122.39").status_code == 404


@pytest.mark.parametrize("query", ["", "&leave_at=nope", "&arrive_by=13:00"])
def test_transit_rejects_bad_input(client, query):
    url = "/api/transit?dest_lat=37.7956&dest_lon=-122.3934" + query if query else "/api/transit"
    assert client.get(url).status_code == 400


def test_transit_from_a_chosen_origin(client, wednesday):
    url = (f"/api/transit?dest_lat=37.7956&dest_lon=-122.3934&origin_lat=37.7601&origin_lon=-122.5090"
           f"&leave_at={wednesday}T08:00")
    data = client.get(url).get_json()
    assert data["routes"], data.get("error")


def test_events_rejects_bad_time(client):
    assert client.get("/api/events?from=nope").status_code == 400


def test_places_validate_and_drop_bad_entries(client):
    body = {"home": {"name": "Home", "lat": 37.79, "lon": -122.39},
            "saved": [{"name": "Work", "lat": 37.78, "lon": -122.40},
                      {"name": "Typo", "lat": 40.7, "lon": -74.0},        # New York: out of bounds
                      {"name": "Work", "lat": 37.0, "lon": -122.0}]}      # duplicate name
    saved = client.put("/api/places", json=body).get_json()
    assert [p["name"] for p in saved["saved"]] == ["Work"]
    assert client.get("/api/places").get_json()["home"]["name"] == "Home"


@pytest.mark.parametrize("method,path", [("get", "/api/places"), ("put", "/api/places"), ("get", "/api/schedule")])
def test_personal_endpoints_are_gated(client, method, path):
    with mock.patch.dict(os.environ, {"SCHEDULE_PASSCODE": "s3cret"}):
        assert getattr(client, method)(path, json={}).status_code == 401
        ok = getattr(client, method)(path, json={}, headers={"X-Schedule-Passcode": "s3cret"})
        assert ok.status_code in (200, 400)


def test_public_endpoints_stay_open(client):
    with mock.patch.dict(os.environ, {"SCHEDULE_PASSCODE": "s3cret"}):
        for path in ("/api/config", "/api/health"):
            assert client.get(path).status_code == 200
        # The public config never carries a real home.
        assert client.get("/api/config").get_json()["home"]["label"].startswith("Home · SoMa")


def test_a_trip_planned_for_later_still_gets_a_forecast(client):
    # "Leave at" and "Arrive by" send the departure as Pacific wall time with
    # no zone; comparing it with the server's zoned clock raised, the request
    # answered 500, and the page silently showed no forecast at all.
    from datetime import datetime, timedelta
    later = (datetime.now() + timedelta(days=1)).strftime("%Y-%m-%dT%H:%M")
    res = client.post("/api/brief", json={"destination": "Chase Center", "mode": "drive", "eta_min": 9,
                                          "distance_mi": 1.6, "disruptions": [], "parking": [], "depart_at": later})
    assert res.status_code == 200 and res.get_json()["alert"]["risk"] == "none"


def test_opening_the_app_locked_is_not_a_wrong_passcode(client):
    # Ten page loads without a passcode used to lock out the right one too.
    import app
    app._failures.clear()
    with mock.patch.dict(os.environ, {"SCHEDULE_PASSCODE": "s3cret"}):
        for _ in range(12):
            assert client.get("/api/places").status_code == 401
        assert client.get("/api/places", headers={"X-Schedule-Passcode": "s3cret"}).status_code == 200
        # Guessing is still cut off, right answer included.
        for _ in range(10):
            client.get("/api/places", headers={"X-Schedule-Passcode": "wrong"})
        assert client.get("/api/places", headers={"X-Schedule-Passcode": "s3cret"}).status_code == 429
    app._failures.clear()


def test_health_says_when_mapbox_refuses_the_server(client):
    # The page's token is locked to the website; the server got 403 on every
    # request, so no scheduled drive was ever planned, and nothing said so.
    import mapbox
    with mock.patch.dict(os.environ, {"MAPBOX_TOKEN": "page", "MAPBOX_SERVER_TOKEN": ""}):
        with mock.patch("mapbox.requests.get", return_value=mock.Mock(status_code=403)) as asked:
            assert client.get("/api/health").get_json()["server_routing"] == "refused"
            client.get("/api/health")
        assert asked.call_count == 1                       # remembered, not asked every time
    with mock.patch.dict(os.environ, {"MAPBOX_TOKEN": "page", "MAPBOX_SERVER_TOKEN": "server"}):
        with mock.patch("mapbox.requests.get", return_value=mock.Mock(status_code=200)) as asked:
            assert mapbox.status() == "ok"
        assert asked.call_args.kwargs["params"]["access_token"] == "server"


def test_the_open_endpoints_are_rate_limited_per_caller(client):
    import app
    app._recent_calls.clear()
    ask = lambda ip: client.get("/api/meters?lat=x", headers={"CF-Connecting-IP": ip}).status_code
    assert [ask("1.1.1.1") for _ in range(app._PER_MINUTE)].count(429) == 0
    assert ask("1.1.1.1") == 429 and ask("2.2.2.2") == 400      # someone else is unaffected
    app._recent_calls.clear()


def test_passcode_guesses_cant_hide_behind_a_made_up_address(client):
    # X-Forwarded-For starts with whatever the caller writes there.
    import app
    app._failures.clear()
    with mock.patch.dict(os.environ, {"SCHEDULE_PASSCODE": "s3cret"}):
        codes = [client.get("/api/places", headers={"X-Schedule-Passcode": "no", "CF-Connecting-IP": "9.9.9.9",
                                                     "X-Forwarded-For": f"10.0.0.{i}"}).status_code for i in range(11)]
    assert codes[-1] == 429
    app._failures.clear()


def test_no_news_is_fetched_without_a_model_to_read_it(client):
    with mock.patch("mock_data.get_news_for_area") as news:
        client.post("/api/brief", json={"destination": "x", "mode": "drive"})
    assert not news.called
