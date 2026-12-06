import test from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from './store.mjs'
import { createAuth } from './auth.mjs'
import { cookingPortions, shoppingItems } from '../domain/planning.ts'
import { recipes } from '../domain/catalog.ts'
import { isAppPath } from '../domain/navigation.ts'

function setup(t) {
  const store = openStore(':memory:')
  createAuth(store, async () => {})
  t.after(() => store.db.close())
  store.createGroup('test', 'Test')
  store.write('test', { type: 'person', id: 'a', name: 'A', factor: 1 })
  store.write('test', { type: 'saveRecipe', recipe: { ...recipes[0], id: 'private' } })
  store.write('test', { type: 'meal', date: '2026-12-07', recipeId: 'private' })
  const state = () => store.withCatalog(store.read('test').state)
  return { store, state }
}

test('leftover instructions persist, update and clear without changing portions or groceries', t => {
  const { store, state } = setup(t)
  store.write('test', { type: 'meal', date: '2026-12-08', recipeId: 'private', leftoverOf: '2026-12-07', leftoverInstructions: '  Verwarm 10 minuten.\nRoer halverwege.  ' })
  assert.equal(state().meals.find(meal => meal.date === '2026-12-08').leftoverInstructions, 'Verwarm 10 minuten.\nRoer halverwege.')
  const items = shoppingItems(state(), '2026-12-07', 2)
  assert.equal(cookingPortions(state(), '2026-12-07'), 2)
  store.write('test', { type: 'leftoverInstructions', date: '2026-12-08', instructions: 'Warm zachtjes op.' })
  assert.deepEqual(shoppingItems(state(), '2026-12-07', 2), items)
  store.write('test', { type: 'leftoverInstructions', date: '2026-12-08', instructions: '  ' })
  assert.equal(state().meals.find(meal => meal.date === '2026-12-08').leftoverInstructions, undefined)
})

test('week copy, moving a leftover and backup restore retain its instructions', t => {
  const { store, state } = setup(t)
  store.write('test', { type: 'meal', date: '2026-12-08', recipeId: 'private', leftoverOf: '2026-12-07', leftoverInstructions: 'Verwarm met een scheutje water.' })
  store.write('test', { type: 'copyWeek', from: '2026-12-07' })
  store.write('test', { type: 'moveMeal', from: '2026-12-15', to: '2026-12-16', recipeId: 'private' })
  assert.equal(state().meals.find(meal => meal.date === '2026-12-16').leftoverInstructions, 'Verwarm met een scheutje water.')
  store.write('test', { format: 'aan-tafel', version: 1, state: store.read('test').state }, true)
  assert.equal(state().meals.find(meal => meal.date === '2026-12-16').leftoverInstructions, 'Verwarm met een scheutje water.')
})

test('instructions reject ordinary meals, invalid types, oversized strings and malformed backups atomically', t => {
  const { store } = setup(t)
  const before = store.read('test')
  for (const action of [
    { type: 'meal', date: '2026-12-09', recipeId: 'private', leftoverInstructions: 'Wrong' },
    { type: 'meal', date: '2026-12-08', recipeId: 'private', leftoverOf: '2026-12-07', leftoverInstructions: 42 },
    { type: 'meal', date: '2026-12-08', recipeId: 'private', leftoverOf: '2026-12-07', leftoverInstructions: 'x'.repeat(1601) },
    { type: 'leftoverInstructions', date: '2026-12-07', instructions: 'Wrong' },
  ]) {
    assert.throws(() => store.write('test', action))
    assert.deepEqual(store.read('test'), before)
  }
  const backup = structuredClone(before.state)
  backup.meals[0].leftoverInstructions = 'Wrong'
  assert.throws(() => store.write('test', { format: 'aan-tafel', version: 1, state: backup }, true))
  assert.deepEqual(store.read('test'), before)
  assert.equal(isAppPath('/admin/tags'), true)
})

test('leftovers move freely beyond initial day limit and survive edits and backup restore', t => {
 const { store, state } = setup(t)
 store.write('test', {type:'meal', date:'2026-12-08', recipeId:'private', leftoverOf:'2026-12-07', leftoverInstructions:'Warm rustig op.'})
 store.write('test', {type:'moveMeal', from:'2026-12-08', to:'2026-12-20', recipeId:'private', insert:true})
 store.write('test', {type:'leftoverInstructions', date:'2026-12-20', instructions:'Met wat water.'})
 assert.equal(state().meals.find(meal=>meal.date==='2026-12-20').leftoverOf,'2026-12-07')
 assert.equal(cookingPortions(state(),'2026-12-07'),2)
 store.write('test', {format:'aan-tafel',version:1,state:store.read('test').state},true)
 assert.equal(state().meals.find(meal=>meal.date==='2026-12-20').leftoverInstructions,'Met wat water.')
 assert.throws(()=>store.write('test',{type:'meal',date:'2026-12-21',recipeId:'private',leftoverOf:'2026-12-07'}))
})

test('moving the cooking day and inserting before occupied days preserve leftover source links', t => {
 const {store,state}=setup(t)
 store.write('test',{type:'meal',date:'2026-12-08',recipeId:'private',leftoverOf:'2026-12-07'})
 store.write('test',{type:'moveMeal',from:'2026-12-07',to:'2026-12-15',recipeId:'private'})
 assert.equal(state().meals.find(meal=>meal.date==='2026-12-08').leftoverOf,'2026-12-15')
 store.write('test',{type:'moveMeal',from:'2026-12-08',to:'2026-12-15',recipeId:'private',insert:true})
 assert.equal(state().meals.find(meal=>meal.date==='2026-12-15').leftoverOf,'2026-12-16')
 assert.equal(cookingPortions(state(),'2026-12-16'),2)
})
