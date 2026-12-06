import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, validateRecipe, validateTerm } from './store.mjs'
import { createAuth } from './auth.mjs'
import { migrateRecipeIngredients } from './recipe-ingredients.mjs'
import { ingredientAmount, shoppingIngredientName, shoppingItems } from '../domain/planning.ts'

const date = '2026-12-07'
const base = () => ({ id: 'soup', title: 'Soep', subtitle: '', cuisine: 'Onbekend', description: 'Een soep.', minutes: 20, theme: 'green', tags: [],
  ingredients: { spinach: { id: 'spinach', name: 'Spinazie', unit: 'g', group: 'Groente & fruit' }, watercress: { id: 'watercress', name: 'Waterkers', unit: 'g', group: 'Groente & fruit' } },
  amounts: { spinach: 200, watercress: 150 }, ingredientChoices: { spinach: ['spinach', 'watercress'] }, steps: ['Bak {spinach:0.5}.'] })
function setup() {
  const store = openStore(':memory:')
  const auth = createAuth(store, async () => {})
  store.createGroup('a', 'A')
  store.write('a', { type: 'person', id: 'person', name: 'Persoon', factor: 2 })
  store.write('a', { type: 'saveRecipe', recipe: base() })
  store.write('a', { type: 'meal', date, recipeId: 'soup' })
  const state = () => store.withCatalog(store.read('a').state)
  return { store, auth, moderation: auth.moderation, state }
}

test('private recipe ingredients stay local and do not enter the moderation queue', t => {
  const { store, moderation, state } = setup(); t.after(() => store.db.close())
  assert.equal(state().customIngredients, undefined)
  assert.equal(moderation.pendingTerms().length, 0)
  assert.equal(store.publicTerms().ingredients.length, 0)
  assert.equal(state().recipeEdits.soup.ingredients.watercress.name, 'Waterkers')
  const edited = base(); edited.ingredients.spinach.unit = 'tl'
  store.write('a', { type: 'saveRecipe', recipe: edited })
  assert.equal(state().recipeEdits.soup.ingredients.spinach.unit, 'tl')
})

test('shopping preserves unresolved alternatives and scales the chosen option only', t => {
  const { store, state } = setup(); t.after(() => store.db.close())
  let items = shoppingItems(state(), date, 1)
  assert.equal(items.length, 1)
  assert.equal(items[0].name, '400 g Spinazie of 300 g Waterkers')
  assert.match(shoppingIngredientName(items[0], 'us'), /oz Spinazie of .*oz Waterkers/)
  assert.equal(shoppingIngredientName(items[0], 'metric', false), 'Spinazie of Waterkers')
  store.write('a', { type: 'ingredientSelections', date, selections: { spinach: 'watercress' } })
  items = shoppingItems(state(), date, 1)
  assert.equal(items.length, 1)
  assert.equal(items[0].name, 'Waterkers')
  assert.equal(items[0].total, 300)
  store.write('a', { type: 'check', key: items[0].key, checked: true, start: date, days: 1 })
  store.write('a', { type: 'removeChecked', start: date, days: 1 })
  assert.deepEqual(shoppingItems(state(), date, 1), [])
  store.write('a', { type: 'ingredientSelections', date, selections: {} })
  assert.equal(shoppingItems(state(), date, 1).length, 1)
})

test('planning, move, week copy, leftovers and backups preserve selections', t => {
  const { store, state } = setup(); t.after(() => store.db.close())
  store.write('a', { type: 'meal', date, recipeId: 'soup', ingredientSelections: { spinach: 'watercress' } })
  store.write('a', { type: 'meal', date: '2026-12-08', recipeId: 'soup', leftoverOf: date })
  assert.equal(shoppingItems(state(), date, 2)[0].total, 600)
  assert.equal(shoppingItems(state(), '2026-12-08', 1).length, 0)
  store.write('a', { type: 'copyWeek', from: date })
  assert.equal(state().meals.find(meal => meal.date === '2026-12-14').ingredientSelections.spinach, 'watercress')
  store.write('a', { type: 'meal', date: '2026-12-15', recipeId: null })
  store.write('a', { type: 'moveMeal', from: '2026-12-14', to: '2026-12-13', recipeId: 'soup' })
  assert.equal(state().meals.find(meal => meal.date === '2026-12-13').ingredientSelections.spinach, 'watercress')
  store.write('a', { format: 'aan-tafel', version: 1, state: store.read('a').state }, true)
  assert.deepEqual(state().recipeEdits.soup.ingredientChoices, base().ingredientChoices)
})

test('invalid choices and malformed ingredient copies fail atomically', t => {
  const { store } = setup(); t.after(() => store.db.close())
  const before = store.read('a')
  for (const selections of [{ missing: 'watercress' }, { spinach: 'oil' }, [], null]) {
    assert.throws(() => store.write('a', { type: 'ingredientSelections', date, selections }))
    assert.deepEqual(store.read('a'), before)
  }
  for (const change of [r => r.ingredientChoices.spinach.push('spinach'), r => r.ingredientChoices.spinach.push('missing'), r => r.ingredients.spinach.id = 'other', r => r.amounts.extra = 1, r => r.steps = ['Gebruik {spinach:1.5}.']]) {
    const recipe = base(); change(recipe)
    assert.throws(() => validateRecipe(recipe))
  }
})

test('editing a recipe removes obsolete planning selections', t => {
  const { store, state } = setup(); t.after(() => store.db.close())
  store.write('a', { type: 'ingredientSelections', date, selections: { spinach: 'watercress' } })
  store.write('a', { type: 'saveRecipe', recipe: { ...base(), ingredientChoices: {} } })
  assert.deepEqual(state().meals[0].ingredientSelections, {})
})

test('shopping combines names and identical units across recipe-local IDs, keeps distinct units separate', t => {
  const { store, state } = setup(); t.after(() => store.db.close())
  const first = { ...base(), ingredientChoices: {}, amounts: { spinach: 20 }, ingredients: { spinach: base().ingredients.spinach } }
  store.write('a', { type: 'saveRecipe', recipe: first })
  const second = { ...first, id: 'soup-two', ingredients: { greens: { ...first.ingredients.spinach, id: 'greens' } }, amounts: { greens: 10 }, steps: ['Bak {greens}.'] }
  store.write('a', { type: 'saveRecipe', recipe: second })
  store.write('a', { type: 'meal', date: '2026-12-08', recipeId: second.id })
  assert.equal(shoppingItems(state(), date, 2)[0].total, 60)
  second.ingredients.greens.unit = 'tl'
  store.write('a', { type: 'saveRecipe', recipe: second })
  assert.equal(shoppingItems(state(), date, 2).length, 2)
})

test('public ingredient units and Dutch localization are editable without altering recipe copies or publications', t => {
  const { store, moderation, state } = setup(); t.after(() => store.db.close())
  moderation.submit('a', 'soup')
  const pending = moderation.list().find(row => row.status === 'pending')
  moderation.decide({ id: pending.id, status: 'approved' })
  const before = structuredClone(moderation.review(pending.id).recipe)
  moderation.editIngredient({ id: 'spinach', name: 'Verse spinazie', code: 'fresh-spinach', unit: 'g', units: ['g', 'kg', 'tl', ''], group: 'Groente & fruit' })
  const term = store.publicTerms().ingredients.find(item => item.id === 'spinach')
  assert.deepEqual(term.units, ['g', 'kg', 'tl', ''])
  assert.equal(term.translations.nl.name, 'Verse spinazie')
  assert.equal(state().recipeEdits.soup.ingredients.spinach.name, 'Spinazie')
  assert.deepEqual(moderation.review(pending.id).recipe, before)
  moderation.ingredientManagement.saveCategory({ previous: 'Groente & fruit', name: 'Groenten' })
  assert.equal(state().recipeEdits.soup.ingredients.spinach.group, 'Groente & fruit')
})

test('admin creates public suggestions; bulk edits roll back on error; member access is denied', async t => {
  const { store, auth, moderation } = setup(); t.after(() => store.db.close())
  moderation.createIngredient({ name: 'Kervel', unit: '', units: ['', 'g'], group: 'Overige ingrediënten' })
  const term = store.publicTerms().ingredients[0]
  assert.equal(term.translations.nl.name, 'Kervel')
  assert.throws(() => moderation.createIngredient({ ...term, name: 'kervel' }))
  assert.throws(() => validateTerm({ ...term, units: [] }, 'ingredient'))
  assert.throws(() => validateTerm({ ...term, units: ['g'] }, 'ingredient'))
  const request = { socket: { remoteAddress: '127.0.0.1' }, headers: {} }
  for (const route of ['ingredient-create', 'ingredients-save', 'ingredient-edit', 'category-save', 'category-delete']) {
    await assert.rejects(auth.handle(route, {}, request, undefined), { status: 401 })
    await assert.rejects(auth.handle(route, {}, request, { superuser: false }), { status: 403 })
  }
  await assert.rejects(auth.handle('ingredients-save', { ingredients: [{ ...term, code: '', name: 'Nieuw' }, { id: 'missing', name: 'Mislukt', code: '' }] }, request, { superuser: true }))
  assert.equal(store.publicTerms().ingredients[0].name, 'Kervel')
})

test('public catalog transfers carry recipe copies without creating public ingredient suggestions', t => {
  const { store, moderation } = setup(); t.after(() => store.db.close())
  moderation.submit('a', 'soup')
  const pending = moderation.list().find(row => row.status === 'pending')
  moderation.decide({ id: pending.id, status: 'approved' })
  const bundle = moderation.exportCatalog([pending.id])
  const target = openStore(':memory:'); t.after(() => target.db.close())
  const targetModeration = createAuth(target, async () => {}).moderation
  targetModeration.importCatalog(target.legacyGroupId, bundle, [pending.id])
  assert.deepEqual(targetModeration.review(pending.id).recipe.ingredients, base().ingredients)
  assert.deepEqual(target.publicTerms().ingredients, [])
})

test('migration embeds legacy private recipes and pending snapshots, preserves IDs and purchases, and is idempotent', t => {
  const directory = mkdtempSync(join(tmpdir(), 'recipe-ingredients-')); t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'test.sqlite')
  let store = openStore(file)
  createAuth(store, async () => {})
  const old = { ...base(), ingredients: undefined, ingredientChoices: undefined, amounts: { salt: null }, steps: ['Voeg {salt} toe.'] }
  const salt = { id: 'salt', name: 'Zout', unit: '', group: 'Voorraadkast' }
  const legacy = { household: { id: 'old', name: 'Oud' }, customIngredients: { salt }, recipeEdits: { soup: old }, meals: [], people: [], checked: [], purchased: [JSON.stringify(['salt', date, null])], attendance: {}, extras: [] }
  store.db.prepare('INSERT INTO group_states (id, data) VALUES (?, ?)').run('old', JSON.stringify(legacy))
  store.db.prepare("INSERT INTO recipe_publications VALUES (?, ?, ?, ?, 'pending', 0)").run('old-publication', 'old', 'soup', JSON.stringify({ ...old, catalogSnapshot: { ingredients: { salt } } }))
  store.db.close()
  store = openStore(file); t.after(() => store.db.close())
  const moderation = createAuth(store, async () => {}).moderation
  const state = store.read('old').state
  assert.equal(state.customIngredients, undefined)
  assert.equal(state.recipeEdits.soup.ingredients.salt.name, 'Zout')
  assert.deepEqual(state.recipeEdits.soup.steps, old.steps)
  assert.deepEqual(state.purchased, [JSON.stringify(['zout:', date, null])])
  assert.equal(moderation.review('old-publication').recipe.ingredients.salt.unit, '')
  const before = store.read('old')
  assert.equal(migrateRecipeIngredients(store), 0)
  assert.deepEqual(store.read('old'), before)
})

test('migration rolls back all earlier household writes when an ingredient cannot be resolved', t => {
  const { store } = setup(); t.after(() => store.db.close())
  const first = store.read('a').state; delete first.ingredientModelVersion
  store.db.prepare('UPDATE group_states SET data = ? WHERE id = ?').run(JSON.stringify(first), 'a')
  store.createGroup('broken', 'Kapotte bron')
  const broken = store.read('broken').state
  broken.recipeEdits = { soup: { ...base(), ingredients: undefined, ingredientChoices: undefined, amounts: { missing: 1 } } }
  store.db.prepare('UPDATE group_states SET data = ? WHERE id = ?').run(JSON.stringify(broken), 'broken')
  const before = store.read('a')
  assert.throws(() => migrateRecipeIngredients(store), /ontbreekt/)
  assert.deepEqual(store.read('a'), before)
})

test('fractions use the total quantity and to-taste ingredients do not scale', () => {
  assert.equal(ingredientAmount(200, 'g', 'metric', 0.25), '50 g')
  assert.equal(ingredientAmount(300, 'g', 'metric', 1 / 3), '100 g')
  assert.equal(ingredientAmount(null, '', 'metric', 0.5), 'naar smaak')
})

test('recipe-local units may differ from the suggestion compatibility list', t => {
  const { store, state } = setup(); t.after(() => store.db.close())
  const recipe = base()
  recipe.ingredients.spinach.units = ['g', 'kg']
  recipe.ingredients.spinach.unit = 'tl'
  store.write('a', { type: 'saveRecipe', recipe })
  assert.equal(state().recipeEdits.soup.ingredients.spinach.unit, 'tl')
  recipe.ingredients.spinach.units = 'invalid'
  assert.throws(() => store.write('a', { type: 'saveRecipe', recipe }))
})

test('restoring legacy backups embeds private ingredients and immediately migrates purchase keys', t => {
  const { store, state } = setup(); t.after(() => store.db.close())
  const snapshot = store.read('a').state
  delete snapshot.ingredientModelVersion
  const id = 'ingredient-' + 'a'.repeat(32)
  const salt = { id, name: 'Zout', unit: '', group: 'Voorraadkast' }
  snapshot.customIngredients = { [id]: salt }
  snapshot.recipeEdits = { salt: { ...base(), id: 'salt', ingredients: undefined, ingredientChoices: undefined, amounts: { [id]: null }, steps: [`Voeg {${id}} toe.`] } }
  snapshot.meals = [{ date, recipeId: 'salt' }]
  snapshot.purchased = [JSON.stringify([id, date, null])]
  store.write('a', { format: 'aan-tafel', version: 1, state: snapshot }, true)
  assert.equal(state().customIngredients, undefined)
  assert.equal(state().recipeEdits.salt.ingredients[id].name, 'Zout')
  assert.deepEqual(shoppingItems(state(), date, 1), [])
})

test('members can generate English ingredient codes without administrator rights', async t => {
  const { store, auth } = setup(); t.after(() => store.db.close())
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => ({ responseStatus: 200, responseData: { translatedText: 'Watercress' } }) }))
  const request = { socket: { remoteAddress: '127.0.0.1' }, headers: {} }
  await assert.rejects(auth.handle('recipe-ingredient-code', { name: 'Waterkers' }, request, undefined), { status: 401 })
  const result = await auth.handle('recipe-ingredient-code', { name: 'Waterkers' }, request, { id: 'member', groupId: 'a', superuser: false })
  assert.equal(result.code, 'watercress')
})

test('bulk category and save support a full 100-item page and roll back invalid selections', async t => {
 const {store,auth,moderation}=setup(); t.after(()=>store.db.close())
 const items=[]
 for(let i=0;i<100;i++) {
  const id='ingredient-'+i.toString(16).padStart(32,'0')
  const term={id,name:'Ingrediënt '+i,unit:'g',units:['g'],group:'Overige ingrediënten'}
  store.db.prepare("INSERT INTO public_terms VALUES (?, 'ingredient', ?)").run(id,JSON.stringify(term))
  items.push({id})
 }
 moderation.assignCategory({ingredients:items.slice(0,28),group:'Groente & fruit'})
 moderation.assignCategory({ingredients:items,group:'Voorraadkast'})
 assert.ok(store.publicTerms().ingredients.every(item=>item.group==='Voorraadkast'))
 const before=store.publicTerms().ingredients
 assert.throws(()=>moderation.assignCategory({ingredients:[...items.slice(0,99),{id:'missing'}],group:'Koeling'}))
 assert.deepEqual(store.publicTerms().ingredients,before)
 const payload=before.map(item=>({...item,name:item.name+' bijgewerkt',code:''}))
 await auth.handle('ingredients-save',{ingredients:payload},{socket:{remoteAddress:'127.0.0.1'},headers:{}},{superuser:true})
 assert.ok(store.publicTerms().ingredients.every(item=>item.name.endsWith('bijgewerkt')))
 assert.throws(()=>moderation.assignCategory({ingredients:[...items,items[0]],group:'Koeling'}))
})
