# 3D Maze Explorer

I found this.

At first it was just dark corridors — grey walls, a flashlight, nothing else. I didn't know what I was looking at. I wandered around for a while, mapped it a little, started to get a feel for the shape of the place.

Then I found a door.

I walked through it and ended up somewhere else. Different walls, different light. I found another door after that. I'm not sure where this is going but I keep finding new rooms, new configurations, things that don't quite make sense together. I'm documenting what I find here as I go.

I'll keep investigating.

---

Later.

I plugged in a headset. I don't know why I hadn't tried it before — I think because I'd been treating this as something to look *at*. Through glass, at arm's length, mouse in hand, like an aquarium.

It isn't at arm's length.

The corridors have a real width. The ceiling sits a specific distance above my head, and it's lower than I'd been picturing. I ducked under a light fixture I have walked straight through a hundred times.

The flashlight is in my right hand now. Not stuck to my face — my hand. I can aim it down a side corridor without turning to look at it, and I keep catching myself doing exactly that: pointing the beam at something while keeping my eyes on the way out. I didn't decide to start doing that.

Left stick walks. Right stick turns me. I tried letting the right stick pitch the view as well and it was immediately, physically wrong — the horizon tilting like a boat deck. So it only turns now. That axis does nothing on purpose.

Something I hadn't thought about: my room is smaller than the maze. Three real steps forward and I'm through a wall that isn't in my room at all. I made the walls hold anyway. Walk into one on foot and the world slides under you so you stay out of it. It feels like being gently held back by something patient.

I stood in a doorway for a while after that. On the monitor I had *noticed* that the rooms don't quite fit together. Standing in one, at this scale, it isn't something you notice.

---

![public/welcome.png](public/welcome.png)

## Features

### 🌟 Core Gameplay
- **First-person controls** - WASD/arrow keys for movement, mouse for looking
- **Flashlight system** - Mouse-controlled beam that follows your cursor or points forward when mouse is captured
- **Collision detection** - Proper wall collision with smooth movement
- **Atmospheric lighting** - Ray-traced at load: soft shadows, bounced light, failing tubes, and light that stays in the room it belongs to
- **WebXR / VR** - "Enter VR" on any headset that supports it: left thumbstick walks and strafes, right thumbstick turns your body, the flashlight is held in your right hand, and either trigger opens a door

### 🚪 Door System
- **Interactive doors** - Randomly placed doors in maze walls (10% chance per wall)
- **They wait to be opened** - Stand at one and press E, or pull either trigger. Walking into a door does nothing
- **API integration** - Doors trigger calls to external API for multi-maze experiences
- **State persistence** - Your position and maze seed are saved when transitioning through doors
- **Return mechanism** - Come back to the same maze at your last position
- **Tally marks** - A door you have been through, in or out, has a chalk stroke on it for each time, up to fifteen. The one you came in by also says which floor it opened from, by number and name. Both are kept in your browser (`maze3d_doors` and `maze3d_doors_from` in local storage), by level and seed, and are never sent anywhere. Reset your seed at backrooms.zone and they are wiped off, because every door leads somewhere else. The game knows the seed only by a random name (`maze3d_seed`), and asks backrooms.zone whether it's still in use

### 🎲 Seeded Generation
- **Deterministic mazes** - Same seed always generates identical maze layout
- **URL-based seeds** - Pass `?seed=123` to generate specific mazes
- **Smart starting positions** - Algorithm finds open areas for better spawn points

## Getting Started

### Installation
```bash
npm install

# Copy environment configuration
cp .env.example .env

# Start development server
npm run dev
```

### Usage
- Visit `http://localhost:5173/` for a random maze
- Visit `http://localhost:5173/?seed=123` for a specific maze
- Visit `http://localhost:5173/level/6/house` for stairs, ramps and pits
- Press F to switch the flashlight on or off
- Click to capture mouse, then use WASD to move and mouse to look around
- On a headset, click "Enter VR": left stick moves, right stick turns, and the flashlight follows your right hand (the right trigger, or a pinch, switches it)
- Stand in front of a door and press E, or either trigger, to go through it (currently mocked for development)

### Getting inside it

You need the page to reach the headset, and you need it to arrive over something
the browser trusts — WebXR won't start otherwise, and it will not tell you why.
`http://localhost` counts as trusted. So instead of standing up HTTPS on your LAN
address, hand the headset a localhost of its own, down the USB cable:

```bash
# Quest: enable developer mode, plug in USB, accept the "Allow USB debugging"
# prompt that appears in the headset — you have to be wearing it to see it.
adb devices

npm run headset
```

That runs `adb reverse tcp:5173 tcp:5173` and pins Vite to that port. In the
headset browser, open `http://localhost:5173/level/0/house` and press "Enter VR".

The pin matters. Without `--strictPort` Vite quietly moves to 5174 when 5173 is
busy, the tunnel keeps pointing at the old port, and you get a blank page and no
explanation.

Edits reload through the same cable, which is stranger than it sounds. You can
change the colour of a wall and watch it change while you're standing next to it.

## Defining Levels

Custom levels let you change the look and feel of a maze without touching code. Each level is a JSON file that overrides any subset of the default settings.

### Creating a level file

Add a file at `public/static/level/<name>.json`. Any fields you omit fall back to the defaults shown in the table below.

```json
{
  "wallColor": "#8B4513",
  "floorColor": "#2c1810",
  "ceilingColor": "#1a0f08",
  "doorFrequency": 0.15,
  "ambientLight": 0.02,
  "lightSpacing": 12,
  "halfHeightPartitions": true,
  "halfHeightColor": "#6B3410",
  "halfHeightFrequency": 0.25,
  "widerRooms": false,
  "widerRoomFrequency": 0.0
}
```

### Playing a level

Navigate to `/level/<name>` — for example `/level/1` loads `public/static/level/1.json`. Seed parameters and hash-based state still work the same way: `/level/1?seed=42` or with a position hash.

### Config reference

| Field | Type | Default | Description |
|---|---|---|---|
| `wallColor` | CSS color | `#666666` | Color of full-height walls |
| `floorColor` | CSS color | `#444444` | Floor color |
| `ceilingColor` | CSS color | `#222222` | Ceiling color |
| `doorFrequency` | 0–1 | `0.1` | Probability that any given wall spawns a door |
| `ambientLight` | number | `0.05` | Base light level, darkened in corners by the light bake — `0` is pitch black |
| `lightIntensity` | number | `1` | Brightness multiplier for every fixture |
| `flickerFrequency` | 0–1 | `0.08` | Fraction of fixtures that stutter |
| `deadLightFrequency` | 0–1 | `0` | Fraction of fixtures that are burnt out |
| `haze` | number | `0` | How strongly lit air glows; try `0.02`–`0.05` |
| `exposure` / `bloom` | number | `1` | Post-processing multipliers |
| `shader` | string | — | `"film"` or `"vhs"`; anything else gets a clean grade |
| `lightSpacing` | integer | `8` | Base cell stride between ceiling lights; higher means fewer, dimmer levels |
| `halfHeightPartitions` | boolean | `false` | When true, some walls are rendered at half the normal height — the camera can see over them but the player cannot walk through |
| `halfHeightColor` | CSS color | `#555555` | Color of half-height partition walls |
| `halfHeightFrequency` | 0–1 | `0.3` | Fraction of eligible (non-door) walls that become half-height partitions |
| `widerRooms` | boolean | `false` | When true, some internal walls are removed after maze generation to create larger open areas |
| `widerRoomFrequency` | 0–1 | `0.2` | Probability that each internal wall is removed when `widerRooms` is enabled |
| `lightStyle` | string | — | Fixture type; `"porch"` is only beside doors, `"none"` leaves the flashlight as the only light |
| `flashlightSpill` | number | `0` | Light scattered around the beam, enough to see the few metres around you |
| `chambers` | list | — | Tall rooms: `{ "count": 2, "size": [8, 11], "height": 32 }`, size in cells, height in metres. List the biggest first. Unlit unless `"lit": true`. `"cavern": true` makes it one of the caverns below |
| `arches` | 0–1 | `0` | Chance that a wall left standing is opened into an archway |
| `pools` | object | — | Sunken pools and flooded corridors, see below |
| `tiers` | object | — | Floors at different heights, with ledges you can drop off but not climb, see below |
| `tunnels` | object | — | Low, unlit passages that bend, see below |
| `slides` | object | — | Waterslides from ledges down into pools, see below |
| `size` | [x, z] | `[25, 25]` | Cells each way |
| `darkness` | 0–1 | `0` | Share of the level where the lights are out, in patches rather than here and there |
| `carvings` | 0–1 | `0` | Chance that a wall face carries blind doorways, ribs or bosses, many left half cut |
| `doorStyle` | object | — | `{ "color", "plain", "glow" }` — `plain` drops the panels, `glow` is the fraction lit from behind |

### Levels with water in them

Add a `pools` block and basins are let into the floor. You wade down the steps,
or off the edge, and where it is too deep to stand you float. Doors and the place
you start are always dry. Every chamber gets a pool of its own as well.

```json
"pools": { "count": 14, "size": [2, 5], "depth": [0.9, 1.3], "floods": 8 }
```

| Field | Type | Default | Description |
|---|---|---|---|
| `count` | integer | `12` | Basins outside the chambers |
| `size` | [min, max] | `[2, 5]` | Side length of a basin, in cells |
| `depth` | [min, max] | `[0.9, 1.3]` | Metres. Past 1.35 you float |
| `deepFrequency` | 0–1 | `0.25` | Chance that a basin is a deep one instead. The first chamber always gets the deepest there is, unless this is `0` |
| `deepDepth` | [min, max] | `[4.5, 4.5]` | Metres, for the deep ones |
| `lit` | 0–1 | `0` | How often a pool has lamps in its sides. Likelier where `darkness` has put out the ceiling lights |
| `floods` | integer | `6` | Stretches of floor under ankle-deep water, walls and all |
| `everywhere` | boolean | `false` | Ankle-deep all over, except at the doors |
| `color` | CSS color | `#74e0e0` | What the water does to white light |

The basins are lined with `wallTexture`, so give it something you would tile a
pool with: `ceramic`. The `skylight` light style goes with it.

### Levels with ledges and tunnels

`tiers` puts the floor at several heights. It starts high where you wake up and
goes down raggedly from there; where two heights meet in the open there is a
ledge, with a dark line of tile along its edge. Dropping off is harmless and there
is no way to climb back, so the generator makes sure that from anywhere you can
end up there is a door you can walk to.

| Field | Type | Default | Description |
|---|---|---|---|
| `count` | integer | `1` | Heights the floor comes in |
| `drop` | number | `4.5` | Metres from each to the next |
| `coverage` | 0–1 | `0.6` | How much of the maze is below the top one |
| `overlooks` | 0–1 | `0.35` | How often a lower room has no ceiling beside a ledge |

`tunnels` are 1.9 metres wide and 2.3 high, with curved bends and no lights. Some
come out partway up the wall of somewhere lower.

| Field | Type | Default | Description |
|---|---|---|---|
| `count` | integer | `0` | How many to try for |
| `length` | [min, max] | `[6, 14]` | In cells |
| `floodFrequency` | 0–1 | `0.35` | Chance of ankle-deep water, in levels with pools |

Neither works together with `layers`.

### Levels with caverns and waterslides

A chamber with `"cavern": true` is on the lowest tier, and has walls and a ceiling that
fold and bulge like the inside of a cave, in the same `wallTexture` as everywhere else.
Its pool always has lamps in it, and that is most of the light there is. It needs
`tiers` or `tunnels`.

```json
"chambers": [{ "count": 2, "size": [10, 12], "height": 27, "cavern": true }],
"slides": { "count": 5, "tubes": 0.6 }
```

`slides` start from ledges, archways and tunnel mouths high up in chambers and end
over deep water, so they need `tiers` and `pools`. Walk in at the top and there is
nothing to do but look around until you're in the pool. That goes for headsets too.
Riding turns the view with the slide, which not everybody's stomach will thank you for.

| Field | Type | Default | Description |
|---|---|---|---|
| `count` | integer | — | How many to try for |
| `colors` | list of CSS colors | yellow, red, blue | Taken in turn |
| `tubes` | 0–1 | `0.5` | Chance that a long one is roofed over partway |

### Levels with more than one floor

Add a `layers` block and the level is built as a stack of storeys joined by
stairs and ramps, with pits cut through them and furniture against the walls:

```json
"layers": { "storeys": 5, "size": [14, 14], "stairs": 2, "ramps": 1, "pits": 3 }
```

The storeys wrap. The stairs up from the top one arrive at the bottom one, and a
pit runs through all of them, so there is no bottom: walk through a gap in the
railing and you keep falling until it goes dark and you wake up on another floor.

| Field | Type | Default | Description |
|---|---|---|---|
| `storeys` | integer | `5` | Distinct storeys before they repeat, at least 3 |
| `size` | [x, z] | `[14, 14]` | Footprint in cells, at least 8 each way |
| `stairs` / `ramps` | integer | `2` / `1` | Flights up from each storey. There is always at least one |
| `pits` | integer | `3` | Shafts through every storey |
| `pitSize` | [min, max] | `[2, 3]` | Shaft side length, in cells |
| `overlooks` | integer | `4` | Double-height rooms you can look down into, and survive falling into |
| `openness` | 0–1 | `0.5` | How freely rooms open into each other |
| `irregularity` | 0–1 | `0.8` | How far the plan is bent off square: uneven room sizes, leaning walls, corners cut off. `0` is a grid |
| `hallways` | integer | `2` | Long hallways on each storey, each ending in a room that comes to a point or fans out |
| `dimHallways` | 0–1 | `0.7` | Chance that a long hallway is lit at its ends and dark in between |
| `crawls` | integer | `1` | Places on each storey where the floor climbs until it nearly meets the ceiling, at a small door |
| `wallFrequency` | 0–1 | `0.2` | Chance that one side of a hole is walled off rather than railed |
| `gapFrequency` | 0–1 | `0.15` | Chance that a stretch of pit edge has no railing at all |
| `darkCorners` | integer | `2` | Pockets on each storey where no light works. Never beside a drop or a flight of stairs |
| `darkSize` | [min, max] | `[6, 12]` | Size of those pockets, in cells |
| `furniture` | 0–1 | `0.3` | Chance that a cell with a free wall is furnished |
| `woodColor` | CSS color | `#957246` | Banisters, caps and furniture |

`wallHeight`, textures, doors, half-height walls, pictures, fog and lights work as
usual. `widerRooms`, `openPlan`, `chambers`, `carvings`, `arches` and `pools` are ignored, floors
don't reflect, and lights go on the ceiling: `flush-mount`, `fluorescent`,
`ceiling-pendant` or `none`. Any other `lightStyle` gives flush mounts.

### Surface materials

`wallTexture`, `floorTexture` and `ceilingTexture` accept a `surface` spec: a
material drawn on the GPU at load, with matching bumps and roughness.

```json
"wallTexture": {
  "type": "surface",
  "material": "damask",
  "colors": ["#7d7a58", "#a59a68", "#5a4a30"],
  "tileSize": 3.2,
  "cells": [8, 7],
  "wear": 0.55
}
```

| Field | Description |
|---|---|
| `material` | `wallpaper`, `damask`, `carpet`, `ceiling-tile`, `planks`, `brick`, `flagstone`, `plaster`, `tile`, `concrete`, `slate`, `popcorn`, `ceramic`, `grass`, `paper`, `hedge`, `snow` |
| `colors` | Base, secondary (ink, second board, bare substrate), stain (mortar for brick and flagstone) |
| `tileSize` | Metres per repeat. On walls, use the wall height so grime settles at the skirting |
| `cells` | Motifs, boards or tiles per repeat |
| `wear` | `0` pristine – `1` derelict |

Leave the matching `*Color` at `#ffffff` or it will tint the material. A floor
with `floorRoughness` below `0.75` also picks up reflections. The older `noise`,
`layered-noise`, `grid` and `image` specs still work.

### Levels that do something

| Field | Type | Default | Description |
|---|---|---|---|
| `lockers` / `shops` | 0–1 | `0` | Chance that a plain wall is lined with lockers, or has a closed shop in it |
| `lockerColors` / `signColors` | list of CSS colors | — | What they are painted. Some of the signs are lit |
| `doorNumbers` | boolean | `false` | Brass numbers on the doors. `letMeOutOfHere()` lists them |
| `restless` | object | — | `{ "share": 0.3, "every": 2.5 }` — walls that move, see below |
| `bell` | object | — | `{ "every": 75, "dark": 25 }` — seconds from one bell to the next, and how long the lights stay out. The bell is silent until the page has been clicked on |
| `sky` | object | — | `{ "color": "#101a30" }` — night instead of a ceiling. Walls become fences half of `wallHeight` tall, except where there is a door. The stars hang in rows; `"scattered": true` lets go of them, and `"stars": 0` is an overcast night |
| `ink` | object | — | `{ "corrections": 0.06 }` — drawn instead of lit. The corrections are walls that have been crossed out, and you can walk through them |

`"lightStyle": "porch"` puts a lamp beside every door and nowhere else, and `pools`
takes a `murk`: at `1` the water is clear, at `7` you can't see your feet.

With `restless`, a `share` of the edges of the grid can change, a few of them `every`
so many seconds. Nothing moves in view or within three metres of you, and nothing
moves if it would cut part of the maze off. The map that `secretToEverybody()`
prints leaves these walls out, because it would be wrong by the time you read it.

`restless`, `sky` and `ink` don't work together with `layers`, `tiers` or `chambers`.

More things that turned out to be true of one place or another:

| Field | Type | Default | Description |
|---|---|---|---|
| `doorSigns` | object | — | `{ "text": ["GATE %"], "color": "#f2b91c", "ink": "#17191c", "lit": 0.85 }` — a sign over every door. `%` is any number |
| `ajar` | boolean | `false` | One door is always open a little, and there is a light on behind it |
| `glassBlocks` / `trainWindows` | 0–1 | `0` | Chance that a plain wall has glass blocks in it with something bright behind, or a window with the night going past |
| `stoop` | metres | — | How far you have to keep your head down |
| `joists` | object | — | `{ "every": 0.6, "depth": 0.17, "color": "#7d6548" }` — bare timber under the ceiling |
| `sway` | number | `0` | The floor moves underfoot. Not in a headset |
| `shy` | metres | — | Lights that go out when you get this close, and come back when you have gone |
| `negative` | boolean | `false` | Lamps cast darkness, and so does the flashlight |
| `snow` | object | — | `{ "amount": 1, "footprints": true }` — some of the footprints are ahead of you |
| `queue` | object | — | `{ "every": 45 }` — seconds between numbers on any `ticket-display`. The tickets in any `ticket-machine` are always one more |
| `train` | object | — | `{ "line": 9, "from": 5, "to": 17, "every": 58 }` — it stops along the north edge of a platform. Doors on that edge only open while it is there |
| `elevator` | object | — | `{ "cars": [[4, 8], [14, 8]], "names": ["L", "5"] }` — the cells it can be in. It is the same car |
| `loop` | object | — | `wrap: { "from": 12, "to": 32 }` brings you round to where you were along z. `rooms` are the corners of 9 by 9 copies of a room, and any can come after any other; those in `out` turn up once you have been through `after` of them |
| `model` | object | — | `{ "x": 26, "z": 25, "y": 0.93, "scale": 32 }` — the level itself, that many times smaller, with a light where you are |
| `sounds` | list | — | `pool`, `cough`, `tumble`, `hum`, `rails`, `wind`, `tannoy`. Silent until the page has been clicked on |

`pictures` takes `"crowded": true`, for up to four on a wall, and `layers` takes a `railColor`.

### Levels that bend

```json
"bend": { "curve": 0.5, "length": 46, "uneven": 0.3 }
```

Hallways curve, and no two are the same width. It is all still square underneath: doors
and saved positions are where they would be on the plan.

| Field | Type | Default | Description |
|---|---|---|---|
| `curve` | number | `0.35` | How far a hallway leans at its steepest, in metres per metre |
| `length` | metres | `30` | From one bend to the next |
| `uneven` | 0–1 | `0.2` | How much hallways vary in width |
| `scale` | [x, z] | `[1, 1]` | Stretches everything. `[0.42, 1]` is a corridor on a train |
| `period` | cells | — | The bends come round again, for a level that does |
| `still` | [x, z, w, d] | — | Cells where nothing bends |

It has no effect together with `layers`, `tiers`, `tunnels` or `slides`.

### Levels that aren't in ordinary space

```json
"hyperbolic": { "cell": 4.4, "rooms": 60, "ledges": 0.34, "doors": 40, "figures": 11 }
```

A grid of cubes in hyperbolic space (H³, the {4,3,5} honeycomb). Five cubes fit round every
edge, so corners are 72° and there is more room in every direction than there should be. The
hall is the twenty cubes that meet at one corner. Every solid face is a floor, and down is
whichever one you are standing on. A staircase in a corner belongs to both sides of it: go up
from one, leaning halfway between the two, and you come down onto the other. Where a floor ends at an opening you walk on over
the edge, if what is round it is near enough, and there is a railing if it isn't.

| Field | Type | Default | Description |
|---|---|---|---|
| `cell` | metres | `4.4` | Across a cube, from face to face |
| `rooms` | number | `60` | Cubes besides the hall's |
| `depth` | number | `4` | The most rooms there can be between the hall and any of them |
| `ledges` | 0–1 | `0.3` | Share of the faces inside the hall that are solid |
| `stairs` | 0–1 | `0.12` | Share of corners with stairs, past the ones needed to get about |
| `doors` | number | `40` | At most one to a cube. They are round, and open from any side or from on top. Any that can't be reached are left out |
| `figures` | number | `0` | Other people. They have their own ideas about down |

The rest of the config is ignored, apart from `fog`, `flashlight`, `exposure`, `bloom`,
`shader` and `shaderOptions`. A saved position is a distance and direction from the first cube.

### Levels with things left in them

```json
"props": { "walls": 0.5, "middles": 0.26, "kinds": { "beam-seats": 7, "suitcase": 3, "payphone": 1.2 } }
```

`kinds` is how common each is next to the others. `walls` and `middles` are how often a
stretch of wall, or the middle of a cell, has anything. Things collect in some parts of a
level and not in others, and you can't walk through them. `colors` and `woodColor` are what
they come in. `place` puts something somewhere in particular: `["armchair", 45, 53, 25, 0.4]`
is what, x and z in metres, degrees, and a number from 0 to 1 that makes it differ from the
others. Not with `layers`.

What has been seen so far: `advert`, `armchair`, `ashtray-stand`, `back-to-back`, `backdrop`, `basket`, `beam-seats`, `bed`, `bench`, `bin`, `bins`, `birdbath`, `book-cart`, `bookcase`, `bricks`, `cable-drum`, `card-catalogue`, `cartons`, `check-in`, `clock`, `costume-rack`, `crash-cart`, `curtain`, `desk`, `dining`, `extinguisher`, `facing-chair`, `flat-pack`, `flight-board`, `fold-seat`, `folding-table`, `gallery-bench`, `garden-bench`, `ghost-light`, `globe-lamp`, `gnome`, `guard-chair`, `hair-dryer`, `handrail`, `housekeeping-cart`, `hvac-unit`, `ice-machine`, `insulation`, `kitchen-units`, `leaning-canvas`, `locker-bench`, `low-shelves`, `luggage-cart`, `magazine-table`, `mailbox`, `make-up-table`, `map-board`, `model-table`, `nightstand`, `paint-tins`, `patio-chair`, `payphone`, `pipes`, `plant`, `plinth`, `price-tag`, `rack-island`, `racks`, `reading-table`, `recliner`, `rope-barrier`, `rug`, `sand-bags`, `scenery-flat`, `shrub`, `sinks`, `sled`, `snow-drift`, `snowman`, `sofa`, `stage-lamp`, `stone-urn`, `stray-chair`, `suitcase`, `television`, `theatre-row`, `ticket-display`, `ticket-machine`, `topiary`, `torchiere`, `towel-bin`, `trunk`, `vase`, `vending`, `waiting-chairs`, `wall-shelves`, `wardrobe`, `washers`, `water-cooler`, `wet-floor`, `wheelbarrow`, `wheelchair`.

### Levels with a floor plan

```json
"plan": { "rows": ["AAA", "ABA", "AAA"], "at": [3, 3], "gaps": ["AB"], "heights": { "B": 4.4 } }
```

One letter to a cell, laid over the maze. `#` is nothing at all, and `.` is whatever was there.

| Field | Description |
|---|---|
| `rows` / `at` | The letters, and the cell the first of them is in |
| `open` / `gaps` / `unseen` | Pairs of letters with no wall between them, with one way through (`"AB3"`: three), or with no way through and nothing to show for it |
| `loose` | Letters that keep the walls that were in them |
| `doors` | `"x,z,side"`: the only doors outside the loose parts |
| `heights` / `dark` / `tints` | By letter: the ceiling in metres, which have no lights, and colours for walls, floor and ceiling (`"#d9c06a,#b89a58"`) |
| `start` | Where you come in, and which way you are facing: `[x, z, degrees]` |

Not with `layers`, `tiers`, `tunnels` or `restless`.

### Levels that are not what they look like

A file in `public/static/sinister/` holds only what is different about the level with the same number. The rest comes from `public/static/level/`, and so do the walls and the doors. It is at `/sinister/<level>/<seed>`, with the seed of the original, and in `targets.txt` as `sinister/<level>/<seed>`. The chalk on a door calls it by the original's name. backrooms.zone only sends people there who have asked for Flickering or deeper.

What is wrong with it goes in `sinister`. Anybody caught is picked up, carried somewhere else in the same level, and put down. They are held facing whoever has them, which gives them something to look at that isn't moving. Except for its head. Nothing else is lost.

| Field | Default | Description |
|---|---|---|
| `provoked.speed` | `3.1` | On `hyperbolic` levels, people the flashlight touches come after you: metres a second. You walk at 4 |
| `provoked.memory` | `25` | Seconds they go on for without being lit again |
| `statues.moves` | | `"unseen"`: once noticed, they move whenever you can't see them. `"dark"`: they move while the lights are out after the `bell`, except in the beam of a flashlight |
| `statues.count` | `4` | How many |
| `statues.speed` | `3` | Metres a second. You walk at 5 |
| `statues.color` | `"#dedad0"` | |

Everybody is slower in a headset, them included. `statues` don't work with `layers`, `tiers`, `tunnels` or `restless`.

| URL | What I noticed |
|---|---|
| `/sinister/38/relativity` | The hall of staircases, a little darker than I remember. I put my light on one of the people. I shouldn't have |
| `/sinister/21/gallery` | The gallery, with some figures in it that aren't on plinths. They are very still while I'm looking |
| `/sinister/14/second-bell` | The school. There is somebody in the corridor who doesn't leave when the bell goes |

### Bundled examples

| Level | URL | Description |
|---|---|---|
| `0` | `/level/0/house` | Backrooms — yellow paper, damp carpet, a grid of fluorescents, some of them dying |
| `1` | `/level/1/ash-tree-lane` | After *House of Leaves* — blank grey slate, partly carved, no light but yours, and halls whose ceilings the beam never reaches |
| `2` | `/level/2/vhs` | Dungeon — stone blocks, wet flagstones, half-height walls, on tape |
| `3` | `/level/3/plaster` | Peeling plaster lit by dropped lanterns |
| `4` | `/level/4/pt` | A hallway — wall sconces over polished checkerboard |
| `5` | `/level/5/staufs-house` | Stauf's House — green damask, floorboards, pendant lamps, pictures |
| `6` | `/level/6/house` | A house somebody kept adding floors to — carpeted stairs, honey oak banisters, popcorn ceilings, and pits with more house at the bottom |
| `7` | `/level/7/poolrooms` | The poolrooms — white tile, arches, daylight from nowhere, deep water, unlit tunnels, ledges that only go one way, and waterslides down into caverns |
| `8` | `/level/8/level-c` | A car park — low concrete, fat columns, half the tubes dead, and decks you can drop between but not climb. No cars |
| `9` | `/level/9/cistern` | A cistern — brick arches over black water, and no light but yours |
| `10` | `/level/10/ward-6` | A ward at three in the morning — tile, long corridors, and a light on behind every door |
| `11` | `/level/11/archive` | An archive — nearly every wall stops at your chest, so you can see all of it and not how to cross it |
| `12` | `/level/12/hotel` | A hotel — the same corridor again, with numbers on the doors that don't go in order |
| `13` | `/level/13/atrium` | A mall — closed shops around an atrium, with the skylights still on |
| `14` | `/level/14/second-bell` | A school — lockers, and a bell. After it the lights go out towards you |
| `15` | `/level/15/outside` | Outside — grass, fences, porch lights. Look at the stars for a while |
| `16` | `/level/16/office` | An office — the walls you aren't looking at aren't where you left them |
| `17` | `/level/17/page` | The notebook — ink on paper, and some of the walls have been corrected |
| `18` | `/level/18/gate-14` | An airport at four in the morning — closed kiosks, rows of seats, and a sign over every door. It is the same gate |
| `19` | `/level/19/stairwell-b` | A fire stair — concrete and red railings. I went down for the lobby and passed the same landing |
| `20` | `/level/20/crawlspace` | Under a house — joists, brick, pipes. You can't stand up, and it is much longer than the house |
| `21` | `/level/21/gallery` | A gallery — white walls and good light, and nothing in any of the frames that gets clearer up close |
| `22` | `/level/22/flooded-stacks` | A library — shelves to your chest and water to your ankles. Your light comes back up at you |
| `23` | `/level/23/hedge` | A garden at night — hedges, urns, a wheelbarrow somebody was using. Some of the hedges have been moved |
| `24` | `/level/24/changing-rooms` | Changing rooms — lockers, wet tile, a bell. Somebody is swimming on the other side of the glass |
| `25` | `/level/25/motel` | A motel — numbered doors under porch lights, and an ice machine. One of the doors has been left open |
| `26` | `/level/26/laundromat` | A laundromat — every machine is empty except the one that is turning |
| `27` | `/level/27/server-room` | A server room — the lights go out where you are, and come back on where you were |
| `28` | `/level/28/waiting-room` | A waiting room — chairs, a cooler, a number on the wall. Yours is next |
| `29` | `/level/29/showroom` | A furniture showroom — bedrooms and kitchens with no ceilings, and a price on most of it |
| `30` | `/level/30/snow-day` | Outside, in snow — there are footprints going ahead. The tread is mine |
| `31` | `/level/31/sleeper` | A sleeper train — one corridor, numbered compartments, lights going past. It doesn't have an end |
| `32` | `/level/32/platform` | A station — a train comes about once a minute, and the doors don't stay open long |
| `33` | `/level/33/theatre` | Backstage — costumes, flats, a rope, and then you are on. The house is dark and not quite quiet |
| `34` | `/level/34/elevator` | A lift — six floors, and never the one you were on. The carpet in the car is always the same |
| `35` | `/level/35/model-home` | A house with a model of the house on a table — there is a light on in it, and it moves when you do |
| `36` | `/level/36/negative` | A house where the lamps are dark — turn the flashlight off, you will see more |
| `37` | `/level/37/same-room` | A sitting room with four ways out, all of them back into it — one thing is different each time |
| `38` | `/level/38/relativity` | A hall of staircases with no agreement about down. Some of the people on them are walking on what I would call a wall |

## Architecture

### Key Components

#### `App.tsx`
Main application component handling:
- URL parameter parsing for seeds
- Local storage management for maze state
- Door collision handling and API calls

#### `MazeGenerator.ts` 
Procedural maze generation using:
- Seeded random number generation for deterministic results
- Recursive backtracking algorithm for maze creation
- Smart starting position selection

#### `Maze3D.tsx` and `src/render/`
The maze and its light. Everything static is built once:
- `mazeLayout.ts` resolves the grid into unique wall segments and doors
- `mazeGeometry.ts` / `fixtures.ts` merge walls, trim, doors and lamps into
  blocks of 5×5 cells, so a view takes tens of draw calls rather than thousands
- `stackGenerator.ts`, `stackLayout.ts`, `stackGeometry.ts` and `furniture.ts` do
  the same job for levels with several storeys, sharing the bake and materials
- `src/utils/pools.ts` digs the basins; `water.ts` draws the water and, by following
  each refracted ray down through them, everything under it
- `surfaceTextures.ts` draws the wall, floor and ceiling materials on the GPU
- `lightmapBaker.ts` ray-traces area-light shadows and two bounces of indirect
  light against the wall grid, a few passes per frame, into a lightmap. Lamps
  are free at runtime, however many a level has
- `mazeMaterial.ts` feeds that lightmap to `MeshStandardMaterial`, adding floor
  reflections and light hanging in the air

#### `FirstPersonController.tsx`
Player movement system featuring:
- Keyboard input handling (WASD/arrows)
- Mouse look with pointer lock
- Wall collision detection
- Offering whichever door is in reach to `DoorHandle.tsx`, which listens for E and the triggers
- Stairs, ramps and falling on levels with several storeys (`src/utils/fall.ts`)
- VR locomotion: in a session the camera belongs to the headset, so the player
  is moved by transforming the `XROrigin` rig instead. Turning rotates the rig
  about the head so the world spins around the player, and the same wall
  collision applies to both stick movement and real-world walking.

#### `HyperbolicGame.tsx`
Takes over from `MazeGame.tsx` for levels with `hyperbolic`:
- `src/utils/lorentz.ts` moves things about in hyperbolic space with 4×4 matrices
- `src/utils/honeycomb.ts` lays out the cubes, stairs and doors, and has the `Walker`
  that both the player and the figures get about with
- `src/render/honeycombGeometry.ts` and `honeycombMaterial.ts` draw it. Straight lines
  stay straight in the projection they use, so nothing has to be bent or subdivided, and
  each eye of a headset gets its own true view
- `HyperbolicWorld.tsx` has the controls. The camera stays put and the level is moved.
  In a headset, a change of down happens in a blink rather than a swing

#### `HandFlashlight.tsx`
The VR flashlight: mounted on the right controller (or right hand) so the beam
points where the player aims rather than where they look. Registered as the
right-hand implementation on the XR store in `useHeadset.ts`.

#### `Flashlight.tsx`
The desktop flashlight: follows the cursor when it is free, the view when it is
captured. `FlashlightBeam.tsx` is the light itself, shared with VR: one
shadow-casting spotlight, plus a dim glow where the beam lands.

#### `src/shaders/PostEffects.tsx`
Desktop only: HDR, bloom, tone mapping and the film / VHS looks. If frames run
long it lowers the 3D resolution until they don't; the final pass stays sharp.

### Utilities

#### `doorUtils.ts`
Door interaction system:
- Coordinate hashing for unique door identification
- Mock API implementation (replace with real endpoint)
- Local storage utilities for state persistence

## Customization

### Maze Parameters
```typescript
// In App.tsx, modify these values:
const generator = new MazeGenerator(25, 25, seed); // width, height, seed
const cellSize = 4;     // Size of each maze cell
const wallHeight = 3;   // Height of walls
```

### Door Frequency
Set `doorFrequency` in the level file.

### Lighting
Set per level — see the config reference above. Fixture shapes, colours and
brightness live in `src/render/fixtures.ts`.

### Movement Speed
```typescript
// In FirstPersonController.tsx:
const moveSpeed = 5; // Adjust movement speed
```

### API Configuration
The door API can be configured via environment variables. Copy `.env.example` to `.env` and modify:

```bash
# Use mock API for offline development
VITE_USE_MOCK_DOOR_API=true

# Set your door API endpoint (used when mock is disabled)
VITE_DOOR_API_URL=https://your-api.com/door
```

**Mock API (Development):**
```bash
VITE_USE_MOCK_DOOR_API=true
```
- Returns to same domain without leaving localhost
- Simulates 500ms API delay
- Perfect for offline development

**Real API (Production):**
```bash
VITE_USE_MOCK_DOOR_API=false
VITE_DOOR_API_URL=https://backrooms.zone/door
```
- Makes actual HTTP requests to your endpoint
- Handles real redirections to external sites
- Requires network connectivity

## Technical Details

### Technologies Used
- **React 18** - UI framework
- **Three.js** - 3D graphics via @react-three/fiber
- **TypeScript** - Type safety
- **Vite** - Build tool and dev server

### Performance Considerations
- Maze geometry is memoized to prevent unnecessary re-renders
- Collision detection uses efficient spatial partitioning
- Lights are strategically placed to maintain good performance
- Shadow casting is selectively disabled where not needed

### Browser Requirements
- Modern browser with WebGL support
- Pointer Lock API support for mouse capture
- Local Storage for maze state persistence

## Development Notes

### Environment Configuration
The project supports both mock and real API modes via environment variables:

- **Mock Mode** (default): Perfect for offline development, keeps you in localhost
- **Real Mode**: Makes actual API calls to your configured endpoint

### API Response Format
Your door API should return JSON with a redirect URL:
```json
{
  "redirect_url": "https://destination-site.com/",
  "url": "https://fallback-url.com/"  // fallback if redirect_url not present
}
```

### CORS Configuration
For production deployment with real API calls, ensure your API endpoint has proper CORS headers configured to allow requests from your domain.

## Contributing

When adding new features:
1. Follow the existing TypeScript patterns
2. Use proper Three.js disposal for 3D objects
3. Memoize expensive computations
4. Test with different seeds to ensure deterministic behavior

## License

MIT License - Feel free to use this as a starting point for your own maze adventures!