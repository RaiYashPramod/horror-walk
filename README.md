# Horror Walk

A first-person co-op horror game for one to four players, in the browser. You are locked in the back corridors of an
abandoned Indian mall, in a maze that is generated anew for every round. The exit has no power. Find the breakers, throw
them, and get out before the lights fail, while a Brahmarakshas hunts you by sight and sound.

It runs on desktop and phone browsers, with nothing to install for the players.

> **Content warning:** horror, a loud jump scare, blood and flashing lights. Do not play if you are sensitive to
> strobing. The **Reduce intensity** switch, on the first screen and in the menu, softens the scare, takes the blood off
> the screen and the walls, and calms the lamps.

## Screenshots

| | |
|---|---|
| ![A tiled corridor by torchlight with a teammate ahead](docs/images/corridor.png) | ![A breaker box in the torch beam, with a ring that fills while E is held](docs/images/breaker.png) |
| A round begins: a teammate ahead, the clock, and the mini-map | Holding a breaker for two seconds; the ghost hears it |
| ![The large map over a corridor beside the exit](docs/images/map.png) | ![A lit sign, EXIT in English and Hindi, above double doors](docs/images/exit.png) |
| The map shows only what your team has seen, never the ghost | The way out: **EXIT / निकास** |
| ![A gaunt face with glowing eyes and long teeth](docs/images/catch.png) | ![The game on a small screen with touch buttons](docs/images/phone.png) |
| Caught | A phone-sized screen, with touch controls |
| ![A dark screen that says Click to enter, with the Reduce intensity switch](docs/images/enter.png) | |
| Back in the game after a reload | |

## Play it locally

You need [Node.js](https://nodejs.org) 22.22.2 or later, [pnpm](https://pnpm.io), and a Unix shell.

    pnpm -C client install
    pnpm -C server install
    tools/play.sh

Then open <http://127.0.0.1:8787/>, in a second window too for a second player. Ctrl-C stops it.

    tools/play.sh --port 9000     # another port
    tools/play.sh --lan           # also for other devices on your network, on the port after that one

With `--lan`, anyone on any network this machine is on can join.

## How to play

1. Press **E** at a shutter of the locked room. Five seconds later the shutters open.
2. Find the breakers, grey boxes with a lever, and hold **E** at each. There are three, or two if you play alone.
3. After the last one the exit opens, far away on the outer wall. Walk through it within eight minutes.
4. Your torch and your running give you away. Walk, crouch, put the torch out, and hide inside hanging strips and cloths.
   The meter above the bar at the bottom shows from how far you are heard; boxed in, it is loud enough to wake the ghost.
5. When it sees you it charges, a little faster than you can run, but only for four seconds. Then it is out of breath: that is when
   to get out of its sight.
6. If it takes hold of you, hammer the space bar, or tap fast, to break free. That works twice a round, and the second time
   takes more. The third time you are caught.

| | Desktop | Phone (landscape) |
|---|---|---|
| Look | mouse | drag on the right |
| Move | W A S D | stick under the left thumb |
| Run | Shift | push the stick all the way |
| Crouch | C or Ctrl | crouch button |
| Shutter, breaker | E (hold for a breaker) | hand button |
| Break free | hammer Space | tap anywhere, fast |
| Torch | F | torch button |
| Large map | hold Tab | tap the small map |
| Menu | Esc | pause button |
| Watch another player once caught | Q / E | tap the left or right third |
| Mute the microphone | V | microphone button |
| Mute the game | M | |

### Voice

You hear the others by voice, louder the nearer they are and dull through walls; past 15 m not at all. Whoever is caught
hears everybody, but only others who are out hear them. The browser asks for the microphone as you come in. Say no and
you still hear the others. Voice can be turned off in the menu. On a phone it needs an `https://` address. The browsers
connect to each other directly, so **players can learn each other's IP address**: [docs/voice.md](docs/voice.md).

More in [docs/playtest.md](docs/playtest.md).

## What is where

| | |
|---|---|
| `client/` | the browser game: TypeScript, Three.js, Vite |
| `server/` | the game server: Node.js and TypeScript with no build step; it decides everything that happens |
| `shared/` | the [wire protocol](shared/protocol.md), sample mazes and test vectors that both sides are tested against |
| `tools/` | scripts to run the game, bots, checks, and the Blender scripts that make the models |
| `docs/` | [playtest guide](docs/playtest.md), [deployment](docs/deploy.md), [voice](docs/voice.md) |

To work on the client, run `tools/run.sh` (the server) and `pnpm -C client dev` side by side.

## Tests

    pnpm -C server test && pnpm -C server typecheck
    pnpm -C client test && pnpm -C client typecheck

Against a running server that nobody is playing on:

    node tools/smoke.mjs          # joining, moving, signalling, being turned away
    node tools/cheat.mjs          # a client that cheats gets nowhere
    node tools/bot.mjs 3          # three bots to play with
    node tools/chase-stats.mjs    # no server: how chases go, over 300 simulated rounds

They use port 8787, or `MALL_PORT`.

## Deploy

One Docker container, ready for Railway or Fly.io: [docs/deploy.md](docs/deploy.md).

## Status

A playable prototype.

- One lobby of up to four players per server, kept in memory. Whoever comes while a round is on is in it at once, unless
  somebody is out already or they have been caught in it. A private window or another browser gets round the latter. No accounts, no private rooms.
- **Not hardened for open public hosting.** The ghost's position is sent to every client, so a modified client can see
  it. Share the address with people you know.
- No reviving or power-ups yet.
- iPhone Safari is best-effort, and it has not been played on a real phone yet.
