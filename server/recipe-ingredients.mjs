import { embedTags } from './recipe-tags.mjs'
import { nameKey } from '../domain/terms.ts'
import { ingredientById } from '../domain/catalog.ts'

export function embedIngredients(recipe, available) {
  if (recipe.ingredients !== undefined) return recipe
  const ingredients = Object.fromEntries(Object.keys(recipe.amounts ?? {}).map(id => {
    const item = available[id]
    if (!item) throw new Error(`Migratie afgebroken: ingrediënt ${id} ontbreekt in recept ${recipe.id}.`)
    return [id, { ...item, translations: { ...item.translations, nl: { name: item.name } } }]
  }))
  return { ...recipe, ingredients }
}

export function migrateHouseholdIngredients(state, available, publicTags = []) {
  let dirty = false
  if (state.ingredientModelVersion !== 2) {
    const source = { ...available, ...state.customIngredients }
    const rewriteKey = value => {
      try {
        const key = JSON.parse(value)
        const item = source[key[0]]
        if (!item) return value
        key[0] = nameKey(item.name) + ':' + item.unit
        return JSON.stringify(key)
      } catch { return value }
    }
    state.checked = (state.checked ?? []).map(rewriteKey)
    state.purchased = (state.purchased ?? []).map(rewriteKey)
    state.ingredientModelVersion = 2
    dirty = true
  }
  for (const [id, recipe] of Object.entries(state.recipeEdits ?? {})) {
    const embedded = embedTags(embedIngredients(recipe, { ...available, ...state.customIngredients }), state.customTags, publicTags)
    if (embedded !== recipe) { state.recipeEdits[id] = embedded; dirty = true }
  }
  if (Object.hasOwn(state, 'customTags')) { delete state.customTags; dirty = true }
  if (Object.hasOwn(state, 'customIngredients')) { delete state.customIngredients; dirty = true }
  return dirty
}

// Runs inside the caller's transaction; rerunning is safe and preserves step IDs.
export function migrateRecipeIngredients(store) {
  const { db } = store
  const available = { ...ingredientById, ...Object.fromEntries(store.publicTerms().ingredients.map(item => [item.id, item])) }
  let changed = 0
  store.transaction(() => {
    for (const row of db.prepare('SELECT id, data FROM group_states').all()) {
      const state = JSON.parse(row.data)
      const dirty = migrateHouseholdIngredients(state, available, store.publicTerms().tags)
      if (dirty) { db.prepare('UPDATE group_states SET data = ?, revision = revision + 1 WHERE id = ?').run(JSON.stringify(state), row.id); changed++ }
    }
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'recipe_publications'").get()) {
      for (const row of db.prepare('SELECT id, recipe FROM recipe_publications').all()) {
        const recipe = JSON.parse(row.recipe)
        const embedded = embedTags(embedIngredients(recipe, { ...available, ...recipe.catalogSnapshot?.ingredients }), {}, store.publicTerms().tags)
        if (embedded !== recipe) { db.prepare('UPDATE recipe_publications SET recipe = ? WHERE id = ?').run(JSON.stringify(embedded), row.id); changed++ }
      }
    }
  })
  return changed
}
