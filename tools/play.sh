#!/bin/sh
# Builds the client and runs the game: one server for the page and the WebSocket.
#
#   tools/play.sh [--port N] [--lan] [--tunnel --yes-public]
#
# --port N   port on 127.0.0.1 (default MALL_PORT, else 8787)
# --lan      also listen on every network interface, on port N + 1, for other devices: Vite's preview server
#            gives them the built page and passes their WebSocket on. Anyone on those networks can join.
# --tunnel   also start a Cloudflare quick tunnel and print its public https URL. Not recommended yet: see
#            the warning below, which it takes --yes-public to get past.
#
# run.sh runs the server, restarts it after a crash and logs. Ctrl-C stops everything started here.
# A port that is in use is left alone: the script says so and stops.
set -u

repo="$(cd "$(dirname "$0")/.." && pwd)"

usage() {
    echo "usage: tools/play.sh [--port N] [--lan] [--tunnel --yes-public]" >&2
    exit 2
}

port="${MALL_PORT:-8787}"
lan=
tunnel=
yes=
while [ $# -gt 0 ]; do
    case "$1" in
        --port) [ $# -ge 2 ] || usage; port="$2"; shift ;;
        --port=*) port="${1#--port=}" ;;
        --lan) lan=1 ;;
        --tunnel) tunnel=1 ;;
        --yes-public) yes=1 ;;
        *) usage ;;
    esac
    shift
done
case "$port" in
    '' | *[!0-9]* | ??????*) usage ;;
esac
[ "$port" -ge 1 ] && [ "$port" -le 65535 ] || usage
url="http://127.0.0.1:$port/"
if [ -n "$lan" ]; then
    lan=$((port + 1))
    [ "$lan" -le 65535 ] || usage
fi

if [ -n "$tunnel" ]; then
    cat >&2 <<'WARNING'
play.sh: WARNING: --tunnel puts this game on the PUBLIC INTERNET, through a third party (Cloudflare).
  - Anyone who has or guesses the URL can open the page and join.
  - The server is not hardened for open hosting.
  - Game connections and page downloads share 64 slots: a few slow clients can keep every player out.
WARNING
    if [ -z "$yes" ]; then
        echo "play.sh: nothing was started. If that is what you want, say so: --tunnel --yes-public" >&2
        exit 2
    fi
fi

# Checked first, so that the URLs printed are never some other program's.
must_be_free() {
    curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$1/"
    if [ $? -ne 7 ]; then
        echo "play.sh: something is already listening on port $1; stop it or pass --port N" >&2
        exit 1
    fi
}
must_be_free "$port"
[ -z "$lan" ] || must_be_free "$lan"

[ -d "$repo/client/node_modules" ] || pnpm -C "$repo/client" install --frozen-lockfile || exit 1
pnpm -C "$repo/client" build || exit 1

server=
page=
cf=
cflog=
cleanup() {
    trap '' INT TERM HUP
    [ -n "$cf" ] && kill "$cf" 2>/dev/null && wait "$cf" 2>/dev/null
    [ -n "$page" ] && kill "$page" 2>/dev/null && wait "$page" 2>/dev/null
    [ -n "$server" ] && kill "$server" 2>/dev/null && wait "$server" 2>/dev/null
    [ -n "$cflog" ] && rm -f "$cflog"
}
trap 'cleanup; exit 0' INT TERM HUP

MALL_PORT="$port" MALL_ROOT="$repo/client/dist" "$repo/tools/run.sh" &
server=$!

# run.sh may have to install the server's packages first; wait until it answers, or give up when run.sh does.
until curl -s -o /dev/null --max-time 2 "$url"; do
    if ! kill -0 "$server" 2>/dev/null; then
        wait "$server"
        status=$?
        server=
        cleanup
        exit "$status"
    fi
    sleep 1
done

echo
echo "Play on this machine: $url"

if [ -n "$lan" ]; then
    # Vite itself and not pnpm around it, so that stopping it stops it. Whenever it ends by itself, this says so.
    (
        cd "$repo/client" || exit 1
        MALL_SERVER="ws://127.0.0.1:$port" node node_modules/vite/bin/vite.js preview --host 0.0.0.0 --port "$lan" --strictPort >/dev/null &
        vite=$!
        trap 'kill "$vite" 2>/dev/null; exit 0' TERM HUP
        wait "$vite"
        echo "play.sh: the page for other devices has STOPPED (status $?): the network addresses on port $lan no longer work. Start play.sh again to bring them back." >&2
        exit 1
    ) &
    page=$!
    until curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$lan/"; do
        if ! kill -0 "$page" 2>/dev/null; then
            page=
            cleanup
            exit 1
        fi
        sleep 1
    done
    echo
    echo "On port $lan it listens on EVERY network interface of this machine, VPNs included, not only Wi-Fi."
    echo "ANYONE on those networks can open these and join:"
    node -e '
        for (const { family, internal, address } of Object.values(require("node:os").networkInterfaces()).flat())
            if (family === "IPv4" && !internal) console.log(`  http://${address}:${process.argv[1]}/`)
    ' "$lan"
fi

if [ -n "$tunnel" ]; then
    echo
    if command -v cloudflared >/dev/null 2>&1; then
        cflog="$(mktemp "${TMPDIR:-/tmp}/mall-tunnel.XXXXXX")" || { cleanup; exit 1; }
        cloudflared tunnel --url "http://127.0.0.1:$port" >"$cflog" 2>&1 &
        cf=$!
        public=
        tries=0
        while [ -z "$public" ] && [ "$tries" -lt 30 ] && kill -0 "$cf" 2>/dev/null; do
            sleep 1
            tries=$((tries + 1))
            public="$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$cflog" | head -n 1)"
        done
        if [ -n "$public" ]; then
            echo "Public URL (anyone who has it can join): $public/"
        else
            echo "play.sh: cloudflared gave no URL; it said:" >&2
            tail -n 5 "$cflog" >&2
        fi
    else
        echo "No tunnel: cloudflared is not installed (brew install cloudflared). Continuing without it."
    fi
fi

wait "$server"
status=$?
server=
cleanup
exit "$status"
