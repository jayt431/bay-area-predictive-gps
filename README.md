# Bay Area Predictive GPS

[![Tests](https://github.com/jayt431/bay-area-predictive-gps/actions/workflows/tests.yml/badge.svg)](https://github.com/jayt431/bay-area-predictive-gps/actions/workflows/tests.yml)

**A map app that tells you about trouble before you leave, not after you're in it.**

Google Maps and Waze are excellent at the traffic in front of you. This looks
at the trip you're taking *tomorrow*: the Warriors game letting in as you
arrive, the rush hour you'll sit in, the cancelled bus, the rain. It rates the
trip, says why, and sends the answer to your phone the evening before.

**[Try the live demo →](https://bay-area-predictive-gps.onrender.com)** No
sign-up. It starts from a sample address in SoMa, or from where you are if you
allow location.

![Planning a drive to Chase Center on a game night. The forecast is high risk because of the Warriors game, and parking recommends a garage.](docs/images/game-night.jpg)

| Honest about traffic | Transit across 41 agencies | Which lane to be in |
|:---:|:---:|:---:|
| <img src="docs/images/rush-hour.jpg" width="250" alt="An evening drive to Berkeley: allow 39 minutes, about 19 of it traffic"> | <img src="docs/images/transit.jpg" width="250" alt="Transit options to Golden Gate Park with the 5R, N and 5"> | <img src="docs/images/lanes.jpg" width="250" alt="Lane guidance on Van Ness: use the left 3 lanes of 4"> |

## What it does

- **Forecasts your trip.** One verdict from no risk to high risk, built from
  predicted traffic, big events, live highway incidents, transit delays and
  the weather at your destination. "No risk" has to mean it, so things that
  can't slow you down are never counted.
- **Reaches you first.** Put trips on a schedule or link a calendar. You get a
  push notification the evening before, then "time to go" 10 to 20 minutes
  before you need to leave, re-planned with live conditions.
- **Plans four ways to travel.** Drive, walk, bike and transit, with up to five
  stops, leaving now, leaving later or arriving by a time.
- **Navigates.** Follows your phone's GPS, shows which lane to be in, and
  re-routes if you leave the route.
- **Keeps score.** Each forecast is compared with conditions at departure, and
  you can mark whether it was right and whether it changed your plans.
- **Helps at the other end.** Garages by name, and the meter rules for when
  you arrive, tow-away hours included.

It installs on a phone from the browser. There's no app store version.

## How it works

```mermaid
flowchart LR
  subgraph Live data
    MB[Mapbox<br/>routes, traffic, search]
    T5[511 SF Bay<br/>timetables, delays, incidents]
    EV[Ticketmaster, MLB<br/>big events]
    OT[OpenWeather, DataSF<br/>weather, meters, 311]
  end
  CRON[cron-job.org<br/>every 10 min] --> APP
  MB & T5 & EV & OT --> APP[Flask app on Render]
  APP <--> DB[(Postgres<br/>schedule, forecasts)]
  APP --> WEB[Map page<br/>Mapbox GL JS]
  APP --> PUSH[Web Push<br/>to your phone]
  GH[GitHub Actions] -->|nightly timetables| APP
```

The forecast on screen and the one in a notification come from the same
function, so they can't disagree. Every data source can fail without taking
the app down: a missing key or an outage switches off one feature.

## The interesting parts

**A transit planner from scratch.** Google's terms don't allow its transit
directions on another company's map, so this has its own: a
[RAPTOR](https://www.microsoft.com/en-us/research/publication/round-based-public-transit-routing/)
search over open timetables from 41 agencies, about 20,000 stops and 3.6
million stop times, with up to two transfers. It runs forwards ("leave now")
or backwards ("arrive by 9"), with live delays and cancellations laid on top.
Compact arrays keep it inside a 512 MB free server.
[`transit.py`](transit.py), [`realtime.py`](realtime.py)

**"Three minutes slower than usual" was true and useless.** An 8:30 AM drive
over the Bay Bridge is normally a jam, so comparing it with "usual" hid 25
minutes of traffic. Drives are now measured against empty roads too.

**False alarms cost more than misses.** At 1:20 AM the app warned about "minor
friction" on deserted streets. The cause was city reports titled *Blocked
Street and Sidewalk*. Every open one that month was a blocked sidewalk or
parking space, so they no longer affect the rating.

**Some numbers aren't worth showing.** I tried to estimate how hard a street is
to park on from the city's meter payments. It put Valencia Street at 7% full on
a Saturday, so the app shows the rules and says nothing about availability.

[PROJECT-NOTES.md](PROJECT-NOTES.md) tells these stories in full, along with
the other bugs and trade-offs, in plain English.

## Run it yourself

You need Python 3.9 or newer and a free [Mapbox](https://account.mapbox.com)
token.

```bash
git clone https://github.com/jayt431/bay-area-predictive-gps.git
cd bay-area-predictive-gps
python3 -m venv venv
./venv/bin/pip install -r requirements.txt
MAPBOX_TOKEN=pk.your_token ./venv/bin/python app.py
```

Open http://127.0.0.1:5050. Maps, routes, transit timetables, parking and
Giants home games work with just that token. Each of these adds more:

| Variable | Adds |
|---|---|
| `TRAFFIC_511_TOKEN` | Live highway incidents and transit delays ([511.org](https://511.org/open-data)). Without it, highway incidents are sample data |
| `OPENWEATHER_API_KEY` | Weather in the forecast |
| `TICKETMASTER_API_KEY` | Concerts, Warriors, 49ers, Sharks |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Push notifications |
| `DATABASE_URL` | Postgres instead of a local SQLite file |
| `SCHEDULE_PASSCODE`, `CRON_SECRET` | Locks the schedule and the alert job. **Set both on any public server** |
| `ANTHROPIC_API_KEY`, `NEWSAPI_KEY` | Claude writes the forecast, with local headlines. Off in the live demo, which uses the built-in rules |

Run the tests with no keys and no network:

```bash
./venv/bin/pip install -r requirements-dev.txt
./venv/bin/python -m pytest -q
```

## Where things are

| | |
|---|---|
| [`app.py`](app.py) | The web server, the forecast rules and the 10-minute clock |
| [`templates/index.html`](templates/index.html) | The whole map page |
| [`transit.py`](transit.py), [`realtime.py`](realtime.py), [`gtfs_build.py`](gtfs_build.py) | Transit planner, live delays, timetable builder |
| [`alerts.py`](alerts.py), [`scheduler.py`](scheduler.py), [`calendar_sync.py`](calendar_sync.py), [`push.py`](push.py) | Planning scheduled trips and notifying you |
| [`events.py`](events.py), [`mock_data.py`](mock_data.py) | Events; and weather, incidents, 311 and parking (the name is left over from the first version) |
| [`agent.py`](agent.py), [`run_scenarios.py`](run_scenarios.py) | Where it began: a command-line Claude agent, still runnable |
| [`tests/`](tests) | Mostly named after the bug each one prevents |

## Honest limits

- **One user.** One schedule behind one passcode. No accounts.
- **The page must stay open to navigate.** No background GPS or CarPlay; that
  needs a native app. GPS navigation has been tested with simulated positions,
  not yet on a real drive.
- **It can't foresee a crash.** Tomorrow's traffic is a forecast from typical
  patterns, which is why "time to go" checks again.
- **Accuracy isn't proven yet.** The app logs how its forecasts turn out, but
  there's no number worth quoting so far.
- **Parking rules and 311 reports cover San Francisco only.**
- **Not for commercial use as it stands.** Ticketmaster, MLB and Mapbox terms
  would each need revisiting.

## Credits

Built by Jaret Lee with [Claude Code](https://claude.com/claude-code). Traffic
incidents and transit data from [511 SF Bay](https://511.org). Maps, routing
and search by [Mapbox](https://www.mapbox.com). Parking and 311 data from
[DataSF](https://datasf.org).
