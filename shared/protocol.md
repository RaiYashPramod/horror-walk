# Wire protocol (version 3)

The contract between the server and the browser client. The server codec is
`server/src/codec.ts`; its tests assert the hex examples below.

Version 3 differs from version 2 in the Snapshot: each Player is 14 bytes instead of 11 (`grabs`, `struggle` and
`struggle_left` at its end) and has flag bit7, and Entity `state` has 6, 7 and 8. The Hello has `browser` after `token`. In the Input, `buttons` bit4 has a
meaning. Event has a new kind, 7 Joined. No other message changed, but a Hello during a round now makes a living player
(see Coming in late).

## Framing and encoding

- One message per binary WebSocket message. The first byte is the type; the rest is the body.
- All multi-byte integers are little-endian. `u8`/`u16`/`u32` are unsigned; `i8`/`i16` are two's
  complement. There is no padding and no alignment.
- `[u8;N]` is N raw bytes. Names are a `u8` byte length followed by that many bytes of UTF-8
  (the length counts bytes, not characters; no terminator).
- `n ×` means the preceding `n` records, back to back.
- The server strips control characters and bidirectional controls from names, makes each run of spaces
  one, and calls whoever has nothing left `Player-n`. A Roster carries the result; the lengths stay as above.
- A client message is at most 256 bytes, but for a Signal, which is at most 16 386. Server messages are not held to that; see MapData.
- The server rejects a client message with an unknown type, a short body, trailing bytes, a
  `name_len` above 16 or a name that is not UTF-8.

## Client → server

| Type | Name | Body |
|---|---|---|
| `0x01` | Hello | `ver u8 (=3)`, `token [u8;16]`, `browser [u8;16]`, `name_len u8 (0..16)`, `name utf8` |
| `0x02` | Input | `seq u32`, `view_tick u32`, `mx i8`, `mz i8`, `yaw u16`, `pitch i16`, `buttons u8` |
| `0x03` | Ping | `nonce u32`, `client_ms u32` |
| `0x04` | Start | — |
| `0x05` | Signal | `to u8`, `payload` (1..16384 bytes, to the end of the message) |

`buttons`: bit0 sprint, bit1 crouch, bit2 interact, bit3 flashlight, bit4 struggle. `mx`/`mz` in −127..127
(strafe right +, forward +). `pitch` in −16384..16384 (±90°). `view_tick` = the server tick the
client was rendering when it sampled this input. Interact has one use: throwing breakers (see
Playing a round). Struggle has one use as well: tearing loose while held (see Being held).

The server clamps rather than rejects an `mx`/`mz` of −128 (to −127) and a `pitch` outside
±16384. A Hello with another `ver` is read no further than that byte, whatever follows, so that the
server can answer Reject 2.

## Sessions and close codes

- The first message on a connection must be Hello. The `token` identifies the player: the client
  keeps it and sends it again to reconnect. A repeated Hello with the same token on a connection
  that is already in is ignored.
- `browser` is another 16 random bytes, the same for every tab of one browser. It only serves to tell whether somebody has
  had their life in a round (see Coming in late), and no other client is told it.
- **Greeting**: an accepted Hello is answered with Welcome, then Roster, then the MapData parts.
  A reconnect or takeover gets all three again.
- **Takeover**: a Hello with the token of a player who is attached to another connection moves the
  player to the new one. The old connection is closed with 4001.
- **Reconnect window**: a disconnected player is kept for 10 s; the same token within that time
  resumes them. After that their place is free. If they had escaped or been caught, their row in the
  Results and their part of the score stay, so while the round lasts a newcomer may have the same id:
  Results can then hold two rows with one id, of which at most one is Escaped or Caught (the player who
  left) and the other Spectating (the newcomer).
- **Sequence numbers**: the first Input `seq` on a connection must be at least 1, and each later one
  greater than the last. After a new Hello on a new connection (reconnect or takeover) `seq` may
  start again from 1.
- **Input rate**: send one Input per tick. The server applies at most one per tick on average (with
  a short allowance for catching up after a stall); anything faster is queued and then dropped.
- **Discarded inputs**: when more inputs arrive after a stall than the allowance covers, the server
  discards the oldest instead of letting them delay every later one. They do not move the player,
  but `ack_seq` passes them like any other, so a client drops every input up to `ack_seq` and
  replays the rest from the snapshot's position.
- **New maze**: when the map changes, the inputs still waiting for the old one are discarded in the
  same way and every player is put on a spawn. Sequence numbers do not start again: `seq` goes on
  from where it was, and so does `ack_seq`, which passes the discarded ones at once.
- **Rejected**: the server sends Reject, then closes with 1000.
- **Time limits**: a connection has 10 s to complete its WebSocket upgrade and 10 s more to send a
  valid Hello (else 1008). A client that sends no frame for 30 s is closed with 1001; a Ping every
  second prevents it.

| Close code | Meaning | Client should |
|---|---|---|
| 1000 | Normal: after Reject, or in answer to the client's close | follow the Reject reason |
| 1001 | No frame for 30 s | reconnect |
| 1002 | WebSocket framing violation | — |
| 1008 | Protocol violation: undecodable message, message before Hello, no Hello in time | — |
| 1009 | Message over 256 bytes (a Signal: over 16 386) | — |
| 4001 | Taken over by a newer connection with the same token | **not** reconnect |

## Server → client

| Type | Name | Body |
|---|---|---|
| `0x81` | Welcome | `ver u8 (=3)`, `player_id u8`, `tick u32`, `tick_hz u8 (=30)`, `snap_hz u8 (=15)`, `phase u8`, `seed_lo u32`, `flicker_seed u32` |
| `0x82` | Snapshot | `tick u32`, `phase u8`, `time_left_s u16`, `light_stage u8`, `breakers u8`, `needed u8`, `doors u8`, `hold u8`, `ack_seq u32`, `stamina u8`, `n u8`, then `n ×` Player, `ent_flags u8`, Entity if bit0 set |
| `0x83` | Event | `kind u8`, body by kind |
| `0x84` | Roster | `n u8`, `n × (id u8, name_len u8, name)` |
| `0x85` | Pong | `nonce u32`, `client_ms u32`, `server_ms u32`, `tick u32` |
| `0x86` | Results | `n u8`, `n × (id u8, outcome u8, seconds_left u16)`, `team_score u16` |
| `0x87` | Reject | `reason u8` (1 full, 2 version, 3 bad hello) |
| `0x89` | MapData | `part u8`, `parts u8`, then a piece of the map (below) |
| `0x8a` | Signal | `from u8`, `payload` (1..16384 bytes, to the end of the message) |

The server never sends `0x88` in version 3.

`seed_lo` is the low 32 bits of the map's `seed` (0 for a map made by hand). It is informational:
the map itself arrives in MapData, which always follows Welcome. It is the seed at the time of the
Welcome: later mazes have their own, in MapData.

### Unknown values

So that a value can be added without breaking older clients, a client that meets one it does not
know carries on:

| Unknown | The client |
|---|---|
| Server message type | ignores the message (each is a WebSocket message of its own, so nothing after it is affected) |
| Event `kind` | ignores the event |
| Cell `kind` | treats the cell as walkable floor, and may log a warning |
| Room `kind` | keeps the room, as a plain room |
| Entity `state` | presents it as Wander |
| Results `outcome` | treats it as Spectating |

### Snapshot

Player = `id u8`, `flags u8`, `floor u8`, `x i16`, `z i16`, `yaw u16`, `pitch i16`, `grabs u8`,
`struggle u8`, `struggle_left u8` (14 bytes).
Flags: bit0 alive-in-mall, 1 crouched, 2 sprinting, 3 flashlight, 4 escaped, 5 caught, 6 connected, 7 held.

Entity = `state u8`, `floor u8`, `x i16`, `z i16`, `yaw u16` (8 bytes). `ent_flags` bit1 = feeding.

| Part | Bytes |
|---|---|
| Header: the type byte through `n` | 19 |
| Each Player | 14 |
| `ent_flags` | 1 |
| Entity, only if bit0 of `ent_flags` | 8 |

A Snapshot is `19 + 14n + 1 + (8 if bit0 of ent_flags)` bytes: with 4 players, 84 with the entity
and 76 without.

- `breakers`: bit *i* set = a player has thrown breaker *i* (numbering under MapData).
- `needed`: how many breakers have to be thrown this round to open the exit: 3, or 2 when only one
  player was connected at the start. It is settled when the countdown starts and is 3 in the lobby before that. The exit is
  open once `breakers` has at least `needed` bits set. With `needed` 2 the maze still has three
  breakers; any two will do, and the third can be thrown as well.
- `doors`: bit0 = the gate (`G` cells) is open, bit1 = the exit (`E` cells) is open. The other bits
  are 0. A client that predicts movement must use these. The gate is open during the Round phase
  only; the exit stays open from ExitOpen until the next lobby.
- `hold`: how far **the recipient** has got with throwing a breaker, in ticks of the 60 it takes; 0
  when not holding. It may pause for up to 6 ticks when Inputs arrive late, and stays at its value
  meanwhile. The 60th tick throws it and puts `hold` back to 0, so 59 is the most that is seen: go by
  BreakerThrown for success.

- `grabs`: how many times the entity has had hold of that player this round, the present one included. Two can be
  escaped from; the third is the end.
- `struggle`: while flag bit7 is set, how far they have got with tearing loose, `255 × presses / needed` rounded down.
- `struggle_left`: while it is set, the ticks they still have, 120 at most. Without bit7 both are 0.

`ack_seq` is the newest Input applied or discarded. It stops advancing while the player is escaped, caught or
spectating, since their inputs are not applied; do not wait for it then. The next lobby passes all
of those at once.

`winded` (sprinting refused after stamina runs out, until it is back to 0.2) is not sent. A client
that predicts movement has to infer it: set when stamina reaches 0, cleared at 0.2.

`phase`: 0 Lobby, 1 Countdown, 2 Round, 3 Results. `light_stage`: 0, 1, 2.

### Events

| Kind | Name | Body |
|---|---|---|
| 1 | Caught | `player u8` |
| 2 | Escaped | `player u8`, `seconds_left u16` (whole seconds of the round left when they got out) |
| 3 | BreakerThrown | `id u8` (breaker), `player u8` (who threw it) |
| 4 | ExitOpen | — |
| 5 | LightsFail | `stage u8` |
| 6 | Countdown | `seconds u8` |
| 7 | Joined | `player u8` (who has come into the round that is on) |

Joined goes to everybody, the newcomer included, right after the newcomer's greeting. BreakerThrown comes before the ExitOpen it causes. ExitOpen is sent once a round at most.

### Playing a round

The server decides all of this; a client needs it to show the right thing.

- **Mazes**: there is always one. The server makes a new one each time a lobby opens after a round,
  and at Start if the present one is of the wrong size for the connected players in the lobby (9
  blocks for one, 11 for two or three, 13 for four). It then sends MapData to everyone, at Start
  before the first Countdown event, and puts every player on a spawn. A maze does not change between
  Start and the next lobby, and nor does `needed`: a player who joins or reconnects after Start plays
  on what was chosen.
- **Coming in late**: a Hello with a new token during the Round phase, if there is a place, puts a living player on a free
  spawn of the lobby room, with full stamina and no `grabs`. They get the same
  greeting as anybody, and Joined follows it. The maze and `needed` stay as they are.
  - Once anybody has escaped, and during the Results, a newcomer watches until the next lobby (Spectating), as does
    everybody who comes back under a token that has been in this round and lost its place: caught or not, one token has
    one life in a round. Within the reconnect window it resumes the player as they are, caught ones as caught.
  - The same goes for a new token whose `browser` is that of a player who has been caught in this round, who is
    disconnected in it, or who has lost their place in it. A browser whose players are all alive and connected may have
    another. Whoever clears the browser's storage, or takes another browser or a private window, is new to the server.
- **Arriving**: until an Input of theirs has a `mx` or `mz` other than 0 or a button down, for the first time since they
  joined, nothing grabs a player, for 600 ticks of the round at most. If they begin within that time, nothing grabs them for
  another 90. While somebody else is in sight the entity goes for those.
- **Lobby and Countdown**: the gate is shut, which keeps players in the lobby room. The countdown
  lasts 5 s (150 ticks); then the gate opens and the entity appears.
- **Throwing a breaker**: hold interact for 60 ticks, within 1.5 m of the centre of the breaker's `B`
  cell and with no wall in between. A tick counts, once, if at least one Input was applied in it and
  the newest of them has interact down, or if interact was first pressed in an Input discarded just
  before. Discarded Inputs add nothing else.
  - A tick in which no Input was applied, because they arrive late, pauses the count: it neither
    grows nor starts again. The 7th such tick in a row ends it. The ticks paused are still to be
    held, so a late connection takes a little longer and a silent one never throws.
  - The count starts again at once when an applied Input has interact up, when the player is no
    longer in reach of the breaker or no longer in the round, and when a player with a lower id is
    holding the same breaker, paused or not.

  It is loud: the entity hears it from 30 m, 15 m through walls.
- **Noise**: a player who moves in a tick is heard from 14 m sprinting, 6 m walking and 2 m crouched, and one who does
  not is not heard. Walls in between halve that. Any noise it hears draws the entity, unless it hunts or is on its way to
  a louder one. While it is Dormant only one that carries further than 6 m does, of what a player does: running and
  throwing a breaker.
- **The chase**: on seeing a player the entity charges (state Hunt) at 4.6 m/s for 120 ticks. Then it is out of breath
  (Winded), at 2 m/s for 150 ticks, or 120 in light stage 1 and 90 in stage 2, and still comes after them. With its
  breath back it charges again as soon as it sees them. If it has not seen them for 60 ticks, it searches around where it
  last did for 240. A charge that ends early, because the prey is lost or grabbed, leaves it as winded as a whole one:
  it gets its breath back whatever it does, and until then goes after whomever it sees at 2 m/s.
- **Hiding**: whoever crouches in a cover cell is not seen, unless the entity is within 1.5 m with no wall in between.
- **Being held**: when the entity has a player within reach for 9 ticks it takes hold of them. That does not catch them yet:
  - The player (flag bit7) and the entity (state Holding) stay where they are. Of the player's Inputs only `yaw`,
    `pitch`, the flashlight and the struggle button do anything.
  - A press is the struggle button going from up to down between one Input and the next, in the order of `seq`. Discarded
    Inputs count too. Kept down it is one press; presses while not held are none. At most 12 count in any 30 ticks, and
    the rest are dropped without notice.
  - The first grab of a round takes 16 presses and the second 26, within 120 ticks. From the third grab on there is no
    struggle: it is a catch.
  - Enough presses: the player is free, with a `stamina` of at least 0.5, not `winded`, and cannot be grabbed for 60
    ticks. The entity is Stunned where it stands for 120 ticks, and then searches around there.
  - Too few, or the player's connection is lost: Caught, as below. Whoever has no connection when they are grabbed is
    caught at once.
  - There is no Event for being taken hold of or for tearing loose: go by bit7 of `flags`.
- **Exit**: `E` cells are walls until the exit opens. A player who then steps into one has escaped.
- **Lights**: stage 1 after 4 minutes, stage 2 after 6. The entity gets its breath back sooner with each.
- **End**: the round lasts 8 minutes (14 400 ticks) at most and ends early when nobody is left in the
  maze. Whoever is still inside when time runs out is caught. Results are shown for 15 s (450
  ticks), then the next lobby opens.

### Signal

Players' browsers send voice straight to each other (WebRTC). To set that up they exchange short messages by way of
the server, which never sees any sound.

- A Signal from a player goes to player `to` and nobody else. `from` is filled in by the server.
- It is dropped without notice if `to` is the sender, or nobody who is connected.
- The payload is opaque to the server. Clients must treat it as coming from a stranger. What this client puts in it is
  in `client/src/voice/signal.ts`.
- **Rate**: 120 messages and 128 KiB at once, refilled by 15 messages and 15 KiB a second, for each player and apart
  from the input rate. A new connection does not refill it. What is over it is dropped without notice, so a client must
  try again by itself when nothing comes of a Signal.
- As with anything but Hello, a Signal before joining closes the connection with 1008.

The servers for `RTCPeerConnection` come over HTTP: `GET /ice` answers `{"iceServers":[…]}`, not to be cached.

Before joining, a page may ask `GET /status`, not to be cached either:
`{"phase":"lobby"|"countdown"|"round"|"results","players":n,"seats":4,"free":n,"joinable":bool}`. `players` are those
connected. `free` is lower than `seats` less `players` while a place is kept for somebody who lost their connection.
`joinable` is whether somebody new would play rather than watch. It names nobody.

### MapData

The map is one byte string, cut into `parts` messages (1..255). **Every** MapData message starts
with `0x89`, `part u8`, `parts u8`, also when there is only one (`part` 0, `parts` 1). `part` counts
from 0. The server sends the parts of a map one after another in that order.

After those three bytes, part 0 has the header and then the first runs; every later part has only
more runs.

| Field | Type | |
|---|---|---|
| `seed` | `u64` | What the maze was generated from; 0 for a map made by hand |
| `w` | `u16` | Width in cells |
| `h` | `u16` | Height in cells |
| `n_rooms` | `u8` | May be 0 |
| rooms | `n_rooms ×` Room | |
| runs | pairs | To the end of the message |

Room = `id u8`, `kind u8`, `c u16`, `r u16`, `w u8`, `h u8` (8 bytes). `kind`: 0 lobby, 1 breaker
room, 2 plain room. (`c`, `r`) is the first floor cell (smallest column and row) and `w` × `h` the
floor's size in cells, walls excluded.

**Runs** are `(count u8 (1..255), kind u8)` pairs: `count` cells of the same `kind`. Across all
parts, in order, they cover exactly `w × h` cells, row-major (cell (`c`, `r`) is number
`r × w + c`). A run may go on from one row into the next, and neighbouring runs may have the same
kind. A pair is never split between parts, so each message's runs are a whole number of pairs.

A client collects parts until it has all `parts` of them; a part 0 starts a new map and discards an
unfinished one. A map with a `count` of 0, half a pair, or a total other than `w × h` cells is
corrupt. A complete MapData replaces whatever map the client had, and one may arrive at any time
after Welcome.

**Cells** are 0.5 m square (not sent): cell (`c`, `r`) covers x from `c × 0.5` to `(c + 1) × 0.5`
and z from `r × 0.5` to `(r + 1) × 0.5`, and everything outside the grid is blocked. `kind` is the
ASCII code of the cell's map character:

| `kind` | Char | Cell | Walkable |
|---|---|---|---|
| `0x23` | `#` | Wall | no |
| `0x20` | space | Outside the building | no |
| `0x2E` | `.` | Floor | yes |
| `0x63` | `c` | Floor with cover | yes |
| `0x47` | `G` | Gate | while `doors` bit0 is set |
| `0x45` | `E` | Exit | while `doors` bit1 is set |
| `0x50` | `P` | Player spawn | yes |
| `0x4D` | `M` | Entity spawn | yes |
| `0x6C` | `l` | Floor under a light | yes |
| `0x42` | `B` | Where to stand to throw the breaker on the wall beside it | yes |
| `0x58` | `X` | Item spot | yes |
| `0x4C` | `L` | Item spot of a hand-made map | yes |

**Breakers** are the `B` cells, numbered from 0 in row-major order: that number is the `id` of
BreakerThrown and the bit in `breakers`.

**Size.** No message is longer than 16 384 bytes. A maze is `8 × blocks` cells a side. In the worst
case (every run one cell long) the runs take `2 × w × h` bytes:

| Maze | Cells | Worst-case runs | Worst-case parts |
|---|---|---|---|
| 9 blocks | 72 × 72 | 10 368 bytes | 1 |
| 11 blocks | 88 × 88 | 15 488 bytes | 1 |
| 13 blocks | 104 × 104 | 21 632 bytes | 2 |

Real mazes run long and are far smaller: under 4 KiB. The header of a maze adds 16 bytes and 8 per
room.

The server leaves out rooms after the 255th and reports a room side over 255 as 255; generated mazes
have at most 6 rooms of 12 × 12.

## Values

- **Positions** `x`, `z`: `i16` in units of 1/400 m (2.5 mm). The server sends
  `round(metres × 400)` (nearest), clamped to −32768..32767, which is −81.92 m to +81.9175 m; a
  NaN is sent as 0. The client recovers metres as `i16 / 400`. A rounded position can overlap a
  wall by up to 1.25 mm, and moves from there can be blocked: a client that predicts from it must
  first nudge it to the nearest legal point.
- **Yaw** (`u16`): radians = `yaw × 2π / 65536`. Yaw 0 faces +z and increasing yaw turns toward
  +x, so forward in (x, z) is `(sin a, cos a)`.
- **Pitch** (`i16`): signed, positive = looking up. `16384` = +90° (straight up), `−16384` = −90°;
  radians = `pitch × (π/2) / 16384`.
- **Stamina** (Snapshot `u8`): `round(stamina × 255)` with stamina clamped to 0..1 (0 = empty,
  255 = full). The client recovers it as `u8 / 255`.
- **Entity `state`**: 0 Dormant, 1 Wander, 2 Investigate, 3 Hunt, 4 Search, 5 Feeding, 6 Winded (hunting, but not
  charging), 7 Holding, 8 Stunned.
- **Results `outcome`**: 0 InLobby, 1 Inside, 2 Escaped, 3 Caught, 4 Spectating. 5 Downed is
  reserved, not sent yet.
- **`seconds_left`** (Results, Escaped): the round time left when that player escaped, in seconds
  rounded down; in Results, 0 if they did not. The snapshot's `time_left_s` rounds up, so it can say
  one more.
- **`team_score`**: 100 for each player who escaped plus the `seconds_left` of the last one who did;
  0 if nobody did. At most 65535.

## Examples

Hex bytes in wire order; spaces separate fields.

**Hello** — version 3, token `00..0f`, browser `f0..ff`, name `bob`:

    01 03 000102030405060708090a0b0c0d0e0f f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff 03 626f62

**Input** — seq 42, view_tick 16, mx 127, mz −127, yaw 16384, pitch −4096, sprint + interact:

    02 2a000000 10000000 7f 81 0040 00f0 05

**Ping** — nonce 7, client_ms 1000:

    03 07000000 e8030000

**Start**:

    04

**Signal** from a client, for player 2, payload `hi`:

    05 02 6869

**Signal** from the server, sent by player 0, payload `hi`:

    8a 00 6869

**Welcome** — ver 3, player 2, tick 300, 30 Hz, 15 Hz, Lobby, seed_lo 1, flicker seed
`0xdeadbeef`:

    81 03 02 2c010000 1e 0f 00 01000000 efbeadde

**MapData** — one part; seed `0x0123456789abcdef`, 4 × 3 cells with rows `####`, `#B.#`, `#E##`,
and one breaker room (id 0) with its floor at (1, 1), 2 × 1. The runs are 5 `#`, 1 `B`, 1 `.`,
2 `#`, 1 `E`, 2 `#`:

    89 00 01 efcdab8967452301 0400 0300 01
    00 01 0100 0100 02 01
    05 23 01 42 01 2e 02 23 01 45 02 23

**Snapshot** — tick 300, Round, 479 s left, light stage 0, breakers 0 and 2 thrown of 3 needed, gate open,
hold 30, ack 42, stamina 255, one player at (1.50 m, −2.50 m), held for the first time, half way loose and with 90 ticks
left, a feeding entity (`ent_flags` 3,
state 5) at (10 m, −10 m):

    82 2c010000 02 df01 00 05 03 01 1e 2a000000 ff 01
    00 c9 00 5802 18fc 0040 00f0 01 7f 5a
    03
    05 00 a00f 60f0 0080

**Snapshot** without players or entity (`ent_flags` 0, no Entity block), nothing thrown of 3 needed
or open:

    82 2c010000 02 df01 00 00 03 00 00 2a000000 ff 00 00

**Event** — one of each kind:

    83 01 02                 Caught: player 2
    83 02 01 4b00            Escaped: player 1, 75 seconds left
    83 03 02 00              BreakerThrown: breaker 2, by player 0
    83 04                    ExitOpen
    83 05 01                 LightsFail: stage 1
    83 06 05                 Countdown: 5 seconds
    83 07 03                 Joined: player 3

**Roster** — 0 `ana`, 1 `bo`:

    84 02 00 03 616e61 01 02 626f

**Pong** — nonce 7, client_ms 1000, server_ms 5000, tick 300:

    85 07000000 e8030000 88130000 2c010000

**Results** — player 0 escaped with 75 seconds left, player 1 caught, team score 175:

    86 02 00 02 4b00 01 03 0000 af00

**Reject** — another protocol version:

    87 02
