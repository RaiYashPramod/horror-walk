// Reads the environment, starts the server, and ends it when told to.
//
//   PORT, else MALL_PORT   port (8787)
//   HOST                   address to listen on (127.0.0.1)
//   MALL_ROOT              directory served over HTTP (the client's build, client/dist)
//   MALL_ORIGINS           pages that may connect, such as https://a.com,https://b.com (only the server's own)
//   MALL_MAX_PER_ADDR      game connections one address may have at a time (8)
//   MALL_TRUST_PROXY=1     behind a proxy: take the client's address from its headers
//   MALL_TURN_URLS, MALL_TURN_USERNAME, MALL_TURN_CREDENTIAL
//                          TURN servers for voice, separated by commas, and the login for them (none)
//   MALL_CF_TURN_KEY_ID, MALL_CF_TURN_API_TOKEN
//                          the same from Cloudflare, with logins that run out (none)
//   MALL_STATS=1           once a minute, the mean and worst time of a tick on stderr
//
// Exit status: 0 after SIGTERM or SIGINT, 1 if it cannot start, 101 if it fails later.
import { access, constants } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chosen_admission, chosen_port, io_reason } from './config.ts'
import { chosen_turn, ice_source } from './ice.ts'
import { describe_error } from './log.ts'
import { GameServer } from './server.ts'

const env = process.env
const root = env.MALL_ROOT || fileURLToPath(new URL('../../client/dist', import.meta.url))
const host = env.HOST || '127.0.0.1'
const port = chosen_port(env)
if (port === null) {
  console.error('mall-server: PORT or MALL_PORT must be a number from 1 to 65535')
  process.exit(1)
}

const admission = chosen_admission(env)
if (typeof admission === 'string') {
  console.error(`mall-server: ${admission}`)
  process.exit(1)
}

const turn = chosen_turn(env)
if (typeof turn === 'string') {
  console.error(`mall-server: ${turn}`)
  process.exit(1)
}

const page = join(root, 'index.html')
try {
  await access(page, constants.R_OK)
} catch (err) {
  // The game runs without it, so it is no error.
  console.error(`mall-server: warning: cannot read '${page}' (${io_reason(err)}); is MALL_ROOT right?`)
}

const server = new GameServer({ root, admission, ice: ice_source(turn), stats: env.MALL_STATS === '1' })
try {
  await server.listen(port, host)
} catch (err) {
  console.error(`mall-server: cannot listen on ${host}:${port}: ${io_reason(err)}`)
  process.exit(1)
}
console.error(`listening on http://${host}:${port} (ws at /ws), root=${root}`)

process.on('uncaughtException', (err) => {
  console.error(`mall-server: ${describe_error(err)}`)
  process.exit(101)
})

// `once`: a second signal, if this takes too long, ends the process the usual way.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    console.error(`mall-server: ${signal}, stopping`)
    void server.stop().then(() => process.exit(0))
  })
}
