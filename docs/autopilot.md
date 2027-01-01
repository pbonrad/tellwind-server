# Tellwind and your autopilot

What happens on board when Tellwind starts a course on your instruments, and what that means for the
autopilot. For skippers who use, or think about using, the plugin setting *Let Tellwind start a course on
the instruments*. Setting it up is described in the [README](../README.md#routes-and-course-on-the-instruments).

> **Not for navigation.** A route in Tellwind has not been checked for depth, traffic, or anything else.
> Check it on the chart before you follow it, and keep a lookout and someone at the helm.

## In short

- Tellwind sets the **course**: which route the instruments follow, and the next waypoint. It **never
  switches the pilot on** and never sends it a mode or a heading.
- A pilot in **Track mode** steers along that course. You choose Track mode yourself, at the pilot.
- While the pilot is in Track mode, Tellwind starts nothing and stops nothing.
- At a waypoint **you** select the next one, or you let the plugin do it. It then does so in Track mode too, and
  [the boat may turn](#at-a-waypoint).
- Tellwind sees the pilot's mode through Signal K. While the mode is unknown, it starts no course. [Check that first](#check-first-does-signal-k-know-the-pilots-mode).
- To take over, use the pilot's own controls (Standby), never Tellwind.

## What you need

1. **Tellwind Logger 0.6.1 or newer** in Signal K (older ones handle waypoints differently), and a Tellwind server 0.26.0 or newer.
2. **The plugin setting** *Let Tellwind start a course on the instruments* switched on. It is off by default.
3. **The pilot powered up**, even if only in Standby, so that Signal K knows its mode. If there is no pilot, or you
   often sail with it switched off, see [Check first](#check-first-does-signal-k-know-the-pilots-mode).
4. **For the plotter and the instrument displays:**
   - a gateway that can also **write** to the NMEA 2000 network, and a connection in Signal K that allows it;
   - the Signal K plugin `signalk-to-nmea2000` with its course messages switched on, and for Raymarine also the
     route messages. The [README](../README.md#routes-and-course-on-the-instruments) lists their numbers.

Without the fourth point the course is still shown in Tellwind and in Signal K's apps, but not on the plotter.

### Useful without Track mode too

You can use the course only to look at, and steer yourself or with the pilot in Auto or Wind. Tellwind shows the
next waypoint with its distance and time, and with *Move on to the next waypoint automatically* the course moves on by
itself. Nothing turns the boat. The plotter gets the same course; which values it and your displays show, and where, depends on them.

## Who does what

| | Does | Does not |
|---|---|---|
| **Tellwind** (server and app) | Keeps the route and the destination; passes on *Send to instruments* and *Stop* | Steer, or talk to the pilot |
| **Plugin** (Tellwind Logger, in Signal K) | Starts and ends the course, moves on to the next waypoint if you switch that on, refuses when it should | Switch the pilot on or change its mode |
| **Signal K** | Holds the active course; `signalk-to-nmea2000` sends it to the NMEA 2000 network | Decide about the pilot |
| **Plotter and pilot** | Show the course; in Track mode the pilot steers along it | |
| **You** | Check the route, choose the pilot's mode, keep watch | |

The plugin runs on the boat. Once a course is started it needs neither the internet nor the Tellwind server.

## What you see in Tellwind

The course is the first section in the dashboard's *Instruments* tab, for the owner and the crew. Share pages never
show it.

![The dashboard under way: the route ahead on the map with a ring at the next waypoint, and the Course section above the wind instrument](screenshots/course-desktop-light.png)

The ring on the map marks the next waypoint, here the next turn off Svendborg. The badge says what the instruments
follow, and the time below it is when the boat last reported; it does so about once a minute, and at once when
something changes. If the last report is more than 5 minutes old, the distance and time disappear.

| Badge | The instruments follow |
|---|---|
| **Active** (green) | the route to your destination |
| **Other route** | another route, or the same one the other way |
| **Other course** | something that is not a route in Tellwind, for example a single point |
| **Plotter's course** | a course set on the plotter; Tellwind only shows it |
| **Sending…**, **Stopping…** | your request is on its way to the boat |
| no badge | nothing |

**No course yet.** With a destination set, *Send to instruments* starts its course. Tellwind asks first:

<img src="screenshots/course-send-light.png" alt="The Course section with the button Send to instruments" width="420">

<img src="screenshots/course-send-dialog-light.png" alt="The question before sending: the boat follows the route at once, the pilot is not switched on" width="512">

**The course is running.** *Stop* ends it; the destination stays.

<img src="screenshots/course-active-light.png" alt="Course, Active: next waypoint 3 of 11 with its distance and time, and the button Stop" width="420">

**The pilot is in Track mode.** *Stop* is locked, because the boat might turn:

<img src="screenshots/course-track-mode-light.png" alt="Course, Active, with the note that the pilot is in Track mode, and Stop locked" width="420">

**The pilot's mode is unknown.** *Send to instruments* is locked until the pilot is switched on and reports its mode:

<img src="screenshots/course-unknown-pilot-light.png" alt="Course with the note that the pilot's mode is unknown, and Send to instruments locked" width="420">

If there is no pilot, or it does not report its mode, see
[Check first](#check-first-does-signal-k-know-the-pilots-mode). A course already running can be stopped.

**The plotter follows its own course.** Tellwind shows it and offers no button:

<img src="screenshots/course-plotter-light.png" alt="Course, Plotter's course: the distance and time to its next waypoint, no button" width="420">

If a request was refused on board, the reason stands here for up to 10 minutes, for example that the route does not
pass near the boat.

The section is missing when there is no course and none can be sent: no destination is set, the boat can't be
reached, or the plugin setting is off. A route's own page also has *Send to instruments* while the route is your
destination.

## What each pilot mode means

| Pilot mode | What a course from Tellwind does |
|---|---|
| **Standby** | You steer. The instruments show the way to the next waypoint. |
| **Auto** (compass) | The pilot holds its heading. The course is only shown. |
| **Wind** | The pilot holds its wind angle. The course is only shown. |
| **Track** (also called Route or Navigation) | The pilot steers along the course. It may turn when the waypoint changes. |

How your pilot enters Track mode and turns at a waypoint is up to the pilot and plotter. Some ask you to
confirm each turn, others can turn by themselves. Find out how yours behaves before you rely on it.

## Check first: does Signal K know the pilot's mode?

What Tellwind holds back in Track mode depends on seeing that mode. While Signal K does not know it, the
plugin starts no course, and the dashboard says so. Usually the pilot is just not
switched on yet.

1. In the harbour, open *Data Browser* in Signal K and look for `steering.autopilot.state`.
2. Switch the pilot through its modes, as far as that is possible at the berth. The value must follow.
3. In Track mode it must read `route`, `track`, `nav` or `gps`. **An ordinary word such as `auto` there would
   mislead the plugin.**

If the value is wrong, leave *Let Tellwind start a course on the instruments* off.

If it stays missing, because the boat has no autopilot or the pilot does not report its mode, you can switch on
*Start courses although the pilot's mode is unknown*. **The plugin then can't see Track mode**: a pilot in
Track mode may turn the boat whenever a course starts. With such a pilot, don't use Track mode
together with Tellwind's courses.

### The values

[Signal K's schema](https://github.com/SignalK/specification/blob/master/schemas/groups/steering.json) names eight:
`standby`, `auto`, `wind`, `noDrift`, `depthContour`, `directControl`, `route` and `alarm`. Some pilots use other words.
What the plugin makes of them:

| Value | The plugin |
|---|---|
| `standby`, `auto`, `wind`, `noDrift`, `depthContour`, `directControl`; also `off`, `disabled`, `manual`, `compass`, `heading`, `vane`, `true wind` | Not Track mode: works normally |
| `route`; also `track`, `nav`, `navigation`, `gps` | Track mode: starts and stops nothing |
| `alarm`, any other word, or nothing | Mode unknown: starts nothing |

What Signal K writes for pilots on NMEA 2000:

| Pilot's mode | Raymarine | Simrad |
|---|---|---|
| Standby | `standby` | `standby` |
| Auto (compass) | `auto` | `auto` |
| Wind | `wind` | `wind` |
| Track or Nav | `route` | `route` |
| No Drift | `route` | `noDrift` |

Other pilots depend on the Signal K plugin that connects them: it may choose its own words, and may add a second
value, `steering.autopilot.mode`. The plugin reads both. A pilot whose state is `standby`, `off` or `disabled`
is not steering, whatever its mode.

**pypilot:** recent versions (certainly since 2025) follow a route only in the mode `nav`, which the plugin
recognises. Older ones (at least until early 2023) followed it in `gps` or `compass`, and could change into that
mode by themselves when a route arrived. The plugin therefore treats `gps` as Track mode, also when no route is
followed; choose `compass` or `wind` to start a course. But `compass` can't be told apart from ordinary compass
steering, so **with an old pypilot, leave *Let Tellwind start a course on the instruments* off**.

Once a mode was seen, the last one counts until Signal K restarts, even if the pilot
has gone silent since.

## The course, step by step

### Starting
- **By itself on leaving:** a destination is set, the boat has lain still for 5 minutes, and then makes more
  than 1 knot for 2 minutes. Once per destination, and only if no course is active. If the pilot's mode is
  still unknown then, the course starts as soon as the pilot is switched on and reports Standby, Auto or Wind.
- **At any time:** *Send to instruments* in Tellwind, also from ashore. It expires after 2 minutes, so it
  can't take effect hours later. If another Signal K course is active, Tellwind asks before replacing it.

The first waypoint is the end of the nearest leg, or the route's first point if the boat has not reached the
route yet.

**It does not start** when:
- the pilot is in Track mode, or its mode is unknown;
- the plotter follows a course of its own;
- the boat's position is missing or older than 30 seconds;
- the boat is more than 5 nm from the route.

### At a waypoint
Someone has to select the next one: you, the plugin, or a newer Signal K server.

- **You** (standard setting): the course stays on its waypoint, even after the boat has passed it. Signal K raises an
  alert there. Check that the turn is safe, then select the next waypoint on board, for example in Freeboard-SK.
- **The plugin,** with *Move on to the next waypoint automatically* switched on.
- **Signal K** after version 2.38, for every route. The plugin then leaves it to Signal K, and its setting is locked.

**In Track mode the boat may turn as soon as the next waypoint is selected, whoever does it.** Some pilots ask you to
confirm first, others don't. What a pilot does past a waypoint when no next one is selected depends on the pilot too.
Switch the setting on only when you have seen how yours reacts, and only with someone at the helm.

The plugin moves on when the waypoint is:
- **reached:** within 0.05 nm (about 90 m), less where the legs are short;
- **passed:** the boat has crossed the line through it, at right angles to the leg, up to a quarter mile to
  the side;
- **missed:** the boat is getting away from it, closer to the one after it, and is nearer to the next leg.

Three position fixes in a row must agree. An earlier waypoint that you select on board stands until the
boat has been back there. The new leg runs from waypoint to waypoint, so after a missed one the course
leads back to the planned line, not straight from the boat.

The plugin only does this for a course Tellwind started. A course you start on board stays on its waypoint
until you, or the app you started it in, move it on.

### Stopping
- *Stop* in Tellwind ends the course, but not while the pilot is in Track mode or the plotter follows its own.
  It also works while the pilot's mode is unknown.
- At the end of the route the course stays on the last waypoint. It ends by itself once the boat has lain
  still near there for 5 minutes.
- Changing or removing the destination in Tellwind does not change a running course. After a change the dashboard
  says where the instruments still lead, with *Send to instruments* for the new route.

## When something fails

| What happens | What the course does |
|---|---|
| No internet, or the Tellwind server is down | It goes on, on board nothing changes. Only *Send to instruments* and *Stop* from Tellwind don't get through. |
| No position (GPS) | It stays on its waypoint. |
| Signal K restarts | Signal K keeps the active course, and the plugin goes on with it. For a moment nothing is sent to the plotter and the pilot. |
| Signal K stops, or its computer loses power | No more course is sent. What a pilot in Track mode does then depends on the pilot. |
| The route is changed in Tellwind | The running course keeps the line it was started with. |

In each case: **pilot to Standby, steer by hand**, then look for the cause.

## Trying it for the first time

1. **At the berth, pilot in Standby:** check `steering.autopilot.state` as above. Send a route to the
   instruments and check that the plotter shows the right one. Stop it again.
2. **Under way, pilot in Standby:** follow a simple route with a few waypoints. Watch the plotter change
   to the next waypoint.
3. **Open water, good visibility, someone at the helm, a finger on Standby:** choose Track mode. Watch what
   happens at a waypoint, and what the pilot does when you select the next one.
4. **Only then** decide about moving on automatically. If a newer Signal K does it, watch the first turns the same way.

Use a planned route with a few clear waypoints. A route saved from a sailed track can have many short legs,
and in Track mode that means many small turns.

## Good to know

- **Someone ashore can start a course.** Everyone with access to the boat in Tellwind (owner and crew) can
  press *Send to instruments*. Agree on who does, or leave the setting off.
- **Freeboard-SK:** leave its own *Auto-advance to next point on arrival* off, or both may move on at the
  same waypoint.
- **Newer Signal K servers:** if you don't want them to move routes on by themselves, log in as administrator, open
  *Documentation → OpenApi*, choose the Course API, then `PUT /course/autoAdvance`, *Try it out*, with `{"value": "off"}`.
  The plugin's setting then decides again.
- **Raymarine:** an Axiom is reported to follow such a course without saving the route.

## How far this has been tested

With automated tests, and with a real Signal K server, a simulated boat and simulated pilot and plotter
messages (December 2026, Signal K 2.38 and the development version after it). **It has not yet been tried with a real
autopilot.** What this
document says about pilots is general. The manual of yours comes first.
