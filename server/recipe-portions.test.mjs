import test from 'node:test'
import assert from 'node:assert/strict'
import { recipes } from '../domain/catalog.ts'
import { cookingPortions, requestedPortions, recipePortions, shoppingItems } from '../domain/planning.ts'
import { openStore, validateRecipe } from './store.mjs'
import { createAuth } from './auth.mjs'
import { importAction } from './recipe-import.mjs'
import { importExample, recipeImportInstructions } from '../domain/recipe-import.ts'

const recipe = { ...recipes[0], id: 'lasagne', minimumServings: 4, amounts: { rice: 75 }, steps: ['Kook {rice}.'] }
const planning = () => ({
  household: { id: 'home', name: 'Thuis' }, people: [{ id: 'a', name: 'A', factor: 1 }, { id: 'b', name: 'B', factor: 1.5 }],
  meals: [{ date: '2026-11-30', recipeId: recipe.id }, { date: '2026-12-01', recipeId: recipe.id, leftoverOf: '2026-11-30' }],
  recipeEdits: { [recipe.id]: recipe }, attendance: {}, checked: [], extras: [],
})

test('rounds combined diners and leftovers once and uses whole preparations for shopping', () => {
  const state = planning()
  assert.equal(requestedPortions(state, '2026-11-30'), 5)
  assert.equal(cookingPortions(state, '2026-11-30'), 8)
  assert.equal(shoppingItems(state, '2026-11-30', 2)[0].total, 600)
  assert.equal(shoppingItems(state, '2026-12-01', 1).length, 0)
  state.attendance['2026-12-01'] = ['a']
  assert.equal(cookingPortions(state, '2026-11-30'), 4)
  assert.equal(shoppingItems(state, '2026-11-30', 1)[0].total, 300)
  state.attendance['2026-11-30'] = []
  state.attendance['2026-12-01'] = []
  assert.equal(cookingPortions(state, '2026-11-30'), 0)
  assert.deepEqual(shoppingItems(state, '2026-11-30', 2), [])
})

test('free scaling stays unchanged and exact multiples require no extra preparation', () => {
  for (const value of [0, 0.25, 1, 2.5, 4, 8, 12]) {
    assert.equal(recipePortions({ ...recipe, minimumServings: undefined }, value), value)
    assert.equal(recipePortions({ ...recipe, minimumServings: 1 }, value), value)
  }
  assert.equal(recipePortions(recipe, Array(40).fill(0.1).reduce((sum, value) => sum + value, 0)), 4)
  for (const [requested, expected] of [[0, 0], [0.25, 4], [4, 4], [4.25, 8], [8, 8], [9, 12], [12, 12]]) {
    assert.equal(recipePortions(recipe, requested), expected)
  }
})

test('recipe API validates and preserves the minimum in private saves and backups', t => {
  const store = openStore(':memory:')
  createAuth(store, async () => {})
  t.after(() => store.db.close())
  store.createGroup('home', 'Thuis')
  for (const minimumServings of [0, -1, 1.5, 101, null, '4']) {
    assert.throws(() => validateRecipe({ ...recipe, minimumServings }))
    assert.throws(() => importAction({ ...importExample, minimumServings }, store.read('home').state, store.publicTerms()), /minimumServings/)
  }
  store.write('home', { type: 'saveRecipe', recipe })
  assert.equal(store.read('home').state.recipeEdits.lasagne.minimumServings, 4)
  const backup = { format: 'aan-tafel', version: 1, state: store.read('home').state }
  store.write('home', backup, true)
  assert.equal(store.read('home').state.recipeEdits.lasagne.minimumServings, 4)
  store.write('home', { type: 'saveRecipe', recipe: { ...recipe, minimumServings: undefined } })
  assert.equal(store.read('home').state.recipeEdits.lasagne.minimumServings, undefined)
})

test('public edits, catalog transfers and household copies preserve the minimum', t => {
  const store = openStore(':memory:')
  const { moderation } = createAuth(store, async () => {})
  t.after(() => store.db.close())
  store.createGroup('home', 'Thuis')
  moderation.editPublic({ ...recipes[0], minimumServings: 4 })
  const bundle = moderation.exportCatalog([recipes[0].id])
  assert.equal(bundle.recipes[0].minimumServings, 4)
  const imported = { ...bundle, recipes: [{ ...bundle.recipes[0], id: 'imported-lasagne' }] }
  moderation.importCatalog('home', imported, ['imported-lasagne'])
  assert.equal(moderation.exportCatalog(['imported-lasagne']).recipes[0].minimumServings, 4)
  moderation.copy('home', { id: 'imported-lasagne', copyId: 'a'.repeat(32) })
  assert.equal(store.read('home').state.recipeEdits['a'.repeat(32)].minimumServings, 4)
})

test('AI import keeps source servings separate from preparation size', t => {
  const store = openStore(':memory:')
  createAuth(store, async () => {})
  t.after(() => store.db.close())
  store.createGroup('home', 'Thuis')
  const action = importAction({ ...importExample, servings: 8, minimumServings: 4 }, store.read('home').state, store.publicTerms())
  store.write('home', action)
  const saved = store.read('home').state.recipeEdits[action.recipe.id]
  assert.equal(saved.minimumServings, 4)
  assert.equal(saved.amounts.water, 37.5)
  const instructions = recipeImportInstructions('https://example.com/import', '2026-11-30T12:00:00Z')
  assert.match(instructions, /minimumServings/)
  assert.match(instructions, /4, 8, 12/)
})

test('nutrition estimates do not add alternatives or reuse a food ID after local unit/name edits', async () => {
  const { nutrition } = await import('../domain/nutrition.ts')
  const local = { ...recipes[0], ingredients: { spinach: { id: 'spinach', name: 'Spinazie', unit: 'g', group: 'Groente & fruit' } }, amounts: { spinach: 200 }, steps: ['Bak {spinach}.'] }
  assert.ok(nutrition(local))
  assert.equal(nutrition({ ...local, ingredientChoices: { spinach: ['spinach', 'watercress'] } }), undefined)
  assert.equal(nutrition({ ...local, ingredients: { spinach: { ...local.ingredients.spinach, unit: 'tl' } } }), undefined)
  assert.equal(nutrition({ ...local, ingredients: { spinach: { ...local.ingredients.spinach, name: 'Waterkers' } } }), undefined)
})
