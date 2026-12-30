# Recorded games

Each `*.bin.gz` is a whole game played by bots on the original server, an earlier implementation that is not in this
repository: joining, the countdown, the round, the results and 20 ticks of the lobby after them. `recorded.test.ts` plays
the same messages into this server and compares everything that comes out, so they prove that the rules have not changed.

The program that recorded them was part of the original server and is not kept. A deliberate change to the rules makes these
games differ; then record new ones in the layout below, or delete them.

| File | Recorded as | What happens |
|---|---|---|
| `solo-escaped` | `steady-1-18` | One player throws two breakers and gets out. |
| `solo-caught` | `wild-1-9` | One player, with lost and doubled inputs, reconnects and old views, is caught. |
| `solo-out-of-time` | `late-1-3` | The same from tick 14000 of the round, whose time is up at 14400. |
| `four-lights-fail` | `late-4-22` | Four players from tick 7000 of the round; the lights fail at 7200. |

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
