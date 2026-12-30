# Recorded games

Each `*.bin.gz` is a whole game played by bots on this server: joining, the countdown, the round, the results and 20 ticks
of the lobby after them. `recorded.test.ts` plays the same messages into it again and compares everything that comes out.
So they prove two things: that a game follows from its seed and its messages alone, and that a change to the server has
not changed the rules without anybody noticing. They do not prove that the rules are right; the other tests do that.

A deliberate change to the rules or to the wire makes these games differ. Then record new ones, in `server/`:

    node test/record.ts

It tries seeds until each game has what the table says, and prints the numbers that go into `recorded.test.ts`.

These were recorded when the chase became a charge with a rest after it, and a grab became a struggle (protocol version 3).
Those before them came from an earlier implementation of the server that is no longer kept, and proved that this one
played by the same rules.

| File | Seed | What happens |
|---|---|---|
| `solo-escaped` | 1 | One player throws two breakers and gets out. |
| `solo-caught` | 40 | One player, with lost and doubled inputs, reconnects and old views, is grabbed three times, tears loose twice and is caught. |
| `solo-out-of-time` | 1 | The same from tick 14000 of the round, whose time is up at 14400. |
| `four-lights-fail` | 148 | Four players from tick 7000 of the round; the lights fail at 7200. Three struggles are won; some get out and some do not. |
| `late-and-dropped` | 3 | Two players, and a third who joins 300 ticks into the round. One goes on struggling over a new connection; another loses theirs while held, is caught for it and comes back. |

## Layout

Little-endian. First the world's seed and its start on the clock (both u64), then records, each a type byte and:

| Type | Record | Fields |
|---|---|---|
| 1 | `on_open` | conn u32 |
| 2 | `on_close` | conn u32 |
| 3 | `on_message` | conn u32, clock u64, length u16, payload |
| 4 | `step` | |
| 5 | sent by the call before | conn u32, close code u16 (0 for none), length u16, message |
| 6 | state after a `step` | players u8, for each the f32 bits of x, z and stamina; entity u8 (0 or 1), then the f32 bits of x and z, yaw u16, rng u64 |
| 7 | `Round.phase_ticks` set by hand | ticks u32 |
