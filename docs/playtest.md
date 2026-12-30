# Playtest guide — the maze

The question to answer: **is it frightening, and do you want one more round?**

**Before anyone plays, warn them: lights flicker hard, up to every 50 ms near the ghost, there is a loud jump
scare with blood when it catches you, and nothing announces it.** Anyone with photosensitive epilepsy, or who is
bothered by strobing, should sit this out. **Reduce intensity**, on the first screen and in the menu, makes the
catch softer, keeps blood off the screen and the walls, and has the lamps dim and swell slowly instead of flickering. The catch
still comes without notice.

## The game

- One to four players start in a small locked room in the middle of a maze. Go to a shutter and press **E**. Five
  seconds later the shutters open.
- **The exit has no power.** Find the breakers — grey boxes with a lever, on the walls of rooms — and **hold E**
  at each for two seconds. There are three, or two if you play alone. The marks beside the clock count them.
- Throwing a breaker lights its room for the rest of the round, and makes a bang that the ghost hears from 30 m, or from 15 m if there
  is a wall between.
- After the last one the exit opens; everybody hears it. The exit is far from the start, on the outer wall, under a
  sign: **EXIT / निकास**. Walk through it.
- **The ghost** sees you further off with your torch on, and hears you run. Walk, crouch and put the torch out to
  be missed. Hanging plastic strips and cloths are cover: crouch *inside* them to be hidden.
- **When it sees you it charges** for four seconds, a little faster than you can run. Then it is out of breath and slow for five:
  you hear it wheeze. Round a corner and out of its sight, it loses you after two seconds and searches where it saw you last.
- **The noise meter**, above the bar at the bottom, shows from how many metres you are heard: 0 standing still, 2
  crouched, 6 walking, 14 running, 30 throwing a breaker; half of that through walls. Boxed in, it is far enough to wake
  the ghost. It never says whether the ghost did hear you.
- **If it takes hold of you, hammer the space bar, or tap fast**: 16 times in four seconds the first time, 26 the second. The
  two marks beside the bar are the times you can still break free this round. Then it stands stunned for four seconds.
  The third time, or if you are too slow, you are caught.
- If it catches you, you are out, and watch the others until the round ends.
- A round lasts 8 minutes. The lights begin to fail after 4 and again after 6, and each time the ghost gets its breath back sooner.
- Score: 100 for everybody who gets out, and one for each second that was left when the last of them did.
- Then comes a new lobby in a different maze. It is larger the more of you there are.

## Controls

| | Desktop | Phone (landscape) |
|---|---|---|
| Look | mouse (click first) | drag on the right |
| Move | W A S D | stick under the left thumb |
| Run (loud, and it tires you) | Shift | push the stick all the way and hold it there |
| Crouch, to hide in hanging cover | C or Ctrl (Ctrl+W closes the tab) | crouch button (on/off) |
| Raise the shutter in the lobby | E | hand button, shown when it is in reach |
| Throw a breaker | hold E | hold the hand button |
| Break free when held | hammer Space | tap anywhere, fast |
| Torch | F | torch button |
| Large map | hold Tab | tap the small map; the cross closes it |
| Menu: sound, look speed, quality, reduce intensity, voice, leave | Esc | pause button beside the map |
| Watch another player once out | Q / E | tap the left or right third |
| Mute the microphone | V | microphone button |
| Mute the game | M | — |

**The menu does not pause the game.** The ghost goes on.

The map shows only what you or a teammate have seen: you are the arrow, teammates are dots, breakers are squares
(filled once thrown), and the exit appears when somebody has seen it. The small map turns with you; the large one
stands still. The ghost is never on it. The bar at the bottom is your breath: when it is red you cannot run until
some of it is back.

## Hosting a session

The game runs on one machine, which must stay awake.

### On this machine

One browser tab for each player:

    tools/play.sh                 # then open http://127.0.0.1:8787/

A tab that is out of sight stands still in the game, so put the tabs in windows side by side.

### On the same Wi-Fi

    tools/play.sh --lan

It prints addresses such as `http://192.168.1.20:8788/` for the other phones and computers on your network. **Anyone on
it can open them and join**, and the game then listens on every network this Mac is on, a VPN too, not only the Wi-Fi. macOS may ask whether `node` may accept incoming connections: allow it.

That address is plain HTTP, and browsers keep a few things for secure pages (HTTPS): phones cannot use the
**microphone** there, so whoever plays that way hears the others but cannot speak; for voice both ways the game has to be hosted over HTTPS. For the same reason the
screen of somebody who only watches may go to sleep, and phones get the WebGL2 picture.

To play with people on other networks, put the game online: [deploy.md](deploy.md).

### Which graphics a device gets

| Device | Quality |
|---|---|
| Phone or tablet | low, until one has been measured on mid |
| Desktop without WebGPU | mid |
| Desktop with WebGPU | high from 10 cores up, else mid |

Choose another in the menu; it applies the next time the page is loaded. `?tier=low`, `mid` or `high` in the address
does the same for one visit.

## What is not in yet

- **Being downed and revived.** Caught is out, for the rest of the round.
- **Power-ups.** Nothing can be picked up, thrown or used, on the ghost or on friends.
- **Voice chat.** The Microphone row in the menu is switched off. Use a call.
- **Landmark rooms.** Rooms are mostly empty and look alike; the shops, signboards and furniture that will tell them
  apart are still to come. Until then the map is how to say where you are.

## What to look and listen for

Play with headphones and the sound on. Afterwards, ask each player:

- Did you know what to do without being told? When did you understand the breakers? How did you find the exit?
- Was it frightening? At which moment, and what did it?
- When you were caught: did you flinch, or laugh? Did it feel fair? Could you tell that it was coming?
- When it charged, did you know what to do? Did you hear it run out of breath? Did you get away more often than not?
- Did you break free? Was hammering a scare, or a chore? Did your hand hurt?
- Did the noise meter change how you moved?
- Did you get lost? In a good way? Did you use the map, and the large one?
- Did hiding, crouching and turning off the torch seem to do anything? Did anybody hide in the hanging cover?
- Did a round end too soon, or drag?
- Did you split up or stay together? Did anybody get bored after being caught?
- Was the frame rate smooth? On which device and quality? Did the phone get hot?
- Do footsteps and the ghost sound on the correct side? Can you judge how far?
- Is it too dark to play? Is anything too loud or too quiet?
- Did you want another round?

## Known limits

- 4 players at most; a fifth is told the lobby is full, and is let in when there is room. Whoever joins during a round
  is in it, at the start, unless somebody has got out already: then they watch until the next. The maze and the number of
  breakers stay as they were. Whoever was caught stays caught, also if they reload the page or open
  the link in another tab. Clearing the browser's storage, a private window or another browser do get them a new life.
- All sound is synthesised, and nobody has yet judged it by ear.
- iPhone Safari is best-effort; Android Chrome is the phone target. **No real phone has played yet.**
- The server sends no compression or caching headers, so every load downloads everything again.

## "Done means"

State on 2026-12-30. NOT YET means not observed, whatever the code is meant to do.

| Criterion | State | How, or what is missing |
|---|---|---|
| A stranger joins by link and knows what to do without being told | **NOT YET** | Nobody new has played. |
| Ten rounds, ten different mazes, each solvable, the exit minutes away | **PARTLY** | Ten in a row were all different, with every breaker and the exit reachable. How long people take is not known: a script that knows the way is out in under a minute. |
| The catch makes a first-time player flinch, and never skips, stalls or plays twice | **PARTLY** | It played once, for 2.5 s, every time it was timed in a tab in view. Nobody has been frightened by it yet. |
| A downed player was revived; a prank got someone caught | **NOT YET** | Neither is built. |
| The mini-map never shows the ghost or an unexplored corridor | **VERIFIED** | By tests; none was seen in the rounds played. |
| Bad network, cheat script, phone path | **PARTLY** | `tools/cheat.mjs` passes every check. No real phone, and no second machine, has played. |

## The end-to-end run behind this

Chrome tabs against a real server on one Mac, their keys and mouse driven by a script that knew the whole maze:
Chrome gives automated tabs no pointer lock, so **real mouse look was not tried**. Two tabs played lobby, countdown,
breakers, exit, one out and one caught, results, and the next maze, three times over; one tab and three bots played
mazes of 13 blocks. No errors in the consoles.
