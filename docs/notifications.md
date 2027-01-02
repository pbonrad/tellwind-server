# Tellwind's notifications

Every notification Tellwind can send: what it says, when it comes and who gets it. For owners, crew and anyone
following a share link. Turning them on, and sending them through ntfy or Apprise, is described in the
[README](../README.md#notifications).

<img src="screenshots/notification-day.png" alt="A lock screen after a passage from Laboe to Sønderborg: arrived, in Denmark, forecast worse, and the outlook from the morning" width="340">

A day's sail from Laboe to Sønderborg, seen after mooring. "Left Laboe" is gone because "arrived" replaced it. The
pictures on this page are drawn: the texts are the ones Tellwind sends, for a made-up boat and passage, and your
device shows them in its own style.

## At a glance

| Notification | Who can get it | A tap opens | Urgency |
|---|---|---|---|
| [The boat leaves](#the-boat-leaves) | Owner, crew, visitors | Dashboard | Normal |
| [What to expect on the passage](#what-to-expect-on-the-passage) | Owner, crew | *Passage* tab | Normal |
| [The forecast on the way gets worse](#the-forecast-on-the-way-gets-worse) | Owner, crew | *Passage* tab | High |
| [Another destination](#another-destination) | Owner, crew, visitors | *Passage* tab | Normal |
| [No destination set](#no-destination-set) | Owner, crew | Destination picker | Low |
| [The boat enters another country](#the-boat-enters-another-country) | Owner, crew, visitors | Dashboard | Normal |
| [The boat arrives](#the-boat-arrives) | Owner, crew, visitors | Dashboard | Normal |
| [The boat goes offline](#the-boat-goes-offline) | Owner, crew | Dashboard | Normal |
| [The boat is online again](#the-boat-is-online-again) | Owner, crew | Dashboard | Low |
| [A battery is low](#a-battery-is-low) | Owner, crew | Dashboard | High |
| [Weather warning](#weather-warning) | Owner, crew | *Weather* tab | High |

- **Visitors** are people following a share link. They get the same words, except that "left" also tells them when
  the boat will be there. A tap opens the share page. It ends with the trip or track.
- **Owner and crew have two switches** on each device, both on at first: *Passages* (from "the boat leaves" to "the boat arrives"
  in the table) and *Boat and warnings* (the last four). The owner has the same two for ntfy and Apprise.
- **Visitors** turn notifications on or off as a whole. On a link to a single track "the boat leaves" never comes: it has left already.
- **New ones replace old ones** only where they belong together: "arrived" replaces "left", "online again" replaces
  "offline", and a newer message about the same thing replaces the older one. Through ntfy and Apprise all of them stay.
- **If a message can't be sent**, for example because the internet connection is down, Tellwind tries again for about two
  hours, only where it failed. If your device can't be reached, the message waits for up to 12 hours. A weather warning is dropped
  once its worst time has passed.
- **Times** are clock times in your device's own time zone, with the weekday when it is another day: "around 17:00",
  "around Thu 02:00". They stay right when a message reaches you late. Through ntfy and Apprise they need the setting
  `NOTIFY_TIME_ZONE`; without it those say "in about 5 hours".
- **Places** are given by name. Without a known name the text does without it.

## The boat leaves

<img src="screenshots/notification-departed.png" alt="Blue Haven left Laboe. At 08:45. To Sønderborg, 45 nm to go. For visitors: To Sønderborg, 45 nm, there around 18:00." width="440">

**Says** when the boat left and from where, where it is going and how far that is. Visitors also read when it will be there, at
its speed so far and with the locks and opening bridges on the way; owner and crew get that from the [outlook](#what-to-expect-on-the-passage). Without a destination it
only says when and where from.

**Comes** once a track has begun, after about 0.25 nm. Moving to another berth never counts.

## What to expect on the passage

<img src="screenshots/notification-outlook.png" alt="To Sønderborg: Sustained. Blue Haven: gusts up to 27 kn, upwind for 6.5 nm. There around 18:00." width="440">

**Says** how demanding the passage is (Easy, Light, Sustained, Demanding or Dangerous), up to three things to expect,
and when the boat will be there. If a lock or bridge on the way will be closed for more than two hours when the boat gets there, it says that
instead of the arrival. [All the phrases](#phrases-for-the-forecast-on-the-way) are listed below.

**Comes** right after leaving with a destination set, or two minutes after it is set or changed under way, then in one message with
[another destination](#another-destination).

## The forecast on the way gets worse

<img src="screenshots/notification-worse.png" alt="To Sønderborg: now Demanding. Blue Haven: wind up to 26 kn, gusts up to 33 kn, around 14:00." width="440">

**Says** the new level, or "forecast worse" if the level stayed the same, then the reason and when to expect it.
If no single alert is behind it, it says when the boat will be there.

**Comes** under way to a destination, when the rest of the way

- gets a higher level than any told before on this passage,
- has a new alert, or
- has wind or gusts at least 8 kn stronger than last told.

Tellwind looks every 30 minutes, but not while the boat is offline. Each alert comes once per passage, and nothing
comes when the forecast eases.

## Another destination

<img src="screenshots/notification-bound.png" alt="Now bound for Marstal. Blue Haven: 21 nm to go, there around 14:00. Together with the outlook: Now bound for Marstal: Light. Upwind for 4 nm, there around 14:00." width="440">

**Says** where the boat is going now, how far it is and when it will be there. Owner and crew read the
[outlook](#what-to-expect-on-the-passage) instead of the distance: how demanding the new passage is and what to expect.

**Comes** under way, two minutes after the destination was set or changed, so a slip corrected at once stays quiet. Another route to the
same place is no news, nor is removing the destination. While the boat is offline it waits until it is online again.

## No destination set

<img src="screenshots/notification-no-destination.png" alt="Blue Haven: no destination set. Choose one, so visitors on your share link see where to and when." width="440">

**Says** that visitors can't see where the boat is going.

**Comes** on leaving without a destination, while a share link is live and the boat has saved routes.

## The boat enters another country

<img src="screenshots/notification-border.png" alt="Blue Haven is in Denmark. At 16:06, 12 nm to go to Sønderborg." width="440">

**Says** which country the boat is in now, since when, and how far it still has to go. Without a destination it says which country it
came from.

**Comes** under way, on land borders and at sea where another country's waters begin, about 12 nm from the coast.
Afterwards it stays quiet for 30 minutes, for rivers that run along a border.

## The boat arrives

<img src="screenshots/notification-arrived.png" alt="Blue Haven arrived in Sønderborg. At 18:06, 46 nm in 9 hours." width="440">

**Says** where the boat is now, when it got there, how far it sailed and how long that took.

**Comes** when the boat has been still for 5 minutes or someone marks it as moored, also if it goes offline right on arrival. Near a
lock or a bridge that has to open it may only be waiting: there it comes 30 minutes after the boat stopped, unless that is its home
harbour or the end of the route it follows.

## The boat goes offline

<img src="screenshots/notification-offline.png" alt="Blue Haven is offline. Last seen moored in Laboe at 08:50. House battery 71 % (12.8 V), starter battery 12.7 V." width="440">

**Says** whether the boat was moored (and where) or under way when last seen, at what time that was, and the last values
of up to two batteries.

**Comes** when the next upload is overdue: after 10 minutes at the usual 5-minute interval, or after 30 minutes for a
phone. It means that Tellwind hears nothing, which is often just a lost connection.

## The boat is online again

<img src="screenshots/notification-online.png" alt="Blue Haven is online again. Was offline for 3 hours. Moored in Laboe." width="440">

**Says** how long the boat was offline, and where it is moored or that it is under way. It replaces the "offline" notification.

**Comes** only after an "offline" was sent.

## A battery is low

<img src="screenshots/notification-battery.png" alt="Blue Haven: house battery low. 28 %, 12.1 V at 09:00. Moored in Laboe." width="440">

**Says** which battery, its charge and voltage and when they were measured, and where the boat lies. The name is the one Signal K uses.

**Comes** once per battery, while the boat is online:

| | Low | Can come again after |
|---|---|---|
| Battery that reports its charge | below 30 % | above 35 % |
| Only voltage, 12 V | below 11.9 V | above 12.4 V |
| Only voltage, 24 V | below 23.8 V | above 24.8 V |

## Weather warning

<img src="screenshots/notification-weather.png" alt="Gusts up to 31 kn SW. Blue Haven, Sønderborg: strongest around 15:00." width="440">

**Says** how strong the gusts get, from where and when, or when the first thunderstorm is due.

**Comes** when the forecast for the next 24 hours where the boat is has gusts from your limit (25 kn unless the owner
changes it) or thunderstorms, also while the boat is offline. Tellwind looks every 30 minutes and tells you once per
spell of bad weather. It tells you again when the gusts are forecast at least 8 kn stronger than last told: "Stronger
gusts: up to 40 kn SW".

If you have *Passages* turned on, this warning waits while Tellwind watches your passage. If it still stands when you
arrive or the boat goes offline, it comes then.

## Phrases for the forecast on the way

The outlook and "gets worse" use the same phrases, at most three in one message. "Gets worse" also says when, such as
"around 14:00", except for the arrival. If all of them come at the same time, it says so once.

| Phrase (example) | Used for | Can cause "gets worse" |
|---|---|---|
| wind up to 26 kn | wind from 22 kn | yes |
| gusts up to 33 kn | gusts from 26 kn | yes |
| waves up to 1.8 m | waves from 1.25 m | yes |
| wind against tide | 15 kn of wind against 1 kn of current, or 10 kn against 2 kn | yes |
| short chop, short chop from astern | short, steep waves from 1 m | yes |
| thunderstorms | any in the forecast | yes |
| visibility down to 0.5 nm | less than 1 nm | yes |
| arrival after dark | arriving after the evening twilight | yes |
| arrival after sunset, arrival before sunrise | arriving in the twilight | no |
| upwind for 6.5 nm | 2 nm or more too close to the wind to sail straight | no |
| little wind for 12 nm | 2 nm or more with less than 7 kn | no |

> **Not for navigation.** These messages come from a weather forecast and are for planning. A message can be late or
> not arrive at all, so check the forecast yourself.
