# Putting the game online

One container serves the page and runs the game. **Run exactly one, in one region:** the game is in its memory, so a
second copy would be a second, separate game, and a restart or a new deploy ends the round that is being played.
There is one lobby of four players per server. Whoever has the address can join; read the status section of the
[README](../README.md) first.

## Railway, through the website

`railway.json` tells Railway to build the `Dockerfile` and to check `/`.

1. On [railway.com](https://railway.com): **New Project**, choose the GitHub repo option, link your GitHub account if
   asked, and pick this repository.
2. Choose **Add variables**, add `MALL_TRUST_PROXY` = `1`, then **Deploy**. Do not set `PORT`; Railway does.
3. When it is deployed, open the service's **Settings → Networking → Public Networking** and click **Generate
   Domain**.
4. The game is at `https://<generated-name>.up.railway.app`.

Leave replicas at 1 and serverless (app sleeping) off. Every push to the branch deploys again.

## Fly.io

With [`flyctl`](https://docs.fly.io/flyctl/) installed, from the top of the repository:

    fly auth login
    fly launch --copy-config --ha=false --name horror-walk      # choose another name if it is taken

Later versions:

    fly deploy --ha=false

`--ha=false` matters: otherwise Fly.io makes a spare machine, and players would be split between two games.
`fly scale count 1` puts that right. The game is at `https://<name>.fly.dev`. `fly.toml` sets the region to `bom`
(Mumbai); choose one near the players with `--region`.

## Any machine with Docker

    docker build -t horror-walk .
    docker run --rm -p 8787:8787 horror-walk

## Is it alive?

    curl -i https://<address>/

must answer `200` with the page (use GET; `HEAD`, as `curl -I` sends, gets 400). Then open it in two tabs: each should
see the other in the lobby. The server's log starts with `listening on http://0.0.0.0:…`.

If the page loads but the game does not connect, the server may be refusing the page's address. Set `MALL_ORIGINS` to
exactly what is in the address bar, such as `https://horror-walk.up.railway.app`.

## Settings

| Variable | Default | |
|---|---|---|
| `PORT` | `8787` | port to listen on; goes before `MALL_PORT` |
| `HOST` | `127.0.0.1`, in the image `0.0.0.0` | address to listen on |
| `MALL_ROOT` | `client/dist` | the built client |
| `MALL_ORIGINS` | the page's own host | origins whose pages may connect, separated by commas. Programs that send no `Origin` are always let in |
| `MALL_MAX_PER_ADDR` | `8` | game connections that one address may have at a time |
| `MALL_TRUST_PROXY` | off | `1`: take the client's address from `Fly-Client-IP`, else from the first entry of `X-Forwarded-For` |
| `MALL_TURN_URLS`, `MALL_TURN_USERNAME`, `MALL_TURN_CREDENTIAL` | none | TURN servers for voice, separated by commas, and the login for them: all three or none. What is wrong is left out, with a warning in the log |
| `MALL_CF_TURN_KEY_ID`, `MALL_CF_TURN_API_TOKEN` | none | a Cloudflare TURN key: the server fetches short-lived logins with it. Both or neither, likewise |
| `MALL_STATS` | off | `1`: the cost of a tick, once a minute, in the log |

### Voice

Voice works without any of these for players whose networks let them reach each other. Others, often those on mobile data,
need a TURN server: [voice.md](voice.md#turn-servers) has the steps. Set the variables where the platform keeps secrets,
never in a file in the repository. To check: `curl https://<address>/ice` must list a `turn:` address. Whoever can open
that address can use the TURN server for as long as the login lasts, so set a spending limit with the provider if it has
one.

### `MALL_TRUST_PROXY`

On Railway and Fly.io every connection comes from their proxy, so without this all players share one limit of 8. It is
on in `fly.toml`, and has to be set by hand on Railway. It is off in the image, because on a machine that is reached
directly anybody could make up these headers.

It keeps out accidents, not attackers. On Fly.io the proxy sets `Fly-Client-IP`. Railway documents only `X-Real-IP`, not
what it does with a `Fly-Client-IP` or `X-Forwarded-For` that the client made up, so assume the limit can be got round
there. The limit of 64 connections in all holds everywhere.
