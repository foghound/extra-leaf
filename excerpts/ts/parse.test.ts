// Excerpt from Extra Leaf (https://extraleaf.org). The app's full source is private; this file is shown as a sample.
// Source: tests/parse.test.ts (first part)

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ingredientKey, matchAll, matchIngredient, nameIndex, parseLine, peelDescriptors, splitLine, toNumber } from '../src/lib/parse.ts'
import { singularForms, unitFor, unitNamed, unitPlural } from '../src/lib/units.ts'
import { fmtAmount, fmtQty } from '../src/lib/format.ts'

const UNITS = ['tsp', 'tbsp', 'fl oz', 'cup', 'oz', 'lb', 'g', 'kg', 'ml', 'l', 'clove', 'can', 'slice', 'bunch', 'piece', 'pinch', 'dash', 'whole']
const p = (s: string) => parseLine(s, UNITS)

test('mixed numbers, units and notes', () => {
  assert.deepEqual(p('1 1/2 cups flour, sifted'), { qty: 1.5, qtyMax: null, unit: 'cup', name: 'flour', note: 'sifted', qtyText: '', optional: false })
})
test('unicode fractions and abbreviations with dots', () => {
  const r = p('½ tsp. salt')
  assert.equal(r.qty, 0.5); assert.equal(r.unit, 'tsp'); assert.equal(r.name, 'salt')
})
test('ranges', () => {
  const r = p('2-3 cloves garlic, minced')
  assert.equal(r.qty, 2); assert.equal(r.qtyMax, 3); assert.equal(r.unit, 'clove'); assert.equal(r.name, 'garlic'); assert.equal(r.note, 'minced')
  assert.equal(p('2 to 3 tbsp olive oil').qtyMax, 3)
})
test('two-word units', () => {
  const r = p('8 fl oz milk')
  assert.equal(r.unit, 'fl oz'); assert.equal(r.name, 'milk')
})
test('a count with no unit', () => {
  const r = p('3 eggs')
  assert.equal(r.qty, 3); assert.equal(r.unit, null); assert.equal(r.name, 'eggs')
})
test('package sizes in brackets become a note', () => {
  const r = p('1 (14 oz) can diced tomatoes')
  assert.equal(r.qty, 1); assert.equal(r.unit, 'can'); assert.equal(r.name, 'diced tomatoes'); assert.equal(r.note, '14 oz')
})
test('package sizes without brackets become a note too (Budget Bytes style)', () => {
  let r = p('2 15oz. cans black beans')
  assert.equal(r.qty, 2); assert.equal(r.unit, 'can'); assert.equal(r.name, 'black beans'); assert.equal(r.note, '15 oz')
  r = p('1 14.5-ounce can diced tomatoes, drained')
  assert.equal(r.qty, 1); assert.equal(r.unit, 'can'); assert.equal(r.name, 'diced tomatoes'); assert.equal(r.note, '14.5 oz, drained')
  r = p('2 400g tins chickpeas')
  assert.equal(r.qty, 2); assert.equal(r.note, '400 g'); assert.equal(r.name, 'chickpeas'); assert.equal(r.unit, 'tin')   // "tin" is a known unit, created on save
  r = p('1 8 oz block cream cheese')
  assert.equal(r.note, '8 oz'); assert.equal(r.name, 'cream cheese'); assert.equal(r.unit, 'block')
})
test('brackets after the name become the note, commas inside them do not split the name', () => {
  let r = p('1/4 tsp black pepper (freshly cracked)')
  assert.equal(r.unit, 'tsp'); assert.equal(r.name, 'black pepper'); assert.equal(r.note, 'freshly cracked')
  r = p('1 3/4 lb chicken drumsticks (6 pieces, skin on), patted dry')
  assert.equal(r.qty, 1.75); assert.equal(r.unit, 'lb'); assert.equal(r.name, 'chicken drumsticks'); assert.equal(r.note, '6 pieces, skin on, patted dry')
  r = p('1 (14 oz) can tomatoes (no salt added)')
  assert.equal(r.name, 'tomatoes'); assert.equal(r.note, '14 oz, no salt added')
})
test('a whole number and a fraction character, with or without a space', () => {
  assert.equal(toNumber('1 ¾'), 1.75); assert.equal(toNumber('1¾'), 1.75); assert.equal(toNumber('¾'), 0.75); assert.equal(toNumber('2  1/2'), 2.5)
  assert.equal(toNumber('1 ¾ ¾'), null); assert.equal(toNumber('abc'), null)
  const r = p('1 ¾ cups flour')
  assert.equal(r.qty, 1.75); assert.equal(r.unit, 'cup'); assert.equal(r.name, 'flour')
})
test('every amount the editor displays reads back as the same number', () => {
  for (const n of [0.125, 0.25, 1 / 3, 0.5, 0.75, 1, 1.5, 1.75, 2.25, 10, 0.4]) assert.ok(Math.abs((toNumber(fmtQty(n)) ?? -1) - n) < 0.01, fmtQty(n))
})
test('two ingredients on one line become two lines, sharing a trailing note', () => {
  const s = (x: string) => splitLine(x, UNITS)
  assert.deepEqual(s('2 large eggs and 2 large yolks, room temperature'), ['2 large eggs, room temperature', '2 large yolks, room temperature'])
  assert.deepEqual(s('1 tsp salt & ½ tsp pepper'), ['1 tsp salt', '½ tsp pepper'])
  assert.deepEqual(s('1 egg and 1 yolk and 2 whites'), ['1 egg', '1 yolk', '2 whites'])
  const r = p(s('2 large eggs and 2 large yolks, room temperature')[1])
  assert.equal(r.qty, 2); assert.equal(r.name, 'large yolks'); assert.equal(r.note, 'room temperature')
})
test('names with "and" in them, and amounts written in two parts, stay one line', () => {
  const s = (x: string) => splitLine(x, UNITS)
  for (const x of ['1 cup half and half', 'salt and pepper, to taste', '2 cups mac and cheese', '1 cup and 2 tbsp flour',
    '1 and 1/2 cups flour', '2 tbsp oil (olive and canola, mixed)', 'salt and 2 pinches pepper'])
    assert.deepEqual(s(x), [x], x)
})
test('a size is only a package size when a container follows', () => {
  const r = p('2 15 oz beef')
  assert.equal(r.qty, 2); assert.equal(r.note, ''); assert.equal(r.name, '15 oz beef')
  assert.equal(p('1 1/2 cups flour').qty, 1.5)
  assert.equal(p('2 cans black beans').unit, 'can')
})

// ...
