import test from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from './store.mjs'
import { createAuth } from './auth.mjs'
import { recipes } from '../domain/catalog.ts'
import { migrateRecipeIngredients } from './recipe-ingredients.mjs'

test('private labels migrate into recipes and no longer require approval', t => {
 const store = openStore(':memory:'); t.after(() => store.db.close())
 const { moderation } = createAuth(store, async () => {})
 const state = store.read(store.legacyGroupId).state
 const id = 'tag-' + 'a'.repeat(32)
 state.customTags = { [id]: { id, name:'Meal prep' } }
 state.recipeEdits = { private: { ...recipes[0], id:'private', tags:['Meal prep'], tagIds:[id] } }
 store.db.prepare('UPDATE group_states SET data = ? WHERE id = ?').run(JSON.stringify(state), store.legacyGroupId)
 migrateRecipeIngredients(store)
 const migrated = store.read(store.legacyGroupId).state
 assert.equal(migrated.customTags, undefined)
 assert.equal(migrated.recipeEdits.private.tagDetails[0].name, 'Meal prep')
 assert.equal(migrated.recipeEdits.private.tagDetails[0].icon, undefined)
 assert.equal(migrateRecipeIngredients(store), 0)
 moderation.submit(store.legacyGroupId, 'private')
 moderation.decide({ id:moderation.list().find(row => row.status === 'pending').id, status:'approved' })
 assert.deepEqual(moderation.pendingTerms(), [])
})

test('public labels support Dutch localization and allowlisted icons and are copied into recipes', t => {
 const store = openStore(':memory:'); t.after(() => store.db.close())
 const auth = createAuth(store, async () => {})
 auth.moderation.saveTag({ name:'Zonder melk', icon:'milk-off' })
 const tag = store.publicTerms().tags[0]
 assert.equal(tag.translations.nl.name, 'Zonder melk')
 assert.throws(() => auth.moderation.saveTag({ name:'Fout', icon:'../../bad' }))
 store.write(store.legacyGroupId, { type:'saveRecipe', recipe:{ ...recipes[0], id:'private', tags:[tag.name], tagIds:[tag.id] } })
 auth.moderation.saveTag({ ...tag, name:'Melkvrij', icon:'leaf' })
 const recipe = store.read(store.legacyGroupId).state.recipeEdits.private
 assert.equal(recipe.tagDetails[0].name, 'Zonder melk')
 assert.equal(recipe.tagDetails[0].icon, 'milk-off')
 store.write(store.legacyGroupId, { format:'aan-tafel', version:1, state:store.read(store.legacyGroupId).state }, true)
 assert.equal(store.read(store.legacyGroupId).state.recipeEdits.private.tagDetails[0].icon, 'milk-off')
})

test('public recipe edits retain local labels without publishing them as suggestions', t => {
 const store = openStore(':memory:'); t.after(() => store.db.close())
 const { moderation } = createAuth(store, async () => {})
 const recipe = moderation.publicRecipes()[0]
 const id = 'tag-' + 'b'.repeat(32)
 const edited = { ...recipe, tagIds:[id], tags:['Alleen dit recept'] }
 moderation.editPublic(edited, { tags:[{ id, name:'Alleen dit recept' }] })
 assert.equal(store.publicTerms().tags.length, 0)
 assert.equal(moderation.review(recipe.id).recipe.tagDetails[0].name, 'Alleen dit recept')
})

test('removing public examples and available icons preserves existing recipe copies', t => {
 const store = openStore(':memory:'); t.after(() => store.db.close())
 const { moderation } = createAuth(store, async () => {})
 moderation.saveTag({name:'Vis',icon:'fish',allergy:true})
 const tag=store.publicTerms().tags[0]
 store.write(store.legacyGroupId,{type:'saveRecipe',recipe:{...recipes[0],id:'copy',tags:[tag.name],tagIds:[tag.id]}})
 moderation.saveTagIcons({icons:['leaf']})
 assert.throws(()=>moderation.saveTag({name:'Nieuw',icon:'fish'}))
 moderation.deleteTag({id:tag.id})
 moderation.deleteTag({id:'tag-glutenvrij'})
 assert.ok(store.publicTerms().retiredTagIds.includes('tag-glutenvrij'))
 assert.equal(store.publicTerms().tags.length,0)
 const copy=store.read(store.legacyGroupId).state.recipeEdits.copy
 assert.equal(copy.tagDetails[0].icon,'fish')
 assert.equal(copy.tagDetails[0].allergy,true)
 assert.throws(()=>moderation.saveTag({name:'Fout',allergy:'yes'}))
})
