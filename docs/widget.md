# Tellwind's widget and Apple Watch

What the widget shows on an iPhone or iPad, and what the Shortcut says on an Apple Watch. For owners and crew.
Setting them up is described in the [README](../README.md#widget-and-apple-watch).

<img src="screenshots/widget-phone.png" alt="A Lock Screen with the one-line, circular and rectangular widgets, and a Home Screen with the medium widget: moored in Kiel, strong gusts of 31 kn at 20:00" width="600">

A boat moored in Kiel, with strong gusts coming in the evening. The pictures on this page are drawn: the widget's own
script makes them for a made-up boat, and fonts and spacing on your device differ a little.

## At a glance

| The boat is | Colour | The widget shows |
|---|---|---|
| [Moored](#moored) | Blue | The place, the weather and wind now, wind and gusts for the next 24 hours |
| [Under way](#under-way) | Green | The arrival, the distance to go and the progress |
| [Offline](#offline) | Grey | When it was last seen and what it was doing; if it was moored, also the weather there |

- **[Warnings](#when-something-needs-a-look)** for thunderstorms, a low battery and strong gusts are in orange.
- **Sizes:** small and medium on the Home Screen, and three on the [Lock Screen](#on-the-lock-screen).
- **The top right corner** shows how old the boat's data is. iOS decides when a widget refreshes, often every
  15 minutes or less often. For alerts, use [notifications](notifications.md).
- **A tap** on the widget opens Tellwind.
- **Units** are knots, nautical miles and °C, and the texts are in English, whatever you chose in Tellwind.

## Moored

<img src="screenshots/widget-moored.png" alt="Moored in Kiel. Sun and clouds, 17 degrees, wind 9 kn from the south-west, gusts to 21 kn at 20:00, with a chart of the next 24 hours" width="548">

**The wind now** is the forecast's for where the boat lies. In the medium widget the arrow sits on the side the wind
comes from. In the small one it points where the wind blows to, with the direction it comes from beside it.

**The weather now** is the symbol: sun or moon, clouds, rain, snow, fog or thunderstorm. In the medium widget it is at
the top right with the temperature, in the small one beside the wind. A script copied before the symbol was added does
not show it: create a new key in **Settings → Connections** and paste the new script.

**The chart** covers the next 24 hours: the filled area is the wind, the yellow line the gusts, and the dot the
strongest gust.

A house replaces the boat symbol in the home harbour.

## Under way

<img src="screenshots/widget-under-way.png" alt="Sailing to Marstal: ETA 13:30, 14 nm to go, 6.2 kn, wind west 14 kn. Without a destination: sailing from Kiel, 23 nm sailed" width="548">

**With a destination set**, the widget shows the estimated arrival, the distance to go and how much of the route is
done. The arrival counts the locks and opening bridges on the way; there is none when one of them will be closed for more than two hours. An arrival tomorrow or later also names the day.

**Without a destination** it shows the distance sailed.

**Below** are the speed and the wind, as measured on board. If the boat doesn't measure the wind, it is the forecast's.
With engine detection, the title says *Motoring* while the engine runs.

## Offline

<img src="screenshots/widget-offline.png" alt="Offline, last seen moored in Kiel 3 h ago: wind south-west 9 kn, gusts to 21 kn at 20:00, with the chart; the same with strong gusts of 31 kn; and offline, last seen under way to Marstal 3 h ago, without the weather" width="548">

The widget shows when Tellwind last heard from the boat, and what it was doing then. Often it is just a lost connection.

**Last seen moored**, it also shows the weather and wind now and the next 24 hours, as for a [moored](#moored) boat. The forecast
is for the boat's last known position. On iPhones with a narrow screen the small widget leaves out the chart.

**Last seen under way**, it shows no forecast, because the boat may be far from its last position by now. Warnings
still appear, for that last position.

## When something needs a look

<img src="screenshots/widget-warning.png" alt="Strong gusts: 31 kn at 20:00. House battery low: 28 %, 12.1 V" width="548">

The widget has room for one warning, the first of these that applies:

| Warning | When |
|---|---|
| Thunderstorms | in the forecast for the next 12 hours |
| Battery low | charge below 30 %; if only the voltage is known, below 11.9 V (24 V systems: 23.8 V) |
| Strong gusts | in the next 12 hours, from the boat's limit for weather warnings: 25 kn unless the owner changes it |

Where the widget shows the chart, a warning of strong gusts names the strongest gust in it, the one with the dot, even
when that is more than 12 hours ahead.

The owner can turn thunderstorms off in the settings for weather warnings. In the small widget the warning takes the
place of the title.

A battery shows only when it is low. To see it always on the Home Screen, change `BATTERY` near the top of the script to
`"always"`.

## On the Lock Screen

<img src="screenshots/widget-lock-screen.png" alt="The circular, rectangular and one-line widgets while moored, under way and offline" width="584">

| Widget | Shows |
|---|---|
| Circular | The wind now; offline a symbol, with the wind if the boat was last seen moored |
| Rectangular | What the boat does, and below it the warning, the arrival or the wind |
| One line, above the clock | What the boat does, with the arrival or the wind; no warnings |

Offline, they show the weather and its warnings only if the boat was last seen moored.

Anyone who can see your Lock Screen can read them.

## On the Apple Watch

<img src="screenshots/widget-watch.png" alt="Three watches with the Shortcut's answer while moored, under way and offline" width="700">

The Shortcut shows or speaks the same status in a few sentences, for example:

> Blue Haven: sailing to Marstal. There in about 3 hours, 14 nm to go. Speed 6.2 kn. Wind W 14 kn, gusts up to 21 kn in
> about 9 hours. Data from 2 minutes ago.

It asks Tellwind each time you run it, so the answer is as new as the boat's last data. It names every warning, not just
the first.

## When the widget can't show the boat

<img src="screenshots/widget-problem.png" alt="The key no longer works: create a new one in Tellwind. Tellwind can't be reached" width="548">

- **"The key no longer works":** the key was replaced or removed, or you are no longer on the boat's crew. Create a new
  one in **Settings → Connections** and paste the new script.
- **"Tellwind can't be reached":** there is no connection to your server. This only appears if the widget has never had
  an answer. Otherwise it keeps the last status, and the age in the corner grows.
- **"No weather data":** the weather service didn't answer, or the boat has no known position yet.

> **Not for navigation.** The widget is for planning and for watching the boat. What it shows can be old, so look at the
> age in the corner.
