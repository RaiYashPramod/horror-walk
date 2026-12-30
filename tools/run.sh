#!/usr/bin/env bash
# Keeps the server running: if it crashes (status 101, or a signal: 128 or more) it is started again
# after a second, and the status is noted in the log. Any other failure, such as a taken port, would only
# happen again, so this script then stops with the server's status. Stop it with Ctrl-C or by killing
# this script; the server goes with it.
#
# MALL_PORT, MALL_ROOT (default client/dist; a relative one is relative to server/) and MALL_STATS are passed on
# to the server, which listens on 127.0.0.1 only. What it prints on stderr, and each exit status, is shown and
# appended to the log: MALL_LOG, else server.log at the top of the repository.
set -u

repo="$(cd "$(dirname "$0")/.." && pwd)"
log="${MALL_LOG:-$repo/server.log}"

cd "$repo/server" || exit 1
[ -d node_modules ] || pnpm install --frozen-lockfile || exit 1
# PORT and HOST are for hosting. Left over from something else they would move the server to another
# port, or open it to the network.
server=(env -u PORT -u HOST node src/main.ts)

child=
stop() {
    if [ -n "$child" ]; then
        kill "$child" 2>/dev/null
        wait "$child" 2>/dev/null
    fi
    exit 0
}
trap stop INT TERM HUP

while true; do
    # In the background, so that a signal to this script is acted on at once.
    "${server[@]}" 2> >(tee -a "$log" >&2) &
    child=$!
    wait "$child"
    status=$?
    child=
    [ "$status" -eq 0 ] && break
    if [ "$status" -ne 101 ] && [ "$status" -lt 128 ]; then
        echo "$(date '+%F %T') mall-server could not run (status $status, reason above); not restarting" | tee -a "$log" >&2
        exit "$status"
    fi
    echo "$(date '+%F %T') mall-server exited with status $status, restarting in 1 s" | tee -a "$log" >&2
    sleep 1
done
