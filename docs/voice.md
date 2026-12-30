# Voice

Players hear each other's voices by distance and direction. The sound goes straight from browser to browser (WebRTC);
the game server only passes on the short messages with which two browsers find each other.

## What you hear

| | |
|---|---|
| Up to 3 m | full level |
| 3 to 15 m | fading to nothing |
| Wall, or a shut shutter, between | dull |
| Left and right | as you face. In front and behind sound alike |
| You are in the round | the others in it; never those who are out |
| You are out (caught, escaped, watching) | those in the round from where you are watching, and everybody else who is out at full level |

It starts afresh in each lobby.

Voice is on unless you turn it off in the menu, which is remembered. As you come in the browser asks for the microphone.
Where it still has to ask, the first click brings up its question and leaves you the pointer; click once more to play. It keeps only that one click, answered or not.
If you refuse, or there is none, you hear the others and the sign at the bottom left says **Mic off**; to be asked again,
turn **Voice** off and on. **V**, or the microphone button on a phone, mutes you. So does leaving the page for another
tab. With voice off nobody is connected to you and you hear nobody.

## What to know before playing

- **The players' browsers learn each other's IP address**, which tells roughly where somebody is and who provides their
  internet. This happens as soon as two players with voice on are in the same game, microphone or not. Only a connection
  that goes through a TURN server from end to end avoids it, and the game does not force that. To avoid it, turn voice
  off before anybody else is there.
- **Fading is done on the listener's device.** Everybody's voice reaches everybody else's browser whole, so somebody with
  a modified client can hear all of it, at any distance, the dead included. Say nothing you would mind them hearing.
- The sound itself is encrypted between the browsers, by WebRTC. The game server never has it, and a TURN server cannot
  read it.
- Headphones are better than speakers: what comes out of a speaker may go back into the microphone.

## How it works

1. A client that joins says `hi` to everybody on the roster through the server
   ([Signal](../shared/protocol.md#signal)). Of two players the one with the lower id makes the offer.
2. Each fetches `GET /ice`: the STUN and TURN servers to use.
3. The browsers connect, at most six connections for four players. If one breaks, they first look for another way (an ICE
   restart) and then start over, after 12 s each time at first and 30 s later on.
4. Each voice goes through Web Audio: low-pass, level, left and right (`client/src/voice/speaker.ts`), by the rules in
   `client/src/voice/mix.ts`.

A `StereoPannerNode` does left and right. It is the plainest node that does, works in Safari from 14.1, and does not
depend on the `AudioListener`, which browsers differ in; the price is that front and back sound alike.

## TURN servers

By itself the server names public STUN servers, which are free and enough when at least one of the two networks is
obliging. Between two strict ones, such as mobile data and an office, the browsers need a TURN server to pass the sound
on. If two players see each other but one pair never hears each other, this is why.

The variables below are described in [deploy.md](deploy.md#settings). Set them, restart the server, and check that
`curl https://<address>/ice` lists `turn:` addresses. A wrong or missing setting
never stops the game: the log has a line that begins `mall-server: warning: MALL_`, and voice goes on without that server. If
Cloudflare refuses, the log says `no TURN credentials from Cloudflare: status …` and voice goes on with what else there is.

### Cloudflare

The logins are made anew by the server, last 6 hours and are shared by those who join within 10 minutes.
([Their documentation](https://developers.cloudflare.com/realtime/turn/generate-credentials/))

1. In the [Cloudflare dashboard](https://dash.cloudflare.com/) go to **Realtime → TURN Server** and create a TURN key.
2. Copy the key's id and its API token at once: the token is shown only this time.
3. Set `MALL_CF_TURN_KEY_ID` to the id and `MALL_CF_TURN_API_TOKEN` to the token.

### Metered

The login stays the same until you delete it.
([Their documentation](https://www.metered.ca/docs/turn-server-service/creating-turn-credentials/); the names of the
buttons differ from page to page there.)

1. Make an account on [metered.ca](https://www.metered.ca/), open **TURN Server** in the dashboard and click **Add
   Credential**.
2. Click **Show ICE Servers Array** (or **Instructions**) beside the credential. Every entry has the same `username` and
   `credential`.
3. Set `MALL_TURN_USERNAME` and `MALL_TURN_CREDENTIAL` to those, and `MALL_TURN_URLS` to all the `turn:` and `turns:`
   addresses, separated by commas:

       MALL_TURN_URLS=turn:standard.relay.metered.ca:80,turn:standard.relay.metered.ca:80?transport=tcp,turn:standard.relay.metered.ca:443,turns:standard.relay.metered.ca:443?transport=tcp

   Take the addresses from your own dashboard; these are an example. The `stun:` address in the list is not needed, and is
   ignored if it is there, as are quotes round the values.

Any other provider that gives a fixed login works the same way.

## When it does not work

| | |
|---|---|
| **Mic off**, and the menu says it needs a secure connection | the address must begin with `https://`, or be `http://127.0.0.1` or `http://localhost` |
| **Mic off**, and the menu says blocked | allow the microphone for the page in the browser's site settings, then turn **Voice** off and on |
| Nobody hears you | is it muted (**V**)? The sign at the bottom left lights up while it hears you |
| You hear nobody | are they within 15 m, and in the round if you are? Is **Voice volume** up, and the game not muted (**M**)? Is their voice on? |
| Two players never hear each other, others do | no TURN server; see above |
| Silence after a phone call or the lock screen | tap the screen once |

`window.__voice` in the browser's console tells more:

    JSON.stringify(__voice.peers, null, 1)

For each player: `state` (`connected` is good; `waiting` means that they have voice off or have not answered), `level`
and `peak`, the loudness of what arrives now and at most in the last 2 s; `heard` and `heardPeak`, the same after
distance; `metres`, `gain`, `pan` and `muffled`.

## Testing without a microphone

`?voice=tone` in the address sends a beep instead of the microphone: half a second on, half a second off, with a pitch
for each player. The browser asks for nothing. Voice has to be on, as always, and nothing else is different.
