# Lance

3D replays of matches from **any Roblox game**, right in the browser. The game records, the site plays it back: rotate the camera, go back in time, follow a player and send a link to an exact moment.

**Live:** https://lance-replay-sigma.vercel.app, in English and in [Brazilian Portuguese](https://lance-replay-sigma.vercel.app/?lang=pt)

![Football match in 3D, with a score per team and one timeline lane per player](docs/preview.jpg)

The same viewer understands very different games, because it records what every Roblox game has: positions, health, teams, `leaderstats` and whatever moves. This is a recording of the official Roblox racing template, with no setup at all. The recorder found the car and its wheels, and measured the shape of the track and the rocks:

![Blue car on a desert track, followed by the camera](docs/racing.jpg)

Parkour has no teams and no combat, so the scoreboard becomes a ranking by stage:

![Parkour race on a tower, ranked by stage](docs/parkour.jpg)

## Try it

```sh
npm install
npm run dev
```

Open http://localhost:5173 and switch between football, parkour and combat. The examples are simulated by code (`npm run demos` generates them again), so you need neither a database nor Roblox.

## What it understands on its own

| In the game | In the replay |
| --- | --- |
| `leaderstats` | Scoreboard: totals per team, or a ranking if there are no teams |
| A score that rarely goes up (goals, stages, laps) | Moments on the timeline |
| A score that goes up all the time (coins, XP) | Just the value, without cluttering the timeline |
| Teams, including changes mid-match | Player and lane colors |
| Health, deaths and the tool being held | Health bar, fall and weapon name |
| Ammo going down, or a click with the tool | Shots and hits, with the target and killer inferred |
| Zombies, bosses and targets (any `Humanoid`) | Figures with their own health, including those that revive |
| Doors, cars, projectiles, platforms, debris | Objects that move and rotate |
| Parts that appear, disappear or change color | Scenery that changes, even when the whole map is swapped |
| Parts, meshes and terrain | 3D scenery |

With one more line, you also get:

- **A name and a lane for a ball, car or boss:** add the `Lance` tag to the object, in Studio itself.
- **Your game's own moments:** `recorder:mark("opened the vault", player)`.
- **Shots with an exact point:** `recorder:shot(player, position)`.
- **Custom damage:** `recorder:setKiller(victim, killer)`. The `creator` tag, standard in Roblox swords, is already read.
- **Scores outside `leaderstats`:** `recorder:setStat(player, "Gold", 50)`.

## Tested on real games

Recorded in Studio, with one player driven by a script or the keyboard, on official Roblox templates and on a place built to cause trouble:

| Game | Checked |
| --- | --- |
| Laser Tag | 6 kills in the replay, 6 on the game's scoreboard |
| FPS System | 12 deaths at the same instants the game logged; across two recordings, the killer was found in 25 of 26; targets revive |
| Racing | Car with suspension and 4 wheels, 637 meshes, 2.5 million terrain cells |
| Platformer | 13 coins in the replay, 13 in the game; 3 moving platforms found automatically |
| Stress test place | Doors, a wall that explodes into 80 bricks, a full map swap, a cannon, zombies and a boss |

It has not been tested with two or more real players at the same time yet.

## How it works

```mermaid
flowchart LR
  A[Game server<br>Luau] -- "5 s chunks, gzip" --> B[API<br>Vercel Functions]
  B --> C[(Supabase<br>Postgres)]
  C --> B
  B -- "full replay" --> D[Site<br>Three.js]
```

| Folder | Contents |
| --- | --- |
| `roblox/` | Luau recorder and a test place (Rojo) |
| `shared/` | Replay format, encoding and reading |
| `server/`, `api/` | Recording and reading API |
| `src/` | Viewer |
| `scripts/` | Simulators for the example matches |

## Decisions

**Quantize before computing the delta.** Each position becomes an integer in tenths of a stud, and only then is the difference from the previous frame stored. The error stays at 0.05 stud at most and never builds up. The football example (two and a half minutes, 10 players and the ball, 10 frames per second) takes about 180 KB as JSON and under 40 KB gzipped.

**Understand the game through what it already has.** The viewer knows nothing about genres. It derives the scoreboard from `leaderstats` and decides what counts as a moment by frequency: something that goes up to 6 times per minute per player is news, anything above that is routine.

**Infer shots without touching the game.** The recorder does not listen to the game's RemoteEvents, because that could steal events from it. It only notes when ammo goes down. The replay reader then links each shot to whoever lost health right after, in the direction the shooter was facing.

**Tell scenery, objects and effects apart by behavior.** Still parts are watched in rotation. One that moves becomes an object, along with the neighbors that made exactly the same movement: that way a car is a car, not 60 parts. One that vanishes within half a second was just an effect.

**Measure each mesh once.** Reading a mesh's vertices depends on permissions many games do not have. So the recorder casts rays at an isolated copy and stores top and base in a grid. In the racing game, 118 shapes take 57 KB and serve 532 parts.

**Poll instead of listening.** Teams and scores are read twice a second. This works even when the game creates `leaderstats` late or changes a value a hundred times per second.

**Frame the action, not the map.** Many games have huge scenery around them. The camera adjusts to the area where the players were, discarding 1% of extreme positions.

**Independent chunks.** Each 5-second chunk starts with absolute positions. If one is lost, the replay gets a 5-second gap instead of breaking from there on. The primary key `(match_id, seq)` makes resending safe.

**Time comes from the clock, not from counting frames.** If the game server stutters, frames go missing, but whatever comes next still lands at the right instant.

**The scene is computed from the instant.** Positions, trails, shots and falls depend only on the current time, so playing, rewinding or jumping always gives the same picture.

**A tested contract between two languages.** The `luau-contract` test runs the game's encoder with Lune and compares its output with the TypeScript version.

**Names stay in the game.** The replay is public, so the recorder sends "Player 1", "Player 2" and never the UserId. Showing names is optional (`showNames`).

## Record your own game

1. Create a Supabase project and apply `supabase/migrations`.
2. Deploy this repository to Vercel with the variables from `.env.example`.
3. In the Creator Hub, create the secret `LANCE_KEY` with the same value as `INGEST_KEY`, and enable HTTP requests.
4. Copy `roblox/src/ReplayRecorder` to `ServerScriptService` and, in a server Script:

```lua
local HttpService = game:GetService("HttpService")
local ReplayRecorder = require(game.ServerScriptService.ReplayRecorder)

local recorder = ReplayRecorder.new({
	url = "https://your-project.vercel.app",
	key = HttpService:GetSecret("LANCE_KEY"),
})
recorder:start()
-- end of the match
recorder:stop()
```

The replay link shows up in the server console. In games with rounds, create one recorder per round, after the map has loaded.

To test in Studio against the local site, run `npm run dev`, build the test place with `rojo build roblox/default.project.json -o test.rbxl`, open it and press Play: it is the court from the football example, playable.

### Cost on the game server

Measured in Studio with one player, per recorded frame (there are 10 per second):

| Game | Average | Worst frame |
| --- | --- | --- |
| FPS System | 0.06 ms | 0.3 ms |
| Platformer | 0.4 ms | 1.1 ms |
| Stress test place | 0.6 ms | 2.0 ms |
| Racing | 0.8 ms | 8.6 ms |

Sending each 5-second chunk takes 0.4 to 1.9 ms on average. Reading the terrain and measuring the meshes are spread over several frames at the start.

## Current limits

- Up to 1 hour per match, the 3000 largest parts of the map and 250 moving objects at the same time (plus 50 tagged ones).
- Meshes and unions lose detail, textures and their interior. When the game has no permission to use a mesh, it shows up as a box.
- If ammo only exists on the client, each click counts as one shot, even for automatic weapons.
- The killer is inferred, so it may be missing or wrong when two shooters hit the same target together. `setKiller` solves that.
- Terrain is seen from above: caves do not show.
- The replay is read all at once, and Vercel limits the response size. Long matches with many players will need to be read in parts.

## Next steps

- Heatmap of where players go and die
- Suspicious movement alerts

## Tests

```sh
npm test
```

The contract test needs [Rokit](https://github.com/rojo-rbx/rokit) (`rokit install`).

## License

MIT
