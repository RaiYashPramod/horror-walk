/** What players are called: made fit to send and to show. The server does the same to whatever it is sent. */

/** The most characters of a name, and the most bytes of UTF-8 that the protocol has room for. */
const NAME_CHARS = 16
const NAME_BYTES = 16

/** Control characters but for those that count as spaces, whatever turns the direction of the text, and what nobody can see. */
// eslint-disable-next-line no-control-regex
const UNFIT = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g

/** Without any of that, each run of spaces a single one, and cut to size between two characters; `fallback` if nothing is left. */
export function cleanName(typed: string, fallback: string): string {
  const name = typed.replace(UNFIT, '').replace(/\s+/g, ' ').trim()
  const short = Array.from(name).slice(0, NAME_CHARS).join('')
  const { read: units } = new TextEncoder().encodeInto(short, new Uint8Array(NAME_BYTES))
  return short.slice(0, units).trim() || fallback
}

/** The same names in the same order, but the second "Asha" is "Asha (2)". */
export function tellApart(names: readonly string[]): string[] {
  const used = new Set<string>()
  return names.map((name) => {
    let label = name
    for (let n = 2; used.has(label); n++) label = `${name} (${n})`
    used.add(label)
    return label
  })
}
