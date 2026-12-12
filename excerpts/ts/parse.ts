// Excerpt from Extra Leaf (https://extraleaf.org). The app's full source is private; this file is shown as a sample.
// Source: src/lib/parse.ts (complete)

// Turns a pasted ingredient line into parts: "1 1/2 cups flour, sifted" -> qty 1.5, unit "cup", name "flour", note "sifted".
// Pure and conservative: anything it does not understand stays in the name, for the person to fix before saving.

export interface Parsed {
  qty: number | null; qtyMax: number | null; unit: string | null; name: string; note: string; qtyText: string; optional: boolean
  /** a second amount that can't be added to the first ("1 can + 2/3 cup"): the editor makes it a second line */
  also?: { qty: number; unit: string }
}

import { combineAmounts, unitNamed } from './units.ts'

const VULGAR: Record<string, number> = { '½': .5, '⅓': 1 / 3, '⅔': 2 / 3, '¼': .25, '¾': .75, '⅛': .125, '⅜': .375, '⅝': .625, '⅞': .875 }
const UNIT_WORDS: Record<string, string> = {
  tsp: 'tsp', tsps: 'tsp', teaspoon: 'tsp', teaspoons: 'tsp', t: 'tsp',
  tbsp: 'tbsp', tbsps: 'tbsp', tbs: 'tbsp', tablespoon: 'tbsp', tablespoons: 'tbsp', T: 'tbsp',
  cup: 'cup', cups: 'cup', c: 'cup',
  'fl oz': 'fl oz', 'fluid ounce': 'fl oz', 'fluid ounces': 'fl oz',
  oz: 'oz', ounce: 'oz', ounces: 'oz', lb: 'lb', lbs: 'lb', pound: 'lb', pounds: 'lb',
  g: 'g', gram: 'g', grams: 'g', kg: 'kg', kilogram: 'kg', kilograms: 'kg',
  ml: 'ml', milliliter: 'ml', milliliters: 'ml', millilitre: 'ml', millilitres: 'ml', l: 'l', liter: 'l', liters: 'l', litre: 'l', litres: 'l',
  pint: 'pint', pints: 'pint', quart: 'quart', quarts: 'quart', qt: 'quart', gallon: 'gallon', gallons: 'gallon',
  clove: 'clove', cloves: 'clove', can: 'can', cans: 'can', slice: 'slice', slices: 'slice', bunch: 'bunch', bunches: 'bunch',
  piece: 'piece', pieces: 'piece', pinch: 'pinch', pinches: 'pinch', dash: 'dash', dashes: 'dash', whole: 'whole',
  package: 'package', packages: 'package', pkg: 'package', pkgs: 'package',
}
const TEXT_AMOUNTS = ['to taste', 'as needed', 'for serving', 'for garnish', 'a pinch', 'a handful']
const NUM = String.raw`(?:\d+\s+\d+\/\d+|\d+\/\d+|\d*\s?[½⅓⅔¼¾⅛⅜⅝⅞]|\d+(?:\.\d+)?)`
const QTY_RE = new RegExp(String.raw`^(${NUM})(?:\s*(?:-|–|to)\s*(${NUM}))?\s*`)
const SIZE_UNITS: Record<string, string> = {
  oz: 'oz', ounce: 'oz', ounces: 'oz', floz: 'fl oz', lb: 'lb', lbs: 'lb', pound: 'lb', g: 'g', gram: 'g', grams: 'g', kg: 'kg', ml: 'ml', l: 'l',
}
const CONTAINERS = 'cans?|jars?|tins?|packages?|pkgs?|packets?|bags?|box(?:es)?|bottles?|cartons?|tubs?|containers?|blocks?|sticks?'
const SIZE_RE = new RegExp(String.raw`^(\d{1,4}(?:\.\d{1,2})?)\s?-?\s?(fl\.?\s?oz|ounces?|oz|lbs?|pound|grams?|g|kg|ml|l)\.?\s+(?=(?:${CONTAINERS})\b)`, 'i')

/** "1 1/2", "1/2", "½", "1½", "1.5" -> number; anything else -> null. */
export function toNumber(t: string): number | null {
  t = t.trim().replace(/\s+/g, ' ')
  const mixed = t.match(/^(\d+)\s+(\d+)\/(\d+)$/)
  if (mixed) return +mixed[3] ? +mixed[1] + +mixed[2] / +mixed[3] : null
  const frac = t.match(/^(\d+)\/(\d+)$/)
  if (frac) return +frac[2] ? +frac[1] / +frac[2] : null
  const vul = t.match(/^(\d*)\s?([½⅓⅔¼¾⅛⅜⅝⅞])$/)   // "1¾" and "1 ¾" (how amounts are shown)
  if (vul) return (vul[1] ? +vul[1] : 0) + VULGAR[vul[2]]
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

/** The unit word at the start of `s`, if any: its canonical name and how much of `s` it took. */
function unitAt(s: string, have: Set<string>, needFollow: boolean): { unit: string; len: number } | null {
  for (const re of [/^([a-z]+\.?\s[a-z]+)\.?(?=\s|$)\s*/i, /^([a-z]+)\.?(?=\s|$)\s*/i]) {
    const m = s.match(re)
    if (!m) continue
    const w = m[1].replace(/\./g, '')
    const standard = UNIT_WORDS[w] ?? UNIT_WORDS[w.toLowerCase()]
    const canon = standard ?? unitNamed(w, have)
    // a word learned from units.ts needs something after it ("2 heads" alone is a name); the standard units don't, so
    // "1 cup" on its own still reads as an amount
    if (canon && (standard || have.has(canon.toLowerCase()) || !needFollow || s.slice(m[0].length).trim())) return { unit: canon, len: m[0].length }
  }
  return null
}
const CONNECT = String.raw`(?:\+|plus|and|&)`
const SECOND_RE = new RegExp(String.raw`^(?:${CONNECT}\s+)?(${NUM})\s*`, 'i')
const TRAILING_RE = new RegExp(String.raw`\s+${CONNECT}\s+(${NUM})\s*([a-z]+(?:\s[a-z]+)?)\.?\s*$`, 'i')

/**
 * `units` = the kitchen's unit names. A unit word is recognised if it is a known unit (units.ts, "sprigs" -> sprig) or
 * one of the kitchen's own, even when the kitchen doesn't have it yet: the recipe editor creates it on save.
 */
export function parseLine(raw: string, units: readonly string[]): Parsed {
  let s = raw.replace(/^\s*[-*•▢□]\s*/, '').replace(/\s+/g, ' ').trim()
    .replace(/^(\d+)\s+and\s+(\d+\/\d+|[½⅓⅔¼¾⅛⅜⅝⅞])(?=\s)/i, '$1 $2')   // "1 and 1/2 cups" is 1 1/2 cups
  const out: Parsed = { qty: null, qtyMax: null, unit: null, name: '', note: '', qtyText: '', optional: false }
  if (/\(optional\)|,\s*optional\b/i.test(s)) { out.optional = true; s = s.replace(/\s*\(optional\)|,\s*optional\b/gi, '') }

  const q = s.match(QTY_RE)
  if (q) {
    out.qty = toNumber(q[1])
    out.qtyMax = q[2] ? toNumber(q[2]) : null
    s = s.slice(q[0].length)
  }
  const paren = s.match(/^\(([^)]{1,40})\)\s*/)          // "1 (14 oz) can tomatoes"
  if (paren) { out.note = paren[1]; s = s.slice(paren[0].length) }
  // the same package size without brackets: "2 15oz. cans", "1 14.5-ounce can", "2 400g tins". Only before a container
  // word, so "2 15 oz" alone is not touched
  else if (out.qty !== null) {
    const size = s.match(SIZE_RE)
    if (size) { out.note = `${size[1]} ${SIZE_UNITS[size[2].toLowerCase().replace(/[\s.]/g, '')]}`; s = s.slice(size[0].length) }
  }

  // a unit word only counts after a number ("can of beans" is a name)
  if (out.qty !== null) {
    const have = new Set(units.map((u) => u.toLowerCase()))
    const u = unitAt(s, have, true)
    if (u) { out.unit = u.unit; s = s.slice(u.len) }
    // a second amount: "1 cup and 2 tbsp flour", "1 lb 4 oz beef", "1 can + 2/3 cup evaporated milk"
    const second = (q2: number | null, unit2: string | null) => {
      if (q2 === null || !unit2 || out.qty === null || !out.unit || out.qtyMax !== null) return false
      const both = combineAmounts(out.qty, out.unit, q2, unit2)
      if (both) { out.qty = both.qty; out.unit = both.unit } else out.also = { qty: q2, unit: unit2 }
      return true
    }
    const m2 = out.unit ? s.match(SECOND_RE) : null
    if (m2) {
      const u2 = unitAt(s.slice(m2[0].length), have, true)
      if (u2 && second(toNumber(m2[1]), u2.unit)) s = s.slice(m2[0].length + u2.len)
    }
    s = s.replace(/^of\s+/i, '')
    // ...or written after the name: "1 can evaporated milk plus 2/3 cup"
    const t = out.unit && !out.also ? s.match(TRAILING_RE) : null
    if (t && t.index !== undefined) {
      const u3 = unitAt(t[2], have, false)
      if (u3 && u3.len >= t[2].trim().length && second(toNumber(t[1]), u3.unit)) s = s.slice(0, t.index).trim()
    }
  }

  // brackets after the name are notes too: "black pepper (freshly cracked)", "drumsticks (6 pieces), skin on"
  const bracketed: string[] = []
  s = s.replace(/\s*\(([^()]{1,100})\)/g, (_m, inner: string) => { if (inner.trim()) bracketed.push(inner.trim()); return ' ' })
    .replace(/\s+/g, ' ').replace(/ ,/g, ',').trim()
  const comma = s.indexOf(',')
  let name = (comma >= 0 ? s.slice(0, comma) : s).trim()
  const tail = comma >= 0 ? s.slice(comma + 1).trim() : ''
  out.note = [out.note, ...bracketed, tail].filter(Boolean).join(', ')
  for (const t of TEXT_AMOUNTS) {
    if (out.qty === null && out.note.toLowerCase() === t) { out.qtyText = t; out.note = '' }
    if (name.toLowerCase().endsWith(' ' + t)) { if (out.qty === null) out.qtyText = t; name = name.slice(0, -t.length - 1).trim() }
  }
  out.name = name.toLowerCase()
  return out
}

const SPLIT_RE = new RegExp(String.raw`^(.+?)\s+(?:and|&)\s+(?=${NUM}\s)(.+)$`, 'i')

/** Index of the first ", " that is not inside brackets, or -1. */
function noteComma(s: string): number {
  let depth = 0
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++
    else if (s[i] === ')') depth = Math.max(0, depth - 1)
    else if (s[i] === ',' && depth === 0) return i
  }
  return -1
}

/**
 * Two ingredients on one line -> two lines: "2 large eggs and 2 large yolks, room temperature".
 * Conservative on purpose: it only splits when an amount follows "and"/"&" (so "half and half", "salt and pepper" stay whole)
 * and the first half is a whole ingredient by itself (so "1 cup and 2 tbsp flour" stays one line). A note after the last
 * item describes all of them. At most 4 pieces.
 */
export function splitLine(raw: string, units: readonly string[], depth = 0): string[] {
  const m = depth < 3 ? raw.match(SPLIT_RE) : null
  if (!m) return [raw]
  let [, first, rest] = m
  if (noteComma(first) >= 0 || !parseLine(first, units).name || parseLine(first, units).qty === null) return [raw]
  const c = noteComma(rest)
  if (c >= 0) first += rest.slice(c)
  return [first, ...splitLine(rest, units, depth + 1)]
}

/**
 * The form two names are compared in, so "Large Eggs", "large egg" and "large-eggs" are the same ingredient.
 * Lowercase, punctuation to spaces, spaces collapsed, then the LAST word made singular (berries -> berry, tomatoes ->
 * tomato, peaches -> peach, olives -> olive; hummus, asparagus and swiss stay). A trailing "ie" becomes "y" so cookie and
 * cookies meet. It only has to put both forms in the same place, not produce real English.
 * MUST match private.ingredient_key() in 0011_loose_names.sql (both are tested on the same list).
 */
export function ingredientKey(name: string): string {
  let w = name.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim()
  if (/ies$/.test(w) && w.length > 4) w = w.slice(0, -3) + 'y'
  else if (/(oes|ches|shes|sses|xes|zes)$/.test(w)) w = w.slice(0, -2)
  else if (/s$/.test(w) && !/(ss|us|is)$/.test(w) && w.length > 2) w = w.slice(0, -1)
  if (/ie$/.test(w)) w = w.slice(0, -2) + 'y'
  return w
}

/**
 * key -> ingredient ids, from names and aliases. A real name wins outright over any alias with the same key. An alias may be
 * shared ("shredded cheese" for the Mexican, taco and cheddar ones), so a key can point at several ingredients.
 */
export function nameIndex(ings: readonly { id: string; name: string }[], aliases: readonly { ingredient_id: string; alias: string }[] = []): Map<string, string[]> {
  const m = new Map<string, string[]>()
  const names = new Set<string>()
  for (const i of ings) { const k = ingredientKey(i.name); if (!k) continue; names.add(k); m.set(k, [...(m.get(k) ?? []), i.id]) }
  for (const a of aliases) {
    const k = ingredientKey(a.alias)
    if (!k || names.has(k)) continue
    const list = m.get(k) ?? []
    if (!list.includes(a.ingredient_id)) list.push(a.ingredient_id)
    m.set(k, list)
  }
  return m
}

/** Every ingredient a typed name could mean: one, several (a shared alias), or none. `index` comes from nameIndex(). */
export function matchAll(name: string, index: ReadonlyMap<string, readonly string[]>): string[] {
  const key = ingredientKey(name)
  return key ? [...(index.get(key) ?? [])] : []
}

/** The ingredient a typed name means, only when that is unambiguous (exactly one). */
export function matchIngredient(name: string, index: ReadonlyMap<string, readonly string[]>): string | null {
  const all = matchAll(name, index)
  return all.length === 1 ? all[0] : null
}

// ---------- prep words into the note: "fresh cracked black pepper" -> black pepper, note "fresh cracked" ----------
// PREP words describe what you do to it, so they always come off the front. MAYBE words are often part of the product's
// name ("ground beef", "crushed tomatoes", "fresh mozzarella", "large eggs"), so they come off only when what is left is an
// ingredient we know, or when a PREP word follows them ("fresh cracked"). Adverbs ("finely") only ever go with a PREP word.
const PREP = new Set(('chopped diced minced sliced grated cracked melted softened beaten sifted peeled cubed halved quartered rinsed ' +
  'drained packed toasted zested julienned trimmed deveined pitted seeded cored mashed torn snipped juiced warmed chilled ' +
  'cooled cooked crumbled shaved slivered divided').split(' '))
const ADVERB = new Set('finely roughly coarsely thinly thickly freshly lightly very well firmly loosely'.split(' '))
const MAYBE = new Set(('fresh ground dried frozen smoked crushed shredded whole large small medium extra-large jumbo boneless ' +
  'skinless raw canned unsalted salted plain ripe cold warm hot').split(' '))

type Word = 'prep' | 'adverb' | 'maybe' | null
function wordKind(w: string): Word {
  const parts = w.toLowerCase().split('-').filter(Boolean)
  if (!parts.length) return null
  if (MAYBE.has(w.toLowerCase())) return 'maybe'
  const kinds = parts.map((p) => (PREP.has(p) ? 'prep' : ADVERB.has(p) ? 'adverb' : MAYBE.has(p) ? 'maybe' : null))
  if (kinds.some((k) => k === null)) return null
  return kinds[kinds.length - 1] as Word   // "fresh-cracked" acts as its last part
}

/**
 * Prep words at the front of a name move to the note. `known(name)` says whether a name is an ingredient we already know
 * (the kitchen's, or the starter list's). A known full name is never split, so "crushed tomatoes" stays itself.
 */
export function peelDescriptors(name: string, known: (n: string) => boolean): { name: string; note: string } {
  const clean = name.trim()
  if (!clean || known(clean)) return { name: clean, note: '' }
  const words = clean.split(' ')
  let run = 0
  while (run < words.length - 1 && wordKind(words[run])) run++
  // the longest cut that is safe: what's left is known, or the last word taken off is a PREP word
  for (let c = run; c >= 1; c--) {
    const rest = words.slice(c).join(' ')
    if (known(rest) || wordKind(words[c - 1]) === 'prep') return { name: rest, note: words.slice(0, c).join(' ') }
  }
  return { name: clean, note: '' }
}
