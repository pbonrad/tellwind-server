/**
 * The numbers behind suggested routes, all in one place: what a way costs, what is closed, and how a line is drawn. m unless it
 * says otherwise. After a change of any of them: `npm run check:routes`, and a look at each line that changed.
 * Not here: how the map is read (seamap/channels.ts, seamap/waterways.ts), which "On the way" shares.
 */

// ---- What water costs (router.ts): times the length of the way through it ----

export interface Costs {
  /** The network of canals: open water rather than canals (owner, 2026-12-24). */
  canal: number
  /** Tight water: at its upper limit, and at the draft. */
  tight: [number, number]
  /** Too shallow water: at the draft, and for each metre missing on top; null: closed. */
  red: [number, number] | null
  /** Beside land, on top. */
  shore: number
  /** On top in the cell right beside land or too shallow water: the line would run along its edge. */
  edge: number
  /** On top where the water within `DEEPER.near` is deeper, by how much: at most this. */
  deeper: number
}

export const RECOMMENDED: Costs = { canal: 1.6, tight: [2, 4], red: null, shore: 0.5, edge: 3, deeper: 2 }
/** When there is no way without it: too shallow as briefly, and as little, as possible. */
export const THROUGH_RED: Costs = { canal: 1.6, tight: [2, 4], red: [10, 20], shore: 0.5, edge: 3, deeper: 2 }
export const SHORTEST: Costs = { canal: 1.05, tight: [1, 1.05], red: [1.6, 1.5], shore: 0.1, edge: 0.5, deeper: 0 }
/**
 * Rather in deep water when that is close by (`near`), than over a shoal or between rocks where the depth is just enough: off
 * Saint-Malo. Measured against the water around, so that a lake of much the same depth all over (IJsselmeer) is not
 * gone round: it grows with the square, a metre more hardly counts.
 * More than this below the draft and what is kept from it is no better: `channel` m beside a marked channel and where the survey is coarse,
 * `open` m in open water, where more water under the keel is no reason for a longer way (owner, 2026-12-28, Lelystad to Stavoren); never dearer than by the first.
 */
export const DEEPER = { near: 500, channel: 3, open: 1.5 }

/** Water of unknown depth, and water shallow only because a coarse survey lies beside land (`DOUBTFUL`, grid.ts). */
export const UNKNOWN_COST = 2
/** So many times that away from marks: no better than water known to be shallow (owner, 2027-01-02: off Amrum, La Rochelle). */
export const UNKNOWN_TIMES = 4
/** The marks count more than the chart's depth (owner, 2027-01-02: it needs tide): between them each metre too little costs this on top of 1, water of unknown depth as much as one metre. */
export const MARKED_SHALLOW = 0.3
export const DOUBTFUL_COST = 5
/** Between the marks of a channel that the depths don't show. */
export const CHANNEL_COST = 1.1
/** On top, just outside of them: up to so far from the channel's middle, where a coarse survey is worth least. */
export const BESIDE_COST = 2
export const BESIDE_CHANNEL_M = 150
/** Less between a marked channel's marks, in deep water too: rather there than alongside. Not dearer beside it: that would drive a line away from it. */
export const MARKED_LESS = 0.15
/**
 * Likewise in a fairway mapped as an area in open water (owner, 2026-12-28): stayed in rather than run beside, but no detour to one. At 0.08 Markermeer to Texel went out
 * to a junction of ships' lanes north of Enkhuizen, 0.35 nm longer: too much.
 */
export const OPEN_LESS = 0.05
/** The least any cell can cost. */
export const LEAST_COST = 1 - MARKED_LESS
/** On top by the router's `slow`, the price of the reason that counts in a cell (reasons.ts): nothing; a restricted area, the dangerous side of a cardinal mark, near wind turbines; close to a mark; right beside a breakwater; between two marks of a row the line wove through; in a wide fairway; behind a bank beside one; in a fairway in open water; across a row of marks to go round; over a bar, and near one (`OVER_BAR`). */
export const SLOW_COST = [0, 5, 1.5, 1.5, 3, -MARKED_LESS, 1.5, -OPEN_LESS, 40, 12, 4]
export const RESTRICTED = 1
export const CLOSE_TO_MARK = 2
/** A canal's line does not pay it, as dams along its banks are mapped as groynes (the Ringvaart at the Kagerplassen). */
export const BESIDE_WALL = 3
export const IN_ROW = 4
/** Between two marks of a row the line would cross, though only once: about two kilometres. */
export const ACROSS_ROW = 8
/**
 * Rather in a wide fairway than outside of it (owner, 2026-12-27; before, a small boat stayed outside, as beside the Elbe), as between the marks of a
 * narrow one, and on no side of it (2026-12-28). Lines of canals and fairways on the map pay neither.
 */
export const IN_FAIRWAY = 5
export const BEHIND_BANK = 6
export const OPEN_FAIRWAY = 7
/**
 * Such a fairway counts up to so far `beside` its marks (m): there a gully behind a bank too shallow for the boat is dear, one with another bank at most so far (`gully`) on its other side, where a line goes on for this share of a leg `along` it.
 * One mapped as an area counts as much where land or water too shallow for the boat is this near (`danger`), the way among skerries and banks; in open water less (`OPEN_LESS`).
 * Its middle is where going on from the edge leads less than so many cells further from it for each cell (`climb`).
 */
export const FAIRWAY_M = { beside: 2500, gully: 1500, along: 0.3, danger: 1000, climb: 0.5 } as const
/** Over a bar outside of the buoys, and near one, once a line leads over one: first dear, then less so. */
export const OVER_BAR = [{ on: 9, near: 10 }, { on: 10, near: 2 }] as const
/** Open water: so many tenths of a cell from land and from what is too shallow. With 25 and more the lines off Stavoren and out of the Ketelmeer went wrong again (2027-01-02). */
export const OPEN_TENTHS = 15
/** Beside land means nearer than this. */
export const SHORE_M = 300

// ---- Where a route starts and ends (router.ts) ----

/** Water smaller than this (m²) is a harbour basin or a pond: no route starts there. */
export const WATER_M2 = 10_000_000
/** A network of canals this long is a water one may start in, without any large water beside it. */
export const NETWORK_M = 20_000
/** An end is moved at most this far to such water. */
export const MOVED_MAX_M = 3704
/**
 * Moved so much further only for want of depth, the way on through too shallow water goes first: a harbour that is reached at high
 * water (Titchmarsh Marina, 2026-12-26), while the nearest deep water lay across the land, off the beach of the Naze.
 */
export const MOVED_FOR_DEPTH_M = 500
/**
 * So near to such a harbour (about an hour's sail) the water counts as high as its shallowest place needs: whoever gets in there
 * has as much more everywhere around, and need not go round what is deeper than that (owner, 2026-12-26: straight to Pye End). Further off it may be low water again.
 */
export const HIGH_WATER_M = 9260
/** Water there as shallow as the shallowest place of the way in, on top; it grows with the square: what is a little too shallow at the lowest tide hardly counts, flats falling dry do. */
export const HIGH_WATER_COST = 10
/** A route starts on the network only where that is so much nearer than open water (cells): out there the depths decide. */
export const NETWORK_LATER = 3
/** Between a cell and a point of the network in it: about how far apart they are (cells). */
export const CHANGE_COST = 0.7

// ---- Which routes are offered, and what is given up for one (suggest.ts) ----

/** The shortest is offered when it saves at least this much. */
export const SAVES = { metres: 5556, share: 0.2 }
/**
 * Too shallow by a coarse survey only, for at most so much more than the way round (`most`, m), and with land, drying ground or water of unknown depth so `near` (m): its slope from there may not
 * exist, as in "On the way" (`dropFeet`, seascape/along.ts). Such a way goes first where it saves as much, the one round it second (owner, 2026-12-28: the Lefkas canal, 27 nm, not 42 round the island).
 */
export const SLOPE_RED = { most: 500, near: 300 } as const
/** How much shorter than one of `length` another way has to be. */
export const savesEnough = (length: number) => Math.max(SAVES.metres, length * SAVES.share)
/** A way round is explained by at most so many bridges and locks; behind more of them there is no way for this boat, and nothing is said. */
export const MOST_BLOCKERS = 3
/** Kept from mapped rocks; less only where there is no way else. */
export const ROCK_RADII = [100, 50]
/** What is given up, one after the other, when there is no way without: the distance from rocks, at the very last staying out of areas with entry prohibited. */
export interface Last {
  through: boolean
  radii: readonly number[]
}
export const LASTS: Last[] = [
  { through: false, radii: ROCK_RADII },
  { through: false, radii: [0] },
  { through: true, radii: [...ROCK_RADII, 0] },
]

/** Searched again at most so often; with canals, whose culverts and widths are only known once looked at, more often. */
export const MOST_SEARCHES = 12
export const MOST_WITH_CANALS = 25
/** Marked channels are looked for this far around both ends and the shortest way. */
export const CHANNELS_M = { ends: 2000, way: 700 }

/**
 * A safe water mark near a start or end often is the entrance of the channel there (owner, 2026-12-26: Pye End): the recommended line leads past it where
 * it lies `off` it (m; nearer it does already), `within` so far of an end and not right at it (`least`), and the way
 * between is at most `longer` by this share of it. `beside`: so far from the mark itself. Never through more too shallow water, nearer to rocks or into a prohibited area. Not where the line is in a mapped fairway there: it has found the way in (Ketelmeer).
 * `sea`: one at the open sea, up to `before` from a red or green mark as well that the line passes within `past` between it and that end, is the entrance of its channel from further `off`, `within` more and a little `longer` (owner, 2027-01-01: Helgoland to Esbjerg). Not one of a channel the line has nothing to do with (off Kiel).
 */
export const SAFE_WATER = { off: [100, 1000], within: 9260, least: 300, longer: 0.1, beside: 60, sea: { off: 5556, before: 3704, past: 1852, within: 18_520, longer: 0.15 } } as const

/**
 * Red or green marks up to `apart` (m) from the next one of their colour, those of a fairway too wide for pairs, are a row. A line that crosses one row
 * out and back within `hop` (m; for longer it follows the row's other side: Stavoren to Lemmer) is searched again with it dear to cross (owner, 2026-12-26: off Harwich, round the outside of a red buoy into the ships' channel);
 * `apart` was 1300 until 2026-12-28: in the Texelstroom the next red buoy is 1800 m on, and a line cut the corner outside of one (owner), off Helsinki 3 km; `hop` 1852 and `longer` 250: a bend cut over 2.6 km (Harlingen to Terschelling).
 * One crossed only once is gone round as well (`Search.roundRows`, owner, 2026-12-28: the Vrouwezand before Stavoren), where that is at most this share longer (`round`), always up to `longer`, never over `most` (m). Up to so many
 * `rows` for each route, each searched up to so many times (`looks`), as every line shows more of it. Only a row with `least` pairs of marks up to `close` (m) apart that reaches over `long` (m): marks among islands are none (Nynäshamn, Olbia).
 * One side of a fairway, most of its marks with the other colour within `across` (m), is crossed to a harbour behind it (Oudeschild).
 * Taken where it is at most so much `longer` (m) and has no more too shallow water. Dear for every line, 15 of the 27 known routes changed, some for the worse.
 */
export const MARK_ROW = { apart: 3200, hop: 2778, longer: 500, round: 0.1, most: 3000, looks: 3, rows: 3, least: 3, close: 1500, long: 2000, across: 1500 } as const
/**
 * A single red or green mark is not passed behind, away from its fairway, where a way on its right side is hardly longer (`MARK_ROW.longer`; owner, 2027-01-01: out of Cork). On which side the fairway lies says the nearest mark of the other
 * colour up to `across` (m) away, unless another one up to `unsure` times as far stands on the line's side; nothing where that nearest one has another mark as its partner, nearer than this share (`partner`) of the way (Birkholm's harbour). Not for the marks of a row of gates, pairs far apart (`gatesIn`; `beside`: so much further from its middle than half its width, m), which a line may leave between two of them (owner, 2027-01-01: Warnemünde). Only where the line is that side by more than an angle (`cos`), not where it crosses the fairway beside the mark.
 * A line counts up to `wide` times the fairway's width from the mark (further off it is on another way: 0.9 and 1 moved lines off Lowestoft and Ramsgate for the worse, those put right pass within 0.55), the new one up to `wider` times; so far the water behind it is dear as well, so that the way round is no better on the far side. One that only moves further out is not taken. Nor where the line is in a lane for pleasure craft (`Lanes`) or up to `track` (m) from a recommended track on the map: those lead outside of the ships' buoys on purpose (owner, 2027-01-01). Those within `hop` (m) along the line go together, up to `most` places for each route. Not taken with more than `turn` degrees of turning in all (Cork: 64).
 */
export const MARK_SIDE = { across: 1500, unsure: 1.5, cos: 0.5, wide: 0.6, wider: 1.5, hop: 2778, turn: 90, track: 100, partner: 0.5, beside: 40, most: 4 } as const
/**
 * A mark up to `own` (m) from the line is on its wrong side where all others up to `near` (m) from it say so, up to `each` of them before and after it within `hop` (m), `least` in all (owner, 2027-01-01). Not where one of the other colour stands on the line's side of it (`cos` of the angle between the two). The water behind it is dear as a fan, up to `fan` degrees to either side, or the line slips past nearer to it.
 * So it finds D 1 and Warden, none on the seven approaches the owner drew and one on the owner's 17 routes; nearer ones only (700, or 2778 along the line) miss Warden, two before and after find three.
 */
export const ODD_MARK = { cos: 0.7, fan: 40, own: 700, near: 1000, hop: 5556, each: 3, least: 3 } as const
/**
 * A line follows a fairway by the names of its marks (`againstSeries`, owner, 2027-01-02) where it passes at least `least` others of it within `near` (m), up to `each` before and after a mark and `hop` (m) along. Their numbers go up or down along it,
 * all but a few (`counting`: this share more one way than the other), and this share of them (`agree`) is passed on the other side than the mark that is wrong. One of a gate up to `close` (m) from the line counts also where the line leaves the fairway there: the right side of it is no way round.
 */
export const NAMED = { near: 300, close: 50, each: 4, least: 3, hop: 6000, counting: 0.7, agree: 0.75 } as const
/**
 * A line that still passes a mark up to `off` (m) behind it is moved past its other side on the spot (`besideMark`): a grid's cells are too large for a search to do so. Halfway to the mark across, or the first of these distances (`room`, m)
 * where the water allows, in place of up to `points` corners before and after it, at most `longer` (m) for each and with no more than `turn` degrees of turning; up to `most` for a route.
 */
export const ASIDE = { off: 150, room: [60, 45, 32], points: 3, longer: 100, turn: 60, most: 12 } as const
/**
 * A line goes through every pair of marks of the fairway it follows (owner, 2027-01-02: "if there are seamarks, better to follow them"): a pair up to `width` (m) wide whose middle it passes up to `off` (m) away, heading through it (`cos` of the angle to the line's course over `course` m before and after),
 * red and green on the same sides as at a pair of the same fairway it goes through up to `next` (m) before or after. Moved on the spot, off the line and back at a corner or `from` so many metres before and after it, or where no straight way leads there `around` what lies between from so far; at most `longer` (m) and `turn` degrees of turning more for each, up to `most` for a route; at the `end` of a row, where the line leaves the fairway or comes into it, only so much longer, or it goes on to a pair and back (Warnemünde, Volendam: 150 and 190); up to `looks` ways that pass a mark behind are put right on the way.
 */
export const THROUGH = { width: 300, off: 400, cos: 0.75, course: 250, next: 2500, from: [150, 300, 600, 1000], around: [600, 1200, 2400], longer: 200, turn: 170, end: 100, looks: 4, most: 24 } as const
/**
 * A line that turns by `turn` degrees or more and within `long` (m) back again by as much is made straighter where it can be (owner, 2027-01-02): one of the two corners left out, both, or one in the place of them. At most `longer` (m), with no more water too shallow, through as many pairs of marks, each mark on the side it was and no closer than `near` (m), or than before.
 */
export const KINK = { turn: 20, long: 500, longer: 15, near: 30, rounds: 60 } as const
/**
 * On a fairway mapped as an area a route stays in it where that is not much longer (owner, 2026-12-28): a line that leaves one and is back in one within `hop` (m), more than `off` (m) long outside, is
 * searched again with its edge there dear to cross, by the same terms as a row of marks. Up to `most` such places for each route, the longest first; dear up to `beside` (m) further
 * along the edge, or the line slips out there. Only near a danger at both ends, or with a red or green mark within `marks` (m) of the part outside: a ships' lane in open water without buoys is no reason to keep to it (Houtribsluis). Not taken with more than `turn` degrees of turning in all: no bump for it (Lemmer). It finds what the rows miss: the last buoy before a harbour (Roompot), other channels' marks in between (Helsinki).
 */
export const LEFT = { hop: 5556, off: 150, beside: 500, turn: 55, most: 4, marks: 750 } as const

/**
 * Between a harbour or an inlet and the open sea a route stays in the buoyed channel until it is past the bar (owner, 2026-12-31: Vlieland, over the Gronden van Stortemelk with 2 m at the lowest tide), up to `longer` (m) for it.
 * A bar is water with less than `under` (m) under the keel up to `beside` (m) from the open sea: water of `deep` (cm) with `room` (m) of it all round, looked at in blocks of `block` (m), `most` of each as deep.
 * Water less than `deep` up to `near` (m) from one is dear as well: no line close along its edge, or between two parts of it.
 * Only a line over more than `least` (m) of one is searched again. Taken where at most this `share` of that is left and it runs `marked` (m) more between marks: a shoal off a coast without a channel past it is none,
 * unless the way round is so short that it takes at most `clear` m more for each m of shallow water it keeps off (owner, 2027-01-01: Morbihan to Belle-Île, 2 km of it for 0.6 km more, 0.31) and weaves through no more marks. At 0.37 the way straight over at high water would go, which the owner wants; Marstal at 0.7, the Solent and Vigo at 3.
 * That channel is followed to its end, not left between its last two buoys (owner, 2026-12-31), for up to `last` (m) more: two marks of one colour up to `gap` (m) apart, each with one of the other colour within `across` (m), are not passed between near the sea, looked at `looks` times.
 */
export const BAR = { longer: 9260, under: 3, beside: 5556, near: 926, deep: 1000, room: 3704, block: 370, most: 0.9, least: 200, share: 0.5, marked: 500, clear: 0.33, last: 1852, across: 2000, gap: 3200, looks: 4 } as const

// ---- Marks, structures and areas (obstacles.ts) ----

/** The wrong side of a cardinal mark is closed this many times as far as rocks are. */
export const CARDINAL_FACTOR = 1.5
/** All round it, so many times as far as rocks; beside a marked channel that leads past it, this many metres. */
export const CARDINAL_ROUND = { factor: 0.75, channel: 25 }
/** Further out on the wrong side, up to this far from the mark or to land, the water is gone round unless that is far: it may mark a bank that wide. */
export const CARDINAL_SIDE_M = 1000
/**
 * A shoal with marks around it is gone round as a whole (shoals.ts): water shallower than `level` (cm) with gaps up to `gap`
 * between is one, a mark belongs to one up to `reach` away on its dangerous side (`side`: the cosine at the edge), from so many
 * `marks` on; with more land than `coast` (m²) it is a coast. 4, 5 and 6 m gave the same routes (2026-12-25: Les Minquiers).
 */
export const SHOAL = { level: 400, gap: 2500, reach: 10_000, side: 0.17, marks: 3, coast: 5_000_000 }
/** Tiles are read this far around a line, so that such a mark is known. */
export const TILE_BUFFER_M = CARDINAL_SIDE_M
/** Where there is room a line rather keeps this far from a mark on every side: cardinal, red or green; one of a wide fairway more, so that no line between two others touches it. */
export const ROOM_M = { cardinal: 250, lateral: 50, fairway: 150 }
/** Straight on from a channel's end the water stays open beside cardinal marks, this far. */
export const AHEAD_M = 500
/** A line rather goes in this much of a channel's width, not along the row of its marks. */
export const MIDDLE = 0.7
/** Round wind turbines and platforms, not between those of a farm; unless that is far, or a marked channel leads past. */
export const STRUCTURE_M = 500
/** Land narrower than so many cells may lie between two of them unseen: its edges are walls. */
export const THIN_LAND = 1.5
/** Areas with entry restricted are read whole, so that the search goes round them at once: at most so many tiles. */
export const MOST_AREA_TILES = 200

// ---- Traffic separation schemes (schemes.ts) ----

/**
 * Owner, 2026-12-28: gone round where that is at most this `share` longer, and no more than `longer` (m); else crossed right across.
 * On top in a lane or zone, times the square of the cosine between course and traffic: `along` it, and `against` it in a lane: a line may be some 25° off a right angle rather than turn before each lane and back again (owner, 2026-12-28; at 6 and 12 it zigzagged off IJmuiden).
 * `beside`: rather so far from them (m), at `near` on top: little, or a long way beside one is dearer than across it (owner, 2026-12-28: out of IJmuiden south of its scheme; at 1 a route went north, 3.5 nm longer). `turn`: a corner inside one, as if so much longer (m). `widest`: a lane has a zone or a boundary this near (m) on one side.
 */
export const SCHEME = { share: 0.1, longer: 5556, along: 1, against: 6, beside: 1852, near: 0.25, turn: 1852, widest: 9260 } as const

// ---- Lanes for pleasure craft (lanes.ts) ----

/**
 * Owner, 2026-12-28 (Amsterdam). A lane is `narrowest` to `widest` (m) between the fairway's own row and the one for pleasure craft, whose buoys stand up to `next` apart; the marks of the other colour, up to
 * `across`, tell on which side the fairway lies. On top: up to `outside` its row, of which the first `row` cells are the row itself: about a kilometre for each time it is crossed. Lane and fairway cost the same.
 */
export const SPORT = { next: 1000, narrowest: 40, widest: 300, across: 1500, outside: 150, row: 1.5, cost: { outside: 1.5, row: 15 } } as const

// ---- How the line is drawn (draw.ts) ----

/** A corner more has to save this much: the course is changed only where that is worth it (owner, 2026-12-25; 100 before: in and out between marks west of Den Oever). */
export const CORNER_M = 250
/** Near its corners a line may turn anywhere: a place to do so this often, up to this far from them; elsewhere so many over its whole length. Beside a cardinal mark at so many times its `ROOM_M`: the legs from there pass nearer than the corner. */
export const TURNS = { every: 40, corner: 200, along: 100, room: 1.2 }
/** A bend this far (m) from every red, green or cardinal mark is in open water: two corners there become one, looked for this often and this far (m) past the next one; one alone moves in towards the straight way, in so many steps (`inwards`), at most so much `dearer`; one that saves less than `spared` goes. */
export const BEND = { marks: 1000, every: 100, far: 1000, inwards: 20, dearer: 1.05, spared: 1.02 }
/**
 * In the middle of a fairway (owner, 2026-12-28): each corner in one, at most `most` at a time, may move up to `cells` to a place near its middle (at most `middle` of the way to its edge; one of every few cells, `every`, the nearest `places`),
 * and a leg along the edge costs so much more (`edge`), none of it in the middle. A leg longer than `leg` (m) may turn at up to `parts` - 1 places on its way too (`extra`: places for each).
 * At most this share `longer`, or as much as past a row of marks where that is more.
 */
export const FAIRWAY_TURNS = { cells: 26, most: 8, edge: 0.4, middle: 0.2, every: 3, places: 80, extra: 25, leg: 1500, parts: 4, longer: 0.03 }
/** A line is made straighter at most so often: each time it finds new places to turn on the straighter one. */
export const MOST_ROUNDS = 5
/** A canal's line needs no more points than keep it this near: few enough to edit, and for a plotter. */
export const CANAL_LINE_M = 3
/** Along canals a leg may be this far from their mapped lines where there is as much water on both sides of it, but not at a lock or bridge: no point more than needed (owner, 2026-12-25). */
export const STRAIGHT_M = 10

// ---- Canals (canals.ts) ----

/** Joins of loose ends: rather not (times their length). */
export const JOINED = 3
/**
 * A fairway's line over water a fine survey shows as too shallow: so many times its length more for each metre missing. Not
 * closed: a bar may be the only way in, at high water. Not between marks: they agree with the line, and the survey may be the
 * older one (the Slenk, 2026-12-25). At 16 no line got better than at 8.
 */
export const FAIRWAY_SHALLOW = 8
/** A bank falling dry counts as this much higher than the lowest tide (m): never the way with water enough right beside it (Hamford Water, 2026-12-28). */
export const DRIES_M = 3
/** A canal has to be so much wider than the boat; a boat whose beam is not known counts as `BEAM_M` wide. */
export const WIDER_M = 6
export const BEAM_M = 4
/** A canal narrower than `NARROW_M` for a boat higher than `TALL_M`, times its length: bridges may be missing on the map. */
export const TALL_M = 4
export const NARROW_M = 20
export const NARROW = 6
/** Narrow for less than this is a bridge or a gate. */
export const NARROW_RUN_M = 100
/** Water smaller than this (m²) is a puddle in the depths, no water a canal ends in. */
export const PUDDLE_M2 = 300_000
/** Buoys that say no entry close a line this near, and one between two this near each other. */
export const NO_ENTRY_M = 8
export const NO_ENTRY_ROW_M = 40
/** These close a canal's line where they cross it; the gates of the other barriers stand open but in a flood. */
export const CLOSES_LINES = new Set(['dam', 'weir'])

// ---- Locks (passages.ts, canals.ts) and what they and bridges cost, as if the way were so much longer ----

/** A lock 2 nm, a bridge that has to open half a mile, one that may be too low 5 nm. */
export const TOLL = { lock: 3704, opens: 926, unknown: 9260 }
/** A bridge too low, only to find out which one closes the way. */
export const CLOSED_TOLL = 37_040
/**
 * A chamber wider than this is made for ships: a mile more, so that a smaller one beside it goes first (owner,
 * 2026-12-25: of IJmuiden's locks yachts take the small ones, of the Oranjesluizen the northern chamber), and still used
 * where it is the only one.
 */
export const SHIPS_M = 20
export const SHIPS_TOLL = 1852
/** A line leads through a chamber with so much of it inside, looked at in such steps. */
export const THROUGH_M = 20
export const CHAMBER_STEP_M = 5
/** A lock that is closed closes the lines this near its chambers' middles. */
export const CHAMBER_M = 20
/** Chambers this near are one lock, one after the other as in a flight; as in "On the way" (seamap/features.ts). */
export const SAME_LOCK_M = 250
/** Gates this near a lock of a register belong to it; a line passes them this near, and its chamber this near. */
export const SLUICE_M = 150
export const ON_GATE_M = 4
export const BESIDE_CHAMBER_M = 6
/** From the middle of a lock's chamber to the land beside it at most. */
export const LOCK_SIDE_M = 150

// ---- Bridges (passages.ts on canals, canals.ts over open water) ----

/** A bridge belongs to the lines this near. */
export const ON_M = 30
/** One bridge: a span that opens this near to a fixed one, or of the same name within `SAME_NAMED_M`. */
export const SAME_BRIDGE_M = 60
export const SAME_NAMED_M = 300
/** Over open water, spans of one name up to this far apart are one bridge. */
export const SPAN_M = 1000
/** Rows of spans further apart are one bridge up to this long where they point at each other (the sine between). */
export const LONGEST_M = 6000
export const IN_LINE = 0.17
/** Such a bridge goes on to land so many times its own length, but at least and at most so far. */
export const TO_LAND = { least: 500, times: 2, most: 5000 }
/** A single bridge crosses water at most so wide; one mapped as a point where the water is narrowest, in so many directions. */
export const SINGLE_M = 1000
export const DIRECTIONS = 16

// ---- Passages too long for one search (rough.ts, long.ts) ----

/**
 * Tried out on the 18 passages of scripts/routes/long.json (31 December 2026), none of them measured further. Longer than `longest` (m, about 400 nm; owner) stays too far, as does an overview of more than `cells`. Around both ends it takes
 * at least `margin` (m) of water, and this `share` of their distance; an end is moved at most `moved` (m), as harbours are not on the overview. A cell costs its length, more `near` (m) the `shore`, where too `shallow`, and where `unknown`;
 * of the way at most so many `corners` are looked at to straighten it. A part's area is at most this share (`area`) of the search's limit: smaller ones are faster by more than there are more of them. None is shorter than `part` (m), and the rough way
 * stays `inside` the 10 nm the search sees around its ends (m); of different lengths they cost more (`uneven`). Spots are looked at every `step` (m); one lies at least `least` (m) from land and from water under `deep` (cm), beyond `clear` more is no better, `lane` (m)
 * from ships' lanes along the way, `marks` (m) from marks and structures. Across a split the way is worked out again from up to `seam` (m) on each side, less than `half` of the part, and taken unless it is more than `spared` (m) longer; a bridge is on a line within `passes` (m).
 * One search would do, but over more than this share of its limit (`whole`) it takes up to a minute, parts a third of that (Helgoland to Esbjerg, IJmuiden to Lowestoft; owner, 2027-01-01): parts first where the rough way is at most `direct` times the distance.
 * Among islands it is not (Nynäshamn to Sandhamn 1.2, the open sea at most 1.06), and canals have none.
 */
export const ROUGH = {
  longest: 740_800, cells: 12_000_000, margin: 74_080, share: 0.35, moved: 14_816,
  near: 3704, shore: 0.5, shallow: 8, unknown: 3, corners: 400,
  area: 0.4, part: 9260, inside: 14_816, uneven: 0.5,
  step: 926, least: 1852, clear: 9260, deep: 1000, lane: 1852, marks: 926,
  seam: 22_224, half: 0.45, spared: 50, passes: 200,
  whole: 0.5, direct: 1.1,
} as const

// ---- Fairways by their marks (owner, 2027-01-02: "The marks are there to be followed") ----

/** Two triangles of marks no wider than this to each side make a channel, wider ones a fairway without edges (m). */
export const CHANNEL_HALF_M = 150
/** A named fairway's piece between two marks counts as one where no others stand between, from this far apart (m); so long it opens no water the depths close. */
export const NAMED_GAP_M = 1500
/** No step takes more of a line out of a fairway it follows (m). */
export const KEPT_IN_M = 200
/** On to the end of a named fairway a line follows for `follows` and leaves `least` before it: at most `share` and `longer` more, looked at `tries` times (m). */
export const TO_THE_END = { share: 0.1, longer: 6000, follows: 400, least: 400, tries: 3, within: 40, gains: 0.6 }
/** The network of fairways (network.ts): a metre in one costs `less`, one is joined from up to `reach` beside the line; on top for a change, a row crossed, a pair passed behind its marks (m). */
export const NETWORK = { less: 0.6, reach: 2500, change: 60, row: 300, wing: 400 }
/** From so much water of unknown depth on a line (m) a way through shallow water is asked for as well, and taken where it is this much shorter, or hardly longer with less than half as much that is unknown or shallow. */
export const UNSURE_WAY = { most: 300, shorter: 0.9, longer: 1.1 }
