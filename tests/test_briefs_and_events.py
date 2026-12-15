"""
The rule-based brief, itinerary wording, traffic phrasing, and events.
"""

from datetime import datetime, timedelta
from unittest import mock

import alerts
import app
import events


def brief(**ctx):
    return app._fallback_brief({"destination": "the Ferry Building", **ctx})


def test_clear_trip():
    b = brief(mode="drive")
    assert b["risk"] == "none" and b["recommendation"] == "No action needed."


def test_heavy_traffic_is_medium_risk_with_leave_by():
    b = brief(mode="drive", traffic_delta_min=12, leave_by_text="8:21 AM")
    assert b["risk"] == "medium" and b["recommendation"] == "Leave by 8:21 AM."


def test_rain_matters_more_on_foot():
    rain = {"alerts": ["Rain likely."]}
    assert brief(mode="drive", weather=rain)["risk"] == "low"
    assert brief(mode="walk", weather=rain)["risk"] == "medium"


def test_missed_connection_raises_risk():
    plan = {"steps": ["Take the N"], "live": ["You may miss the 30: the BART gets in at 8:24 AM"]}
    b = brief(mode="transit", transit=plan)
    assert b["risk"] == "medium" and "next option" in b["recommendation"]


def test_nearby_items_alone_are_no_risk():
    # 1:20 AM, nothing on the road, and the brief said "minor possible
    # friction" because a report sat within 2 km of the route. A note is not a risk.
    note = {"name": "Blocked sidewalk", "type": "report", "severity": "yellow", "reason": "1.4 km from route"}
    b = brief(mode="drive", disruptions=[note], traffic_delta_min=0)
    assert b["risk"] == "none" and b["headline"].startswith("Clear drive")
    assert "not expected to affect you: Blocked sidewalk" in b["why"]


def test_a_crash_on_the_route_is_still_high():
    crash = {"name": "Crash · I-80 E", "type": "incident", "severity": "red", "reason": "0.1 km from route"}
    assert brief(mode="drive", disruptions=[crash])["risk"] == "high"


def test_a_big_event_nearby_is_low_not_none():
    game = {"name": "Giants vs. Dodgers", "type": "event", "severity": "yellow", "reason": "Oracle Park"}
    assert brief(mode="drive", disruptions=[game])["risk"] == "low"


def test_long_term_work_zone_on_the_route_is_a_note():
    # 511 lists months-long work zones with no daily hours; being on one says
    # nothing about a crew being out. Crashes on the route still count.
    assert alerts.on_route_severity("construction", 0.1) == "yellow"
    assert alerts.on_route_severity("incident", 0.1) == "red"
    assert alerts.on_route_severity("incident", 1.5) == "yellow"
    assert alerts.on_route_severity("incident", 2.5) is None


def test_311_blocked_sidewalks_are_notes_with_honest_labels():
    import mock_data
    rows = [{"service_name": "Blocked Street and Sidewalk", "service_subtype": "blocked_sidewalk",
             "status_description": "Open", "requested_datetime": "2026-10-20T10:00:00",
             "address": "1 Main St", "lat": "37.79", "long": "-122.39"},
            {"service_name": "Blocked Street and Sidewalk", "service_subtype": "blocked_parking_space_or_strip",
             "status_description": "Open", "requested_datetime": "2026-10-20T10:00:00",
             "address": "2 Main St", "lat": "37.79", "long": "-122.39"}]
    response = mock.Mock(json=lambda: rows, raise_for_status=lambda: None)
    with mock.patch("mock_data.requests.get", return_value=response):
        found = mock_data.get_civic_events(37.79, -122.39)["events"]
    assert [e["name"] for e in found] == ["Blocked sidewalk", "Blocked parking space"]
    assert {e["severity"] for e in found} == {"yellow"}


def test_numbered_streets_read_like_the_signs():
    import mock_data
    assert mock_data.street_case("04TH ST") == "4th St"            # was "04Th St"
    assert mock_data.street_case("MISSION BAY BLVD SOUTH") == "Mission Bay Blvd South"
    assert mock_data.street_case("23RD ST") == "23rd St"


def test_the_headline_says_why_the_risk_is_not_none():
    # "Low risk" beside "Clear drive" read as a contradiction: the rating came
    # from traffic 5 min slower than usual, and the headline never said so.
    b = brief(mode="drive", traffic_delta_min=6)
    assert b["risk"] == "low" and "6 min slower" in b["headline"]
    late = brief(mode="transit", transit={"steps": [], "live": ["The N is running 6 min late"]})
    assert late["risk"] == "low" and late["headline"] == "The N is running 6 min late."


def test_a_service_notice_alone_is_not_a_risk():
    notice = brief(mode="transit", transit={"steps": [], "live": ["Muni alert: Parade on Wed., 11/4"]})
    assert notice["risk"] == "none" and "Parade" in notice["why"]


def test_meter_rules_at_the_time_you_arrive():
    import mock_data
    day = [{"starttime": "0:00", "endtime": "4:30", "scheduletype": "FREE"},
           {"starttime": "4:30", "endtime": "9:00", "scheduletype": "PRE", "timelimitminutes": "240"},
           {"starttime": "9:00", "endtime": "18:00", "scheduletype": "OP", "timelimitminutes": "240"},
           {"starttime": "18:00", "endtime": "22:00", "scheduletype": "OP", "timelimitminutes": "240"},
           {"starttime": "22:00", "endtime": "24:00", "scheduletype": "FREE"}]
    text = lambda sched, h: mock_data.meter_rule_at(sched, datetime(2026, 11, 17, h))["text"]
    assert text(day, 19) == text(day, 10) == "Paid until 10 PM · 4 h limit"
    assert text(day, 7) == "Free now · meters start at 9 AM"
    assert text(day, 23) == "Free for the rest of the day"
    assert text([{"starttime": "0:00", "endtime": "24:00", "scheduletype": "FREE"}], 13) == "Free all day"


def test_tow_away_hours_are_never_called_free():
    # Mission St downtown: the 3-6 PM tow-away lane isn't paid parking, and
    # treating "not paid" as "free" would have sent a car into it.
    import mock_data
    day = [{"starttime": "0:00", "endtime": "7:00", "scheduletype": "FREE"},
           {"starttime": "7:00", "endtime": "15:00", "scheduletype": "OP", "timelimitminutes": "120"},
           {"starttime": "15:00", "endtime": "18:00", "scheduletype": "TOW"},
           {"starttime": "18:00", "endtime": "24:00", "scheduletype": "FREE"}]
    rule = lambda h: mock_data.meter_rule_at(day, datetime(2026, 11, 17, h))
    assert rule(16) == {"paid": False, "blocked": True, "text": "No parking until 6 PM (tow-away)"}
    assert rule(9)["text"] == "Paid · 2 h limit · tow-away from 3 PM"


def test_an_ordinary_rush_hour_is_still_traffic():
    # 8:30 into the city: 44 min, 24 of it traffic, 4 worse than usual. The
    # app said "clear drive, 3 min slower" because the jam was the normal one.
    b = brief(mode="drive", eta_min=44, traffic_delta_min=4, traffic_min=24)
    assert b["risk"] == "low"
    assert b["headline"] == "Expect traffic to the Ferry Building: allow 44 min, about 24 of it traffic."
    assert alerts.traffic_phrase({"traffic_delta_min": 4, "traffic_min": 24}) == "about 24 min of it traffic (4 min worse than usual)"
    # The same drive at 1 AM stays clear.
    assert brief(mode="drive", eta_min=20, traffic_delta_min=0, traffic_min=0)["headline"].startswith("Clear drive")


def test_future_drives_are_forecast_on_a_utc_server():
    # Render's clock is UTC: at 10 AM Pacific it reads 6 PM, so a 1 PM drive
    # looked past and was priced with current traffic.
    asked = []

    def get(url, params=None, timeout=None):
        asked.append(params.get("depart_at"))
        route = {"duration": 1800, "duration_typical": 1800, "distance": 9000,
                 "geometry": {"coordinates": [[-122.4, 37.78], [-122.39, 37.79]]}, "legs": []}
        return mock.Mock(json=lambda: {"routes": [route]}, raise_for_status=lambda: None)

    now = datetime(2020, 1, 6, 10, 0)          # long past by any machine's own clock
    with mock.patch("scheduler.local_now", return_value=now), mock.patch("alerts.requests.get", side_effect=get):
        alerts.route((-122.4, 37.78), (-122.39, 37.79), token="t", arrive_by="2020-01-06T13:00")
    assert asked == ["2020-01-06T12:30", "2020-01-06T12:30", "2020-01-07T03:00"]


def test_traffic_phrase():
    assert alerts.traffic_phrase({"traffic_delta_min": 7}) == "7 min slower than usual"
    assert alerts.traffic_phrase({"traffic_delta_min": 1}) == "about usual for that time"
    assert alerts.traffic_phrase({}) is None


def test_itinerary_wording():
    cable = {"kind": "transit", "line": "PH", "line_name": "Powell-Hyde Cable Car", "vehicle": "Cable car",
             "from_stop": "Powell St", "to_stop": "Hyde St", "stops": 1}
    # Not "Powell-Hyde Cable Car cable car", and "1 stop", not "1 stops".
    assert alerts.describe_segment(cable) == "Take the PH Powell-Hyde Cable Car from Powell St, 1 stop, get off at Hyde St"


def _game(start):
    return events._event("tm", "x", "Warriors vs. Lakers", "Chase Center", 18_000, 37.7680, -122.3877, start)


def test_events_only_during_their_busy_window():
    game = _game(datetime.fromisoformat("2030-01-15T19:30:00-08:00"))
    drawn = {"coords": [(-122.4056, 37.7785), (-122.3950, 37.7740), (-122.3893, 37.7786)], "eta_min": 15}
    with mock.patch("events.upcoming", return_value=[game]):
        evening = alerts.events_on_route({"next_at": "2030-01-15T18:30"}, drawn, "drive")
        noon = alerts.events_on_route({"next_at": "2030-01-15T12:00"}, drawn, "drive")
        transit = alerts.events_on_route({"next_at": "2030-01-15T18:30"}, drawn, "transit")
    assert evening and evening[0]["severity"] == "red" and "heavy traffic" in evening[0]["reason"]
    assert noon == []
    assert "crowded trains" in transit[0]["reason"]


def test_only_big_venues_count():
    assert events._venue("Chase Center") == ("Chase Center", 18_000)
    assert events._venue("The Chapel") is None


def test_ticketmaster_parsing_skips_small_cancelled_and_untimed():
    now = datetime.now().astimezone()
    stamp = (now + timedelta(days=1)).astimezone().strftime("%Y-%m-%dT%H:%M:%SZ")
    def ev(name, venue, status="onsale", timed=True):
        return {"id": name, "name": name, "url": "u",
                "dates": {"start": {"dateTime": stamp} if timed else {}, "status": {"code": status}},
                "classifications": [{"segment": {"name": "Music"}}],
                "_embedded": {"venues": [{"name": venue, "location": {"latitude": "37.768", "longitude": "-122.387"}}]}}
    page = {"_embedded": {"events": [ev("Big show", "Chase Center"), ev("Bar gig", "The Chapel"),
                                     ev("Called off", "Chase Center", "canceled"), ev("TBA", "Chase Center", timed=False)]},
            "page": {"totalPages": 1}}
    response = mock.Mock(status_code=200, json=lambda: page, raise_for_status=lambda: None)
    with mock.patch("events.requests.get", return_value=response):
        found = events._ticketmaster("key", now)
    assert [e["name"] for e in found] == ["Big show"]


def test_weather_is_asked_once_per_neighbourhood():
    import os
    import mock_data
    mock_data._weather_cache.clear()
    day = {"city": {"timezone": 0}, "list": [{"dt": 1797940800, "weather": [{"main": "Rain", "description": "light rain"}],
                                               "main": {"temp": 55}, "wind": {"speed": 5}, "pop": 0.8}]}
    response = mock.Mock(json=lambda: day, raise_for_status=lambda: None)
    with mock.patch.dict(os.environ, {"OPENWEATHER_API_KEY": "k"}), \
         mock.patch("mock_data.requests.get", return_value=response) as asked:
        for _ in range(3):
            out = mock_data.get_weather_at(37.79, -122.39, "2026-12-22", 0, 23)
    assert asked.call_count == 1 and "error" not in out
    mock_data._weather_cache.clear()
