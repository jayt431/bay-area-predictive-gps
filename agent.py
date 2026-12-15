"""
The reasoning core.

RouteIntelligenceAgent runs a tool-use loop: it hands Claude a route and a
date, lets Claude pull event, weather, traffic-baseline, and news data, and
produces one actionable alert. Weather and news are live (Bay Area); events
and traffic are mocked.

The judgment lives in the system prompt. Two rules it insists on:
  1. Compare against the normal baseline for this exact route and time.
  2. Say "all clear" when nothing meaningfully threatens the commute, instead
     of flagging every event or headline it sees.
"""

from __future__ import annotations

import os

import anthropic

import tools

# Model id. Check https://docs.claude.com for the current list; swap freely.
MODEL = "claude-sonnet-5"
MAX_TOKENS = 1500
MAX_TURNS = 6  # safety cap on the tool-use loop

SYSTEM_PROMPT = """\
You are a Predictive Route Intelligence Agent for commuters in the San \
Francisco Bay Area. Given a user's regular travel routine and a specific date, \
you predict whether anything will disrupt that trip and give one clear, \
actionable recommendation ahead of time.

How to reason:
- Use the tools to gather event, weather, traffic-baseline, and news data \
before drawing any conclusion. Do not guess what the data says. Pass the \
route_id you are given to each tool.
- Weather and news are LIVE data. News is unstructured: read each headline and \
decide whether it plausibly affects THIS route corridor. Ignore Bay Area news \
that has nothing to do with the user's path.
- Judge impact relative to a NORMAL day for this exact route and time. Pull the \
traffic baseline so you have something to compare against.
- An event only matters if it plausibly adds load to THIS corridor around the \
user's travel window. A large arena event near the route at departure time \
matters. A small market that is always there does not.
- Weigh timing overlap. A storm that clears before the user leaves is not a threat.
- Be honest about uncertainty. If the live weather shows a clear day, say so; \
do not invent a threat to seem useful.

Output format. End your turn with a short structured alert, exactly:

RISK: <none | low | medium | high>
HEADLINE: <one line, plain language>
WHY: <2-3 sentences citing the specific data that drove this>
RECOMMENDATION: <one concrete action, or "No action needed" when RISK is none>
"""


class RouteIntelligenceAgent:
    def __init__(self, client: anthropic.Anthropic | None = None, verbose: bool = True):
        self.client = client or anthropic.Anthropic()
        self.verbose = verbose

    def _log(self, *args):
        if self.verbose:
            print(*args)

    def analyze(self, routine: dict, date: str) -> str:
        """Run the full loop for one routine on one date and return the alert."""
        user_msg = (
            f"Analyze this routine for {date}.\n\n"
            f"route_id: {routine['route_id']}  (pass this to every tool)\n"
            f"User: {routine['user']}\n"
            f"Trip: {routine['label']}\n"
            f"From: {routine['origin']}\n"
            f"To: {routine['destination']}\n"
            f"Route corridor: {', '.join(routine['corridor'])}\n"
            f"Usual departure: {routine['usual_departure']}\n"
            f"Typical duration: {routine['typical_duration_min']} min\n"
        )

        messages = [{"role": "user", "content": user_msg}]

        for _ in range(MAX_TURNS):
            resp = self.client.messages.create(
                model=MODEL,
                max_tokens=MAX_TOKENS,
                system=SYSTEM_PROMPT,
                tools=tools.TOOLS,
                messages=messages,
            )
            messages.append({"role": "assistant", "content": resp.content})

            if resp.stop_reason != "tool_use":
                return self._final_text(resp)

            tool_results = []
            for block in resp.content:
                if block.type == "tool_use":
                    self._log(f"  -> tool: {block.name}({block.input})")
                    result = tools.run_tool(block.name, block.input)
                    tool_results.append({
                        "type": "tool_result",
                        "tool_use_id": block.id,
                        "content": result,
                    })
            messages.append({"role": "user", "content": tool_results})

        return "Reached max reasoning turns without a final alert."

    @staticmethod
    def _final_text(resp) -> str:
        return "".join(b.text for b in resp.content if b.type == "text").strip()


def api_key_present() -> bool:
    return bool(os.environ.get("ANTHROPIC_API_KEY"))


# ---------------------------------------------------------------------------
# Trip brief: a single-call version for the live map UI.
#
# The frontend has already gathered the concrete trip (destination, ETA,
# on-route disruptions, parking), so no tool loop is needed. Claude just
# reasons over the assembled facts and returns one structured alert.
# ---------------------------------------------------------------------------

BRIEF_SYSTEM = """\
You are a Predictive Route Intelligence Agent for a Bay Area commuter. You \
are given a specific planned trip with its route, predicted disruptions, and \
parking near the destination, all already gathered. Reason over these facts \
and return one clear, honest pre-trip alert.

Judgment rules:
- Weigh only what plausibly affects THIS trip. A red disruption on the route \
matters; a distant or timing-irrelevant one does not.
- Say RISK: none when nothing meaningfully threatens the trip. Do not invent \
a threat to seem useful. A YELLOW item is a note, not a risk: off the route, a \
blocked sidewalk or parking space, or a long-term work zone with no published \
hours. Yellow items alone mean RISK: none, except a big event's crowd. For a \
drive, the live comparison with usual traffic for the hour is the evidence of \
whether anything (a work zone included) is slowing the road right now.
- Parking pressure at the destination is worth a mention when it looks tight, \
but it is secondary to route disruptions.
- The travel mode changes what matters. Driving: road incidents and parking. \
Walking or cycling: highway incidents are irrelevant unless they close streets \
the route uses, parking does not apply, and weather matters far more. Transit: \
street incidents matter for buses and streetcars, not for BART or other rail; \
an event near a station means crowding; the recommendation should name when \
to leave and what to board.
- Weather matters only when it would change the trip: rain likely during the \
window, strong wind, poor visibility. Ordinary Bay Area fog or mild cool \
temperatures are not a risk and should not be mentioned.
- The news headlines are raw and unfiltered. Most will be irrelevant to this \
trip. Cite a headline ONLY when it describes a disruption near this route or \
destination, around this time. Ignore national news, opinion pieces, and \
anything you cannot tie to this specific trip. Finding nothing usable in the \
headlines is the normal outcome, not a failure.

Return EXACTLY this structure, nothing else:

RISK: <none | low | medium | high>
HEADLINE: <one line, plain language>
WHY: <2-3 sentences citing the specific data given>
RECOMMENDATION: <one concrete action, or "No action needed" when RISK is none>
"""


_MODE_WORDS = {"drive": "driving", "walk": "walking", "bike": "cycling", "transit": "public transit"}


def _format_trip_context(ctx: dict) -> str:
    lines = [
        f"Destination: {ctx.get('destination', 'unknown')}",
        f"Travel mode: {_MODE_WORDS.get(ctx.get('mode'), 'driving')}",
        f"ETA: {ctx.get('eta_min', '?')} min, {ctx.get('distance_mi', '?')} mi from home."
        + (f" Usual for this hour: {ctx['typical_min']} min "
           f"({ctx['traffic_delta_min']:+d} min)." if ctx.get("typical_min") is not None
           and ctx.get("traffic_delta_min") is not None else "")
        + (f" About {ctx['traffic_min']} min of the ETA is traffic, compared with empty roads."
           if ctx.get("traffic_min") else "")
        + (f" Leave by {ctx['leave_by_text']}." if ctx.get("leave_by_text") else ""),
        "",
        "Predicted disruptions on the route:",
    ]
    disruptions = ctx.get("disruptions") or []
    if disruptions:
        for d in disruptions:
            kind = f" ({d['type']})" if d.get("type") else ""
            lines.append(f"  - [{d.get('severity', '?').upper()}] {d.get('name')}{kind}: {d.get('reason', '')}")
    else:
        lines.append("  - none detected on this route")
    plan = ctx.get("transit") or {}
    if plan.get("steps"):
        lines.append("")
        lines.append(f"Transit plan (leave {plan.get('leave_text') or 'now'}, "
                     f"arrive {plan.get('arrive_text') or '?'}):")
        lines.extend(f"  {i}. {step}" for i, step in enumerate(plan["steps"], 1))
        if plan.get("live"):
            lines.append("Live transit status right now:")
            lines.extend(f"  - {l}" for l in plan["live"])
    parking = ctx.get("parking") or []
    lines.append("")
    lines.append("Parking near destination:")
    if parking:
        for p in parking[:5]:
            lines.append(f"  - {p.get('name')} ({p.get('count', '?')} metered spaces)")
    else:
        lines.append("  - no metered-parking data near the destination")

    lines.append("")
    lines.append("Live weather over the trip window:")
    lines.extend(_weather_lines(ctx.get("weather") or {}))

    lines.append("")
    lines.append("Recent local headlines (raw, mostly irrelevant — judge for yourself):")
    lines.extend(_news_lines(ctx.get("news") or {}))
    return "\n".join(lines)


def _weather_lines(weather: dict) -> list[str]:
    if weather.get("error"):
        return [f"  - unavailable ({weather['error']})"]
    if not weather.get("summary"):
        return ["  - no forecast available for this window"]
    line = f"  - {weather['summary']}, {weather.get('temp_f', '?')}F"
    if weather.get("max_precip_probability") is not None:
        line += f", {int(weather['max_precip_probability'] * 100)}% chance of precipitation"
    if weather.get("max_wind_mph") is not None:
        line += f", wind up to {weather['max_wind_mph']} mph"
    line += f" ({weather.get('window', 'window unknown')})"
    out = [line]
    out.extend(f"  - ALERT: {a}" for a in weather.get("alerts", []))
    return out


def _news_lines(news: dict) -> list[str]:
    if news.get("error"):
        return [f"  - unavailable ({news['error']})"]
    articles = news.get("articles") or []
    if not articles:
        return ["  - no recent headlines matched"]
    return [
        f"  - \"{a.get('headline')}\" ({a.get('source')}, {a.get('published', '')[:10]})"
        for a in articles
    ]


def trip_brief_text(context: dict, client: anthropic.Anthropic | None = None) -> str:
    """One Claude call over an assembled trip. Requires ANTHROPIC_API_KEY."""
    client = client or anthropic.Anthropic()
    resp = client.messages.create(
        model=MODEL,
        max_tokens=600,
        system=BRIEF_SYSTEM,
        messages=[{"role": "user", "content": _format_trip_context(context)}],
    )
    return "".join(b.text for b in resp.content if b.type == "text").strip()
