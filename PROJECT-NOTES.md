# Project Notes — Bay Area Predictive GPS

**A plain-English companion to this project.** `CLAUDE.md` is the technical
reference written for AI agents working on the code. This file is written for
*you*: what the project is, how it actually works, what went wrong and how it
was diagnosed, and how to explain any of it to another person.

Upload this file into a Claude conversation and ask questions about anything in
it. It is meant to be talked through, not just read.

**Last updated:** 2026-12-14 · **Live:** https://bay-area-predictive-gps.onrender.com ·
**Repo:** github.com/jayt431/bay-area-predictive-gps

---

## 1. What this project is

A GPS that tells you about problems on your route **before you leave**, instead
of while you are already stuck in them.

Google Maps and Waze are *reactive*: they notice traffic once it exists. The
premise here is that most disruption is knowable in advance — a concert lets out
at 10pm, construction is scheduled weeks ahead, a protest has a permit, rain is
forecast. If the app knows your trip in advance, it can warn you the evening
before.

The long-term goal is global. The Bay Area is the first region because it is
local, easy to verify by eye, and has unusually good open data.

---

## 2. How it works, end to end

Follow one trip through the system:

1. **You pick a destination.** The browser asks Mapbox to turn "Ferry Building"
   into coordinates, then asks Mapbox Directions for a route — driving,
   walking, and cycling at once, so the Drive / Walk / Bike tabs each show
   their own time.
2. **The browser checks the route against a pool of known disruptions.** The
   server hands it every active disruption in the region; the browser measures
   each one's distance from the route line. Within 0.5 km is red, within 2 km is
   yellow, anything further is ignored.
3. **Parking is looked up at the destination** — real metered street locations
   from San Francisco's open data, plus parking garages read out of the map's own
   tile data.
4. **The assembled trip is sent to the server** (`POST /api/brief`), which adds
   live weather for the destination and recent local headlines, then produces one
   alert: a risk level, a headline, the reasoning, and one recommendation.
5. **If the trip is on your schedule**, a clock that ticks every 10 minutes
   does all of the above without a browser open and sends you the result as a
   phone notification — the evening before a morning trip, or that morning for
   a later one.

The important structural idea: **every data source is normalized to the same
shape.** Swapping a fake source for a real one means rewriting one function's
body and nothing else.

---

## 3. What is real and what is invented

Being able to say this precisely is worth more than claiming everything is live.

| Source | Status | Where it comes from |
|--------|--------|---------------------|
| Routing, geocoding, map tiles | **Real** | Mapbox |
| Weather | **Real** | OpenWeather 5-day/3-hour forecast |
| Local news headlines | **Real** | NewsAPI |
| Metered street parking | **Real** | DataSF (every SFMTA meter) |
| Parking garages | **Real** | Read from Mapbox map tiles in the browser |
| Blocked streets / civic events | **Real** | San Francisco 311 |
| Highway incidents & construction | **Real** | 511 SF Bay (Open511), live in production |
| Parking availability | **Removed** | No live curb feed exists; a guess shown as data was worse than nothing |
| Break-in risk | **Removed** | Was invented and shown as a warning; real path is SFPD incident data |
| Events (concerts, games) | **Real** | Ticketmaster (concerts, Warriors, 49ers…) and MLB (Giants), big venues only |
| Transit directions | **Real** | Our own planner over every Bay Area agency's schedules (511) — up to two transfers, scheduled times |
| Traffic | **Real** | Mapbox live and predicted traffic, compared with what's usual for that hour |
| The AI trip brief | **Off by choice** | Needs a paid Anthropic API key; see §7 |

Everything degrades rather than breaking. A missing key removes one feature; it
never takes down the app.

---

## 4. What got built, and why

In the order it happened.

### Live weather and news reached the brief
The two genuinely live sources were only wired into an older command-line
version, never into the map people actually use. The brief was reasoning over
disruptions and parking alone. **Why it mattered:** the whole pitch is synthesis
across sources, and the user-facing surface was synthesizing two of them.

A follow-up fixed the forecast location: it was reading weather at *home* rather
than the destination. Over a cross-city trip in San Francisco those genuinely
differ — fog in the Sunset, sun in the Mission.

### Real highway disruptions (511 SF Bay)
The red/yellow route alerts — the app's headline feature — were entirely
invented. 511.org publishes real incidents and construction for all nine Bay
Area counties.

**The design constraint that shaped it:** 511 allows only 60 requests per hour.
But one request returns the *whole region*, and the browser already filters by
route. So the server fetches once every two minutes and serves every visitor
from that cached copy — 30 requests an hour, half the limit, regardless of how
many people use the site.

**The insight worth repeating to someone:** 511.org implements **Open511**, an
open standard. The same code works against 511NY, 511GA, Ontario, Idaho, Alaska,
and British Columbia with a different address and key. This was not an
integration with one city — it was an integration with a protocol, which is what
makes the global ambition plausible.

### The scheduler
The app only knew about a trip when you asked for a route. The scheduler is what
makes the actual promise possible: knowing the trip in advance so the warning can
arrive beforehand.

Two ways in. **Manual:** pick a destination, a time, and which weekdays it
repeats. **Calendar:** paste the secret calendar link that Google, Apple, and
Outlook all publish, and events with a location become scheduled trips.

**The panel is a month calendar.** The first version was a single form with day
buttons *and* a date box, where picking a day silently greyed the date out —
"repeats weekly" and "happens once" were two modes jammed into one form with no
visible switch, and it read as broken. It was rebuilt the way Google and Apple
Calendar already work, so there is nothing new to learn: a month grid with a dot
on each day that has a trip (teal for ones you added, blue for imported), click
a day to see it, and "+ Add trip" opens a form that asks *where*, a date, an
"arrive by" time, and a **Repeat** dropdown — doesn't repeat, weekly, every
weekday, or custom days. The place is searched inside the form, so you no longer
have to route to it on the map first.

The grid is drawn entirely in the browser from the trips the server already
returns, so this needed no database change. One consequence: a repeating trip
has no start date stored, so it is drawn from today forward. Calendar imports
now look about two months ahead instead of two weeks, so the month view is not
empty past the first fortnight.

See §6 for why calendars work this way rather than through "sign in with
Google."

### A clock that keeps time
Alerts used to go out from one nightly job on GitHub's free scheduler. It was
the weak link in the whole promise: the first runs started six and a half
hours late, runs are sometimes skipped, and GitHub switches the job off after
60 days without activity in the repository. It also meant everything happened
once a night, so a "leave now" alert was impossible.

Now a free outside scheduler (cron-job.org) knocks on the app every 10
minutes (`POST /api/tick`). Each knock asks "is anything due?":

- **Alerts go out at a chosen time.** A trip before noon is announced at 8 PM
  the evening before; a trip from noon on, at 7 AM that morning. Each is sent
  once. If sending fails, it tries again an hour later rather than every 10
  minutes.
- **The calendar refreshes itself** every 6 hours. Before, imported events
  only updated when you pressed "Sync now".
- **The knocking keeps the app awake.** Render's free tier sleeps after 15
  idle minutes and takes about a minute to wake, which is what made the first
  visit of the day slow. Supabase pauses a free database after a week of
  quiet. Regular ticks prevent both.

Two smaller changes came with it. The server now handles four requests at
once instead of one, and lets a request run two minutes instead of 30
seconds — before, a slow tick (re-reading a calendar) would have frozen the
map for everyone, or been cut off halfway. And the knock's reply only counts
things ("1 sent, 2 waiting"), never names trips, because cron-job.org keeps a
history of replies on its own website. The old GitHub job stays as a nightly
backup that knocks on the same door; knocking twice can't send anything twice.

`/api/health` shows `last_tick`: when the clock last ran and what it did. If
that time is old, the outside scheduler has stopped.

Set up and confirmed on 2026-10-26: ticks arrived at 10:10 and 10:20 PM.

### Time to go
The evening alert says what tomorrow looks like. The second notification
arrives 10 to 20 minutes before you need to leave, for example:

> **Work: leave in 14 min (8:41 AM)**
> The N is running 4 min late. Take the N Judah from Church St (8:47 AM)…

or, for a drive, "25 min drive, 6 min slower than usual."

How: for every trip in the next three hours, the clock works out when you
have to leave and re-checks every half hour, since traffic and delays shift.
When that time is about 20 minutes away it plans once more with live data —
live traffic, live train and bus positions — and sends one notification. If
the clock somehow reaches it more than five minutes after you should have
left, it stays quiet rather than nagging. It replaces the evening alert on
your lock screen instead of piling up.

Two things the first real test caught. Transit times came back with a time
zone attached and the clock's didn't, and Python refuses to compare those —
so the very first transit "leave now" crashed; now they're made the same.
And the first message led with Muni's notice about the Valkyries parade on
*Wednesday*, for a trip that afternoon. Service notices now stay in the full
brief; the lock-screen line only carries what changes the next 20 minutes —
a delay, a cancellation, a missed connection.


### Which lane to be in
In navigation, a card now slides in over the map before each turn: the lanes
drawn as road markings, the ones you can use lit up, and a plain line such as
"Use the left 3 lanes of 4". Merges, ramps, exits and forks get a tag
(MERGE, EXIT, FORK…) and a card even where there's no lane data, so a freeway
split never comes as a surprise. During the simulated drive it counts down
("In 0.3 mi"); stepping through the directions, it shows the lanes for the
turn on screen.

The lane data comes from Mapbox, which knows the lane layout of most major
streets and freeways — on one Alameda → Golden Gate drive, 16 of 20
maneuvers had it. One detail made the design: Mapbox attaches a turn's lane
layout to the stretch of road *before* the turn, which is exactly when a
driver needs it. The first version drew each arrow by rotating a straight
one, which pushed left and right turns off the edge of their box; they are
now drawn as proper turn markings.

### Navigating with your phone's real GPS
Navigation used to be a simulation: a dot gliding along the route on a
compressed timeline, useful for demos and nothing else. Now it follows where
you actually are.

The browser on every device — iPhone, Android, tablet, laptop — can report
its location continuously once you allow it, so one piece of code covers all
of them; there's no separate iPhone or Android version to build. On a phone,
tapping Start trip turns it on by itself. Each position is matched to the
nearest point on the route, which tells the app how far along you are: the
banner shows the next turn and how far it is ("In 400 ft · Turn left onto
Lombard"), the lane card appears before it, and the arrival time updates as
you go. Wander off the route for three readings in a row and it plans a new
one from where you are; one stray reading, in a tunnel say, doesn't trigger
it. It keeps the screen on while navigating and stops itself when you arrive.

The limit is the browser itself: the app has to stay open on screen. Phones
pause web pages in the background, so there's no navigating with the screen
off, and no CarPlay or Android Auto — those need a native app.

It was tested by feeding the page fake positions — along the route, a 300 m
detour that triggered a reroute, and arrival — but not yet on a real drive.
The test also caught a leftover from the false-alarm fix: the navigation
banner still warned "Blocked sidewalk ahead" while driving. Navigation now
uses the same rule as the risk level — only things that can slow you.

### One panel, and the forecast up front
The app worked but looked scattered: with a route open there were four
separate panels in four corners, the destination was written twice, and on a
phone you had to scroll inside the route sheet to reach the forecast and the
Start button — the two things the app is for. Counting the styles explained
the untidy feeling: 13 different text sizes, 11 different corner roundings and
about 49 colours, each chosen on the day its feature was built.

The redesign changes no features. There is now one side panel: where from and
where to at the top, then either your day or the route. Your day is new —
"Coming up" lists your next scheduled trips with their forecast, or when the
forecast is due, and tapping one plans it. In a route, the forecast is a block
coloured by risk sitting directly above Start trip, and on a phone everything
you need fits without scrolling; the planning controls follow. Every text
size, corner and colour now comes from one short list, which is what makes the
panels look like one app. Buttons read like words instead of all-capital code.
The minor notes on the map are small grey dots, so the map no longer shows
orange warning pins beside a card saying "no risk".

It was built on a separate branch with a bookmark of the old version, so it
could be compared and thrown away without touching the live site.

### Planned trips had no forecast at all
Testing the redesign turned up something that had been broken for weeks:
with "Leave at" or "Arrive by", the forecast simply didn't appear. The page
sends the planned time without a time zone, the server's clock has one, and
Python refuses to compare the two — so the server crashed on every such
request and the page quietly hid the empty block. It went unnoticed because
the block vanishing looked like "nothing to say". Fixed in one line, with a
test, and sent live straight away rather than waiting for the redesign.

The redesign also showed "Low risk" beside "Clear drive", because traffic
five minutes slower than usual raised the rating without changing the
headline. The headline now always says why the rating isn't "none", and a
transit agency's general notice no longer raises it.

### "Three minutes slower" at rush hour
Jaret had an 8:30 AM trip into the city and the app said about three minutes
of extra traffic, which anyone who drives the Bay Bridge knows is wrong. The
drive time was right (44 minutes); the sentence was misleading. The app
compared the drive with what's *usual at that hour*, and the usual is already
a jam. The same drive on empty roads takes 20 minutes. Now the forecast
measures against empty roads and says "Expect traffic: allow 44 min, about 25
of it traffic".

Checking it turned up a second fault. The server's clock runs on London time,
so a drive leaving within the next eight hours looked like it was in the past,
and was priced with the traffic right now instead of a forecast.

How any of these apps know about traffic: phones. Google, Apple and Waze see
millions of phones moving and measure how fast each road is going; Mapbox,
which this app uses, gets the same kind of data from apps built on it.
Tomorrow's traffic is a forecast from past weeks at that hour. None of them
can know about tomorrow's crash, which is why the "time to go" message checks
again with live traffic just before you leave.

### Parking you can actually use
The parking list gave five streets and a number of spaces. The numbers were
real meters but useless: they included meters that are switched off and spaces
for trucks and motorcycles, and said nothing about whether one would be free.
Now it leads with garages by name and the walk from each, then shows what the
rules will be on nearby streets when you arrive: paid until when, free, or no
parking. That last one matters — near Salesforce Tower, Mission St is a
tow-away zone until 9 AM.

What it doesn't show is how hard a street is to park on. The city publishes
every meter payment, so two ways of working it out were tried: how many meters
are paid, and how much people pay. Both gave answers anyone local would laugh
at (Valencia St on a Saturday: 7% full), probably because many drivers don't
pay. A wrong "easy to park" is worse than none. The one warning it does give
is when a game or concert is on at the destination.

### Ten visits and you're locked out
Found while taking pictures for the README: the app counted every page load
without a passcode as a *wrong* passcode. Open it ten times in fifteen minutes
and it refused the right one too. The lock exists to stop guessing, and
sending nothing isn't a guess, so only real wrong answers count now.

### The alerts that never went out
The most serious bug so far, and the quietest. The Mapbox key on the live site
is locked to the website's address, which stops anyone else using it. But the
alerts aren't planned by the website in someone's browser; they're planned by
the server, and to Mapbox the server looked like a stranger. Every request
was refused. So on the live site, no scheduled drive, walk or bike trip could
be planned, and no alert for one ever arrived.

It hid for weeks because it worked perfectly on a laptop, where the key has no
lock, and because the server treated "refused" like "no route found". The fix
is a second key that only the server holds. The health page now has a
`server_routing` line that says `refused` out loud. The lesson: check a
feature where it really runs, not only where it's built.

### Keeping score
The honest question about this app is whether its forecasts are any good, and
whether they ever change what you do. Until now there was no way to answer
that except by feel. The prediction log answers it with evidence.

Every alert that reaches your phone records what it forecast: the risk, the
headline, how long the trip should take, and when to leave. At the moment
you're due to leave, the clock plans the trip once more with what's actually
happening — live traffic, live train delays — and records that. Then the
Schedule panel's **How did we do?** list shows each trip side by side
("Forecast: low risk · 25 min — At departure: 31 min, traffic 7 min slower")
with three buttons, *As predicted*, *Worse*, *Better*, and a *Changed my
plans* checkbox.

The scorecard on top counts four things: how often the travel time was right
within five minutes, how many warnings were sent, how many of those you rated
"better" (false alarms — the thing the 1:20 AM sushi trip was), and how many
times an alert changed your plans. That last number is the one that decides
whether to keep going: the plan is three weeks of daily use, and if alerts
changed your plans five or more times, the problem is real.

A note on "actual": it's what the roads and trains were doing when you left,
measured by the same sources, not a GPS trace of your trip. It measures the
forecast, not your driving.
### Choosing how you travel
A route card with Drive / Walk / Bike tabs, each showing its travel time. It is
more than a different line on the map, because the mode changes what matters:

- **Parking** appears only when driving.
- **Disruptions** are still measured against the route, but a walking route
  never runs along the freeway, so highway crashes drop out on their own —
  while a blocked sidewalk on the walking route is exactly what should show.
- **The brief** knows the mode. Rain on a walk or bike ride raises the risk
  and suggests a rain layer instead of "allow extra time".
- **Scheduled trips** remember their mode, so the night-before alert routes
  the way you will actually travel.

### Transit directions
The Transit tab gives the step-by-step a rider needs: *walk 4 min to Powell St
→ take the BART train toward Antioch, board at Powell, 2 stops, get off at
Embarcadero → walk 5 min*. Each line shows as a badge in its own colour (the N
in Muni blue, BART in yellow), the ride is drawn on the map in that colour with
the walks dashed, and when there is more than one way to go, the options are
listed with their times so you can switch between them.

Mapbox has no transit directions at all. **The planner is our own**, running
over the schedules every Bay Area agency publishes through 511 — 41 of them,
from Muni and BART to AC Transit, SamTrans, VTA, Golden Gate, the ferries,
SMART and the SFO AirTrain — on the same token that already feeds the traffic
alerts. Trips like *BART to 12th St, then the AC Transit 12 to Jack London
Square*, or *Golden Gate Transit to SMART up to Santa Rosa*, now plan.

**How it works, in plain terms.** Transit agencies publish their whole system
as open data (a format called GTFS): every stop, the exact shape of every line,
and every scheduled trip. Muni alone is about 1.3 million "this bus is at this
stop at this time" entries; the whole Bay Area is over three million. A build
step squeezes them into 7.7 MB by noticing that most trips repeat the same list
of stops — store the list once, then only the times. When you ask for
directions:

1. Find the stops within a short walk of home and of the destination.
2. Find the lines that pass a stop near home and *later* a stop near the
   destination.
3. For each, find the next trip running today that you can walk to in time.
4. Keep the best option per line, fastest first.

**Transfers.** Up to two changes of line — for example the 45 bus to 4th &
King, then Caltrain to Palo Alto — with a "Change at 3rd St & Bryant St · 7
min wait" line between rides. This uses **RAPTOR**, the algorithm real transit
planners use, and the idea is simple enough to explain:

- *Round 1:* from the stops near home, ride every line that passes them and
  note the earliest you could reach every stop in the city with one ride.
- *Round 2:* from every stop round 1 reached (plus a short walk to nearby
  stops, and two minutes to make the connection), ride again. Note anywhere
  you now reach earlier.
- *Round 3:* once more. Stop there — three rides covers the Bay Area.

Each round only keeps a trip if it beats every earlier round, so you see a
transfer only when it actually saves time (at least five minutes over the best
single ride). For "arrive by 9:00" the same search runs backwards from the
destination — the code mirrors the timetable (reversed stops, negated times)
instead of keeping a second copy of the algorithm.

One check made it trustworthy: finding "the next bus" quickly assumes buses on
a line never overtake each other within a day. That was tested against the
real timetables before relying on it — zero overtakes on any line.

**Why not Google, which was built first.** Google's Routes API was wired in,
then removed before a key was ever set, because its terms forbid using it
"with or near a non-Google Map" — and this app's map is Mapbox. Open data has
no such rule, costs nothing per request, and is the same data that carries
live delays. The lesson: read the terms of a data source before building on
it, not after.

**Two decisions worth being able to explain:**

- **Street problems are ignored for the underground parts.** A crash on Market
  Street cannot delay a BART train in the tunnel beneath it, so disruptions are
  matched only against the walking, bus and streetcar parts of a trip — each
  separately, because joining them would draw a fake straight line across the
  tunnel and catch everything along it.
- **A scheduled transit trip becomes "leave by".** The planner searches
  backwards from the trip's time for the last ride that gets you there, so the
  alert can say "Leave by 9:00 AM, take the N Judah from Powell" — the transit
  version of the leave-by time from the roadmap.

**It won't offer a bus for one stop** when walking is about as fast — it says
so instead.

**The schedules refresh themselves.** Each agency publishes new timetables on
its own rhythm — VTA every few weeks, most every few months. Every night a
GitHub Action asks 511 one question, "which agencies published something new
since last time?", downloads only those (usually none), rebuilds just their
files, checks the result, and commits — which redeploys the site. Three design
choices make that work:

- **One file per agency.** A new Muni timetable is a Muni-sized commit, not a
  rebuild of the whole region; the repository doesn't balloon.
- **Ask before downloading.** The 511 token allows 60 requests an hour and the
  live site's traffic alerts use the same one. Forty downloads a night would
  eat most of that; one question plus the occasional download doesn't.
- **Reproducible output.** The same timetable always produces byte-identical
  files, so "nothing changed" is exactly "no commit".

If a major agency fails, or one is three days from running out with nothing
newer, the job goes red and the previous schedules stay live. Getting close
(two weeks) is only a yellow warning — VTA's feeds normally run out about three
weeks after they're published, and a two-week alarm would have been red every
time.

### Traffic, and when to leave
Driving times used to assume empty roads — Mapbox's plain driving profile has
no traffic in it. They now come from its traffic-aware profile, which gives
two numbers: how long the drive takes *now*, and how long it *usually* takes at
this hour. The difference is the useful part: the route card says "▲ 6 min
slower than usual right now", and ten minutes or more makes the brief warn.

For a scheduled drive the question is different: not "how bad is it now" but
"what will it be like when I leave tomorrow". The traffic profile can predict
for a departure time, but it quietly ignores an *arrival* time — ask "arrive
by 9:00" and it answers with right-now traffic. So the server asks twice:
first "if I left at 8:30, how long?", then "if I left exactly that long before
9:00, how long?" — which lands on the traffic you'll really meet, and gives the
email a real **"Leave by 8:41 AM"**. Driving now has the same leave-by answer
transit got earlier.

### Search that finds businesses
Searching "Crunch" on the phone found nothing. The search box used Mapbox's
original geocoder, which is built around addresses and knows very few
businesses — the same weakness that couldn't find "Salesforce Tower" early on.
It now uses Mapbox's **Search Box**, which is built for places: "Crunch" shows
the Crunch Fitness gyms with how far each is, and tapping the "Crunch" brand
lists all of them nearest first (3rd St 0.5 mi, Polk St 1.6 mi, Union St…).
"Coffee" does the same for cafés. Distances are from wherever you're starting
— home or your current location. All three search boxes (destination, From,
and the schedule's "Where") use it.

Two things worth knowing. **Cost:** Mapbox counts one search — however many
letters you type, plus the pick — as a single "session"; 500 a month are free,
then about $3 per thousand. **Licensing:** Mapbox's terms treat search results
as temporary; keeping them (saved places, scheduled trips) is fine for a
personal project but would need a proper agreement for a real product. If the
Search Box is ever down, the old address search quietly takes over.

### An app on your phone, with notifications
The site is now an **installable app**: on an iPhone, Safari → Share → Add to
Home Screen; on Android or desktop Chrome, an Install button. It opens full
screen with its own icon (the map's teal "you are here" dot).

The point of installing is **notifications**. The overnight alert used to be
an email that was never even switched on; now it's a buzz on your phone —
"Work · leave by 8:41 AM — Warriors game near your route" — sent to every
device you've turned notifications on for, in Schedule → This device. Email
still works too if it's ever set up.

How it works, in plain terms: when you turn notifications on, your phone's
push service (Apple's, or Google's on Android) gives the app a private
address for your device. The server keeps those addresses, behind your
passcode, and when an alert is due it sends an encrypted message to each one.
A pair of keys (called VAPID keys) proves the messages really come from this
server. Two details worth knowing:

- **The server only sends to real push services.** It makes a request to
  whatever address a device registers, so an arbitrary address could aim it
  anywhere; only Apple's, Google's, Mozilla's and Microsoft's are accepted.
- **iPhones only allow this for Home Screen apps.** That's Apple's rule, so
  the page tells iPhone users to add it to the Home Screen first.

It was confirmed on a real iPhone: added to the Home Screen, notifications
turned on, and the test notification arrived through Apple's push service.
(The desktop app's built-in browser couldn't test it — it can't run the
service worker that receives pushes — so the phone was the real test.)

It also tells you when to walk out the door — see "Time to go" below.

### Working on a phone
The page had no phone layout at all: on a phone-sized screen the schedule
panel ran off the left edge, the route card sat under the top buttons, and the
route card plus the search panel covered the whole map — you couldn't see the
route you'd asked for. The map's "zoom to the route" also used desktop
margins (380 pixels on the left), wider than the entire phone screen.

Now a phone gets one bottom sheet at a time — search, or the route once you
have one, with a × to go back — and the map stays visible above it. The top
buttons shrink to icons, panels open as full-width sheets, and inputs are big
enough that an iPhone doesn't zoom the page when you tap one. The map fits
the route into whatever space is actually left. Getting that right uncovered
two Mapbox quirks worth knowing: zoom margins are *remembered* by the map and
silently affect every later camera move (which would have shoved the
navigation view under the trip panel), and a route starts at the nearest
road, so the home dot can sit outside the route line and get hidden under the
sheet unless both ends are included.

One genuine bug fell out too: tapping a destination before the map had
finished loading crashed. On a slow phone connection that's an easy thing to
do. Picking now waits for the map.

### A test suite that runs on every push
Almost every bug this project hit was found by a check run once by hand and
then thrown away — so nothing stopped the same bug coming back. Those checks
are now a permanent suite of 93 tests that runs in about three seconds, needs
no keys and no internet, and runs automatically on GitHub on every push.

Most tests are named after the bug they guard: "the summary comes from the
most delayed ride" (it once said *running to schedule* while BART was 11
minutes late), "errors never contain the token", "same-line continuation is
one ride" (the 25 to Treasure Island). To check the tests actually work, two
of those old bugs were deliberately put back — the suite failed on both, then
passed again once they were removed. A test that can't fail is decoration.

### Real events — the point of the whole app
The pitch is "a Warriors game will jam your route tonight, and you'll know
before you leave." Checking the live site showed it never said anything like
that: the events in the code were sample data, and they only appeared when
the live traffic feed was *off*. Now events come from **Ticketmaster**
(concerts, Warriors, 49ers, Sharks, big shows) and **MLB's schedule** (Giants
home games, which Ticketmaster doesn't sell).

Two judgment calls make it useful rather than noisy:

- **Only big venues.** Ticketmaster lists every bar show in the region. A
  300-person gig doesn't move traffic; 18,000 people leaving Chase Center
  does. A short list of venues, each with its typical crowd, decides what
  counts — and bigger crowds count from further away.
- **Only at the right time.** An event clogs the roads around it for about two
  hours before it starts and an hour after it ends. A noon drive past Oracle
  Park on a night-game day is fine; a 6:30 drive isn't. The app only warns
  when your trip overlaps that window — and since the map now plans for any
  time, "arrive at Mission Bay by 7 tomorrow" warns about tomorrow's game.

For transit the warning changes: a game doesn't block BART's tracks, but it
fills its trains, so it says "expect crowded trains and buses".

### Where you start from
Every route used to start at one hardcoded spot in SoMa. Now a **From** row
sits above the destination: home, your current location (◎), or any place you
search. Picking somewhere else offers "Make this home".

Home is the most personal thing in the app, and the map is a public demo, so
the two are kept apart: everyone else sees the demo starting point, and your
real home — with your saved places — lives on the server behind the same
passcode as your schedule. The page only loads them once you've unlocked.
That also fixed something quietly wrong: the overnight alerts were planning
your scheduled trips from the demo spot, not from your home. And saved places
now follow you to other devices instead of living in one browser — which the
phone app will need.

**Your location is now the default start.** Opening the app asks where you
are (once) and starts trips from there, since that's where you actually leave
from. If the browser blocks location, it falls back to Home and says why
under the From box. Coming back to the app after moving more than about a
block re-plans from the new spot; mid-trip it leaves you alone.

### Swapping, and trips with several stops
**⇅ swaps** the start and the destination — the trip home from the gym is one
tap. **"+ Add stop"** turns a trip into a list: gym, then groceries, then
home. The route card shows each stop with when you'd reach it; drag the ⠿
handle to reorder, × to drop one, and the map numbers them. With several
stops, swap reverses the whole list, so the return trip visits them
backwards.

Driving, walking and biking are one request to Mapbox with the stops as
waypoints. Transit can't work that way — our planner goes from one place to
one place — so it plans each leg in turn, each leaving when the previous one
arrives (or, with "Arrive by", backwards from the deadline). The first test
of that failed in an instructive way: from SoMa, Safeway on King St is a
19-minute walk, the planner rightly said *walking is about as fast*, and that
one sensible answer sank the whole three-stop trip. Now such a leg simply
becomes a walk. Scheduled trips and alerts still have one destination each.

### Planning for later: Now, Leave at, Arrive by
The map used to answer only "if I left right now". The route card now has
**Now / Leave at / Arrive by** with a time picker, and every mode respects it:
driving asks for the traffic predicted at that hour, transit plans against
that day's actual timetable, and walking and biking simply count forward or
back. "Arrive at Jack London Square by 9:00 tomorrow" gives *leave 8:41 by car,
8:17 by transit*. The brief also takes the weather for when you'll actually be
travelling, not for now.

Testing it turned up the ferry problem again: Mapbox walked SoMa to Oakland
across the Bay on the Alameda Seaplane ferry *despite* being told to avoid
ferries — its filter catches some ferry routes and not others. So the app no
longer trusts the request alone: it checks every route it gets back, and one
with a ferry in it is refused. The Walk tab says "Needs ferry", which is the
truth, and Transit plans the ferry properly.

### Live delays
On top of the timetable, every ride now shows how it's actually running:
"On time", "11 min late · departs 10:46 PM", or "Cancelled", plus any service
alert on that line ("BART: expect 30-minute delays between Millbrae and Daly
City after 9 pm"). The top of the plan sums it up — "The Yellow line is
running 11 min late" — and, most usefully, it checks connections: if a late
train means you'd reach your bus after it leaves, it says **"You may miss the
72"**; if it just squeezes the change to a minute, **"Tight connection"**.

This comes from 511's live feeds — the same standard (GTFS-realtime) every
agency publishes, one request per agency returns every trip's predicted delay.
Matching it to our timetable needed ids the build had been throwing away (each
trip's and stop's id), so the schedules were rebuilt to keep them.

**The real constraint was the request budget.** The 511 token allows 60
requests an hour, and the map's traffic alerts already use up to 30. So every
511 call in the app is now counted in one place, live transit gets at most 25
an hour, predictions are reused for 90 seconds and alerts for 5 minutes, and
it only asks about agencies in a trip someone is actually looking at. When the
budget runs out, it shows slightly older data with its time ("Live as of 10:21
PM") rather than pretending. If the app ever gets real traffic, 511 grants
higher limits on request.

**A wording bug worth remembering:** the first version said "running to
schedule" while BART was 11 minutes late — because it judged by the *last*
ride, an AC Transit bus whose trip hadn't started reporting yet. Now the
summary comes from the most delayed ride, and a ride with no live data says
"Scheduled time · no live data yet" instead of looking on time.

### Privacy, persistence, and plumbing
Three fixes that came out of deploying it:

- **A passcode on the schedule.** The map is a public demo, but a schedule is a
  record of where you go and when you are not home.
- **A real database.** Alerts must work with the app closed, so the schedule
  cannot live in the browser.
- **One database connection per request** instead of one per call — see §5.

---

## 5. Problems hit, and how they were found

This section is the most useful one to be able to talk about. Anyone can list
features; being able to describe a diagnosis is what demonstrates you understood
the system.

### Parking silently stopped working
**Symptom:** clicking "Show on map" did nothing.

**Cause:** DataSF moved from `data.sfgov.org` to `data.sf.gov`. The old address
still redirects, but a redirected request carrying a `$select` parameter comes
back `403 Forbidden` — and `$select` is exactly what the meter query uses. It was
isolated by testing each query parameter separately: `$where` alone worked,
`$where` + `$limit` worked, `$where` + `$select` failed, five times out of five.

**The deeper lesson:** the frontend never checked for an error, so a dead backend
looked like a dead button. The fix was two parts — the new address, *and* making
the UI say which of two very different things happened: "this feed is down"
versus "there is genuinely no parking here."

### Then it still didn't work — for a completely different reason
The next test routed to **SFO**, which is in San Mateo County. SFMTA meters cover
San Francisco only, so the correct answer was zero results. Same symptom, totally
different cause. The button now greys out and explains the coverage limit.

### Flask was serving a cached page
A frontend change appeared to have no effect. Flask compiles templates once at
startup unless told otherwise, so edits were invisible until a restart. Worth
knowing because it makes you doubt a fix that was actually fine.

### Mapbox will geocode literally anything
Calendar import needs to turn a text location into coordinates. Unconstrained,
`"zzzqqq not a real place 99999"` resolved to **a village in Poland**. Worse,
`"Chase Center"` resolved to **"Chase Court, Fremont"** — a plausible-looking
wrong answer, because Mapbox's older geocoder has thin coverage of venue names.

**Why it was dangerous:** the map's search box has the same weakness, but a human
sees five suggestions and picks the right one. An unattended nightly import takes
the top hit with nobody watching. So the importer now refuses any match below a
confidence threshold and reports it as skipped. Practical consequence: calendar
events need street addresses, not just venue names.

**A second-order bug from the same area:** coordinates were being cached between
syncs, which meant a bad match was *permanent* — fixing the geocoder didn't repair
existing rows. Now every sync re-resolves.

### Postgres quietly rounded the coordinates
Written as `-122.3937`, read back as `-122.394`. The column type was `REAL`,
which in Postgres is a 4-byte float with about six significant digits. In SQLite,
`REAL` is 8 bytes — so this bug **could not appear in local testing**, only after
attaching a real database. About 30 m of error feeding 500 m thresholds.

### Four database connections per page
Opening a connection costs nothing against a local file and a lot against a
database in another state: measured at 654 ms to connect versus 81 ms per query
afterwards. One request was opening four. Now it opens one and reuses it.

### The 511 token was silently rejected in production
The variable was set, the health check confirmed it, and the live site kept
serving invented events. A bad token looked identical to a working one.

**The fix was diagnostic, not functional:** the disruptions endpoint now reports
whether data is live or mocked and, when mocked, why — `401 Unauthorized`, in
plain text, with the key redacted. The same class of invisible failure as the
DataSF outage, which had gone unnoticed for weeks.

**The actual cause, once it was visible:** a single missing digit in the value
pasted into the host's dashboard. Worth sitting with — the bug was trivial, but
finding it was impossible until the system was made to say what was wrong. The
diagnostic took longer to write than the fix, and that was the right trade.

### Alert emails had never been sent, and every check said fine
The docs listed the Resend key as set in production; `/api/health` said
`email_configured: false`. So no alert had ever been delivered. Two other things
hid it. The nightly job's last run was green, because the endpoint answers
"OK" whether or not any email went out — green meant only "the server replied".
And the job ran at about 1:30 AM, not 7 PM: GitHub started it six and a half
hours late.

**The fix, again, was making it loud:** a **Test** button next to the alert
email sends one message and shows Resend's own reason if it fails ("API key is
invalid", "you can only send to your own address"), and the nightly job now
fails — a red mark in GitHub — whenever any alert does not send. It runs at 23
minutes past the hour, off the slot GitHub is busiest in.

One care point: the repository is public, so the job's logs are too. It prints
counts only, never trip names or times.

### The 25 to Treasure Island vanished
Adding transfers, one result read "take the 25, then change to the 25" — clearly
wrong, so the search was told never to change from a line onto itself. The
next test showed the 25 had disappeared from Treasure Island trips entirely.
The data explained it: the 25 runs out to the island as one trip and loops
back as the next, and the island's stops are only listed on the way back. So
"25, then 25" was really *stay on the bus*. The fix was the opposite of the
first one — allow it, and show the two pieces as one ride. Lesson: an output
that looks wrong can be a correct answer worded badly; check the data before
forbidding it.

### A bike ride across the Bay
Biking to SFO drew a straight line through the water and took 93 minutes. Not a
drawing bug: Mapbox had routed the bike onto the **Alameda–South San Francisco
ferry**, 30 km across the Bay. A ferry has no streets to follow, so its leg is
drawn as straight segments — and Mapbox doesn't know that ferry runs only at
weekday commute hours. Walking to the terminal had the same hidden ferry.
Every Mapbox request now says `exclude=ferry`: biking to SFO is 72 minutes on
real roads. Ferries belong to the Transit tab, which plans them against their
actual timetables. Along the way the "SFO Airport" chip moved from the middle
of the airfield (routes had to snap 700 m to find a road) to the terminals and
BART station — which also made transit to SFO work, where it had said "no stop
near".

### One missing line blanked the whole map
While building multi-stop trips, an edit dropped a single line from the
transit itinerary code, leaving a stray `<li>` in the page's JavaScript. A
syntax error anywhere in a script stops all of it, so the map never loaded —
yet all 60 tests passed, because they only exercise the Python. It was found
by checking the page script with Node. That check is now a test: it fails on
exactly this mistake (verified by putting the stray line back) and runs on
every push.

### "Minor possible friction" at 1:20 in the morning
A drive to a sushi spot at 1:20 AM, empty roads, and the brief said *low
risk — minor possible friction*. Two rules were behind it. First, anything
within 2 km of the route counted, and the brief turned even one such "nearby"
item into low risk while admitting it "may not affect" the trip. Second, the
nearby things were mostly SF 311 reports filed as "Blocked Street and
Sidewalk" — and looking at the data, every open one this month was a blocked
*sidewalk* (272) or a blocked *parking space* (24). Not one closed a lane. A
check meant to treat only fully blocked roads as serious compared against a
label the code never produced, so every such report near the route was marked
serious anyway; that's how a different trip got "Risk: high" for a sidewalk.

Now: an item has to be on the route and able to slow you to count. Nearby
things and 311 reports are shown as notes, labelled for what they are. 511's
long-term construction is the subtle one: it's real, but 511 gives only start
and end dates months apart, not the hours a crew works, so a work zone at 1 AM
is usually just cones. For a drive, the app already has the honest evidence —
live traffic compared with what's usual for that hour — so a work zone counts
only through that. A big event nearby still counts, because its crowd spills
well past the venue.

### The 511 token nearly went into a public log
One small agency's feed returned "not found", and the error message printed
the full request address — which carries the token. Locally that's harmless;
the nightly job runs in a public repository whose logs anyone can read. Errors
from that code now name the status and the endpoint, never the address as
sent.

**The pattern across all of these:** every one was a *silent* failure. Nothing
crashed. The app kept looking correct while serving wrong or fake data. Most of
the real work was making failures announce themselves.

---

## 6. Decisions and trade-offs

Being able to explain *why not the other way* is the mark of understanding.

### Our own transit planner, not Google's
Google gives better transit directions than a first-version planner — it
handles transfers and live delays. But its terms forbid using it near a
non-Google map, so using it would mean either breaking those terms or
replacing Mapbox, the custom dark map, with Google Maps. The planner runs on
open data that can be drawn anywhere, costs nothing per request, and builds
understanding of how transit routing actually works. The trade-off: no live
delays yet, and a nightly job that has to keep forty agencies' timetables
current.

### Calendars over secret links, not "Sign in with Google"
Google Calendar cannot be read with an API key — personal data requires OAuth,
which means a consent screen, a client secret, per-user tokens, and Google's
verification review. It also drags in user accounts and a database.

Google, Apple, and Outlook all publish a **secret calendar link** instead. One
parser handles all three.

**The trade-offs, stated honestly:** it is read-only; the link is a password in
URL form, so it is kept on the server and never sent back to the browser; and
Google caches its output, so an edit can take hours to appear. OAuth fixes all
three and is the right answer *later*, when that lag actually matters.

### One shared passcode, not user accounts
There is one user. A login system would be more code to attack than the thing it
protects. The passcode travels in a custom header, which browsers cannot send
across origins without permission — so there is no cross-site request forgery
risk and no session to manage. Ten wrong guesses from one address starts a
15-minute cooldown, because a short shared secret is otherwise guessable.

**The deliberate asymmetry:** with no passcode set, the gate is *open*. That
keeps local development frictionless, which is exactly why setting it in
production is mandatory rather than optional.

### A database only when something forced it
The project ran a long time with no database on purpose. The trigger was
specific: alerts must work while the app is closed, so a background job has to
read the schedule without a browser. Rows carry a user ID from day one — unused
today, but it turns multi-user into a small migration instead of a rewrite.

### Postgres in production, SQLite locally
One interface, two backends. The whole feature runs locally with no signup. The
cost of that convenience is real and was paid twice: both the `REAL` precision
bug and the connection-per-call problem existed only against Postgres.

### Not using the AI brief yet
The trip brief can use Claude to reason over the assembled facts. That needs a
paid API key, which was deliberately deferred on cost. Without it, a rule-based
version produces the same shape of answer and the interface honestly labels
itself "predicted" rather than "AI brief." Nothing on the live site misrepresents
itself.

---

## 7. Where things stand

**Working in production:** the map, routing, real parking, real civic events,
real highway disruptions, live weather and news in the brief, and a private,
persistent scheduler.

**Check readiness any time** — every `false` is something unconfigured:

```
curl -s https://bay-area-predictive-gps.onrender.com/api/health
```

```
curl -s https://bay-area-predictive-gps.onrender.com/api/disruptions | head -c 200
```

`"source":"511.org"` means real data; `"source":"mock"` comes with a note saying
why.

**Known open items:**

- Email alerts need `RESEND_API_KEY` set on Render; until then they compute but
  do not send (the Test button in the Schedule panel confirms it either way)
- Render's free tier allows 750 running hours a month per account; the clock
  keeps this one service awake all month (~744 hours), which fits only if it's
  the only free service on the account
- Parking and civic events are San Francisco only; every Peninsula and East Bay
  destination comes back empty
- Events need a Ticketmaster key to cover more than Giants games
- "Connect Google Calendar" still means pasting the secret iCal link, not a
  one-click sign-in (that needs OAuth — see §6)

---

## 8. Vocabulary

Terms used throughout, in plain language.

**API key** — a password that identifies your app to someone else's service.
Fine for public data; cannot authorize access to a *person's* private data.

**OAuth** — the "Sign in with Google" flow. A user grants your app permission,
and your app receives a per-user token. Required for personal data.

**Endpoint** — one address on your server that does one job, e.g.
`/api/schedule`.

**Environment variable** — a setting given to a program when it starts, kept
outside the code so secrets are never committed.

**Cron / scheduled job** — something that runs on a timetable rather than when a
person clicks.

**Connection pooler** — a middleman in front of a database that manages
connections. Supabase's is required here because the direct connection needs
IPv6, which the host does not provide.

**Rate limit** — a cap on how many requests a service accepts per hour. 511's is
60; the whole design of that integration follows from it.

**Graceful degradation** — when a part fails, that feature stops and the rest
keeps working. The organizing principle of this project.

**Mock data** — invented data standing in for a real source, with the same shape,
so it can be swapped later with no other changes.

**Geocoding** — turning text into coordinates. The reverse is reverse geocoding.

---

## 9. Questions someone might ask

**"What does it actually do that Maps doesn't?"**
Maps tells you about traffic that already exists. This looks at what is
*scheduled* — construction, events, weather, permitted protests — against trips
it knows you are taking, and warns you the evening before.

**"How much of the data is real?"**
Seven sources are live: routing, weather, news, metered parking, garages, 311
civic events, 511 highway incidents, live transit, traffic, and big events.
Nothing shown is invented any more. Parking availability and break-in risk used to be invented
too; they were removed rather than shown, because a made-up safety warning on a
map reads as fact. Each has a documented path to a real source.

**"Why isn't the AI part turned on?"**
It is built and the switch is a single environment variable. The API is
pay-as-you-go and the cost was not justified yet. The fallback produces the same
shape of answer, and the UI labels itself honestly.

**"What was the hardest bug?"**
The interesting ones were all invisible rather than hard. Parking was broken for
weeks because a data provider changed domains and the frontend never checked for
an error. Postgres silently rounded coordinates in a way that could not reproduce
locally. A 511 token was rejected in production while a health check reported it
as present. The real work was making failures visible.

**"How would this work outside the Bay Area?"**
Routing, weather, and news are already global. 511 is an implementation of the
Open511 standard, so dozens of other agencies work with a configuration change.
The genuinely region-locked parts are parking and civic events, which are
city-by-city — and those are also where the remaining invented data lives.

**"What would you do next?"**
Replace the invented event data with Ticketmaster, use real SFPD data for
break-in risk, and expand parking beyond San Francisco. Longer term, user
accounts and OAuth calendars, which is also what makes the anonymized movement
data layer possible.

---

## Keeping this current

This file should be updated whenever something meaningful changes — a new
feature, a source going from invented to real, a problem diagnosed, or an item in
§7 closing. Ask Claude to update it in the same session the work happens, while
the reasoning is still fresh. The point is not a changelog; it is being able to
explain the system to another person.
