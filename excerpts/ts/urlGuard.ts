// Excerpt from Extra Leaf (https://extraleaf.org). The app's full source is private; this file is shown as a sample.
// Source: src/lib/urlGuard.ts (complete)

// URL and address checks for recipe import (server-side request forgery defences). Pure: no imports, no I/O, so the
// same file runs in the browser, in Node tests, and inside the Supabase Edge Function (tools/build_function.py).

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string }

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.lan', '.home', '.corp', '.home.arpa', '.onion', '.test', '.invalid', '.example']

/** Is this a URL we are willing to fetch at all? (Addresses it resolves to are checked separately, on every hop.) */
export function checkUrl(raw: string): UrlCheck {
  if (typeof raw !== 'string' || raw.length > 2000) return { ok: false, reason: 'too long' }
  let u: URL
  try { u = new URL(raw.trim()) } catch { return { ok: false, reason: 'not a URL' } }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, reason: 'scheme' }
  if (u.username || u.password) return { ok: false, reason: 'credentials in URL' }
  if (u.port !== '' && u.port !== '80' && u.port !== '443') return { ok: false, reason: 'port' }
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  // the URL parser has already turned 2130706433, 0x7f.1 and 017700000001 into 127.0.0.1, so one test catches them all
  if (host.startsWith('[') || /^[0-9.]+$/.test(host)) return { ok: false, reason: 'IP address' }
  if (!host.includes('.') || host === 'localhost') return { ok: false, reason: 'not a public name' }
  if (BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) return { ok: false, reason: 'not a public name' }
  if (!/^[a-z0-9.-]+$/.test(host)) return { ok: false, reason: 'hostname characters' }   // punycode (xn--) is fine
  u.hash = ''
  return { ok: true, url: u }
}

function v4ToInt(ip: string): number | null {
  const p = ip.split('.')
  if (p.length !== 4) return null
  let n = 0
  for (const x of p) {
    if (!/^\d{1,3}$/.test(x) || +x > 255) return null
    n = n * 256 + +x
  }
  return n
}
const inV4 = (n: number, base: string, bits: number) => {
  const b = v4ToInt(base)!
  const size = 2 ** (32 - bits)
  return Math.floor(n / size) === Math.floor(b / size)
}
const PRIVATE_V4: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
]

function expandV6(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/^\[|\]$/g, '')
  if (s.includes('%')) return null                                   // zone ids: refuse
  const v4 = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/)                   // ::ffff:1.2.3.4
  if (v4) {
    const n = v4ToInt(v4[2]); if (n === null) return null
    s = v4[1] + (n >>> 16).toString(16) + ':' + (n & 0xffff).toString(16)
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0
  if (fill < 0) return null
  const parts = [...head, ...Array(fill).fill('0'), ...tail]
  if (parts.length !== 8 || parts.some((p) => !/^[0-9a-f]{1,4}$/.test(p))) return null
  return parts.map((p) => parseInt(p, 16))
}

/** True for anything that is not a normal public unicast address. Unparseable input counts as private (fail closed). */
export function isPrivateAddress(ip: string): boolean {
  const n4 = v4ToInt(ip)
  if (n4 !== null) return PRIVATE_V4.some(([b, bits]) => inV4(n4, b, bits)) || n4 === 0xffffffff
  const h = expandV6(ip)
  if (!h) return true
  if (h.every((x) => x === 0)) return true                                              // ::
  if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return true                    // ::1
  if (h.slice(0, 5).every((x) => x === 0) && (h[5] === 0xffff || h[5] === 0)) return true // v4-mapped / v4-compatible: refuse
  if (h[0] === 0x64 && h[1] === 0xff9b) return true                                     // NAT64 (embeds an IPv4 address): refuse
  if ((h[0] & 0xfe00) === 0xfc00) return true                                           // fc00::/7 unique local
  if ((h[0] & 0xffc0) === 0xfe80) return true                                           // fe80::/10 link local
  if ((h[0] & 0xffc0) === 0xfec0) return true                                           // fec0::/10 old site local
  if ((h[0] & 0xff00) === 0xff00) return true                                           // multicast
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true                                   // documentation
  if (h[0] === 0x2001 && h[1] < 0x0200) return true                                     // 2001::/23 IETF special (incl. Teredo)
  if (h[0] === 0x2002) return true                                                      // 6to4 (embeds an IPv4 address)
  if (h[0] === 0x0100 && h.slice(1, 4).every((x) => x === 0)) return true               // discard prefix
  return (h[0] & 0xe000) !== 0x2000                                                     // only 2000::/3 is global unicast
}
