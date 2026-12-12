// Excerpt from Extra Leaf (https://extraleaf.org). The app's full source is private; this file is shown as a sample.
// Source: src/lib/grocery.ts (complete)

// Turns grocery_needs rows (one per ingredient and unit kind) into one readable amount per ingredient: "2 cups + 1 can".
// Pure, so it is unit-tested. The maths (scaling, unit conversion, pantry subtraction) already happened in the database.
import { fmtAmount } from './format.ts'
import { unitFor } from './units.ts'

export interface NeedRow { ingredient_id: string; kind: string; unit_id: string | null; qty: number | null; qty_max: number | null; qty_text: string }

/** "cup" -> "cups" when there is more than one; abbreviations (tbsp, g, oz) never change. See units.ts. */
export function unitLabel(unit: string, qty: number | null): string {
  return unitFor(unit, qty)
}

const ORDER: Record<string, number> = { volume: 0, weight: 1, unit: 2, each: 3, text: 4, name: 5 }

/** ingredient id -> its amount text ('' when only the name is needed). */
export function groceryAmounts(rows: readonly NeedRow[], unitName: (id: string) => string | undefined): Map<string, string> {
  const parts = new Map<string, { o: number; s: string }[]>()
  for (const r of rows) {
    let s = ''
    if (r.kind === 'text') s = r.qty_text.trim()
    else if (r.kind !== 'name' && r.qty !== null) {
      const amount = fmtAmount(Number(r.qty), r.qty_max === null ? null : Number(r.qty_max), null)
      const u = r.unit_id ? unitName(r.unit_id) : undefined
      s = u ? `${amount} ${unitLabel(u, r.qty_max ?? r.qty)}` : amount
    }
    const list = parts.get(r.ingredient_id) ?? []
    if (s && !list.some((p) => p.s === s)) list.push({ o: ORDER[r.kind] ?? 9, s })
    parts.set(r.ingredient_id, list)
  }
  return new Map([...parts].map(([id, l]) => [id, l.sort((a, b) => a.o - b.o).map((p) => p.s).join(' + ')]))
}

// ---------- substitutes ("or" options not in use on the plan, 0036) ----------
export interface SubRow { main_id: string; alt_id: string; qty: number | null; qty_max: number | null; unit_id: string | null; qty_text: string; have: boolean }
export interface Substitute { altId: string; amount: string; have: boolean }

/**
 * main ingredient id -> its substitutes, each with its amount: the same unit adds up across recipes, different units are
 * joined ("1 bag + 2 cups"). A substitute that is also the main item it would replace is never listed.
 */
export function substitutesByMain(rows: readonly SubRow[], unitName: (id: string) => string | undefined): Map<string, Substitute[]> {
  const sums = new Map<string, { main: string; alt: string; have: boolean; parts: Map<string, { qty: number; max: number; ranged: boolean; unit: string | null }>; texts: Set<string> }>()
  for (const r of rows) {
    if (r.main_id === r.alt_id) continue
    const key = `${r.main_id}|${r.alt_id}`
    const s = sums.get(key) ?? { main: r.main_id, alt: r.alt_id, have: false, parts: new Map(), texts: new Set<string>() }
    s.have ||= r.have
    if (r.qty !== null) {
      const pk = r.unit_id ?? ''
      const p = s.parts.get(pk) ?? { qty: 0, max: 0, ranged: false, unit: r.unit_id }
      p.qty += Number(r.qty); p.max += Number(r.qty_max ?? r.qty); p.ranged ||= r.qty_max !== null && Number(r.qty_max) !== Number(r.qty)
      s.parts.set(pk, p)
    } else if (r.qty_text.trim()) s.texts.add(r.qty_text.trim())
    sums.set(key, s)
  }
  const out = new Map<string, Substitute[]>()
  for (const s of sums.values()) {
    const amounts = [...s.parts.values()].map((p) => {
      const amount = fmtAmount(p.qty, p.ranged ? p.max : null, null)
      const u = p.unit ? unitName(p.unit) : undefined
      return u ? `${amount} ${unitLabel(u, p.ranged ? p.max : p.qty)}` : amount
    })
    const list = out.get(s.main) ?? []
    list.push({ altId: s.alt, amount: [...amounts, ...s.texts].join(' + '), have: s.have })
    out.set(s.main, list)
  }
  return out
}
