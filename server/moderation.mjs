import { embedTags } from './recipe-tags.mjs'
import { embedIngredients, migrateRecipeIngredients } from './recipe-ingredients.mjs'
import { randomUUID } from 'node:crypto'
import { ingredientById, recipes } from '../domain/catalog.ts'
import { baseTags, nameKey, ingredientCode, tagIcons } from '../domain/terms.ts'
import { InputError, validateRecipe, validateTerm } from './store.mjs'
import { createIngredientManagement } from './ingredient-management.mjs'

export function createModeration(store) {
  const { db } = store
  db.exec(`
    CREATE TABLE IF NOT EXISTS public_recipe_edits (id TEXT PRIMARY KEY, recipe TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS recipe_publications (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL REFERENCES group_states(id),
      recipe_id TEXT NOT NULL,
      recipe TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'archived')),
      created INTEGER NOT NULL
    );
  `)
  const ingredientManagement = createIngredientManagement(store)
  function canonicalTags(recipe) {
    if (recipe.tagDetails || !recipe.tagIds) return recipe.tags
    const terms = new Map([...baseTags, ...store.publicTerms().tags].map(term => [term.id, term.name]))
    return recipe.tagIds.map((id, index) => terms.get(id) ?? recipe.tags[index])
  }
  db.exec('CREATE TABLE IF NOT EXISTS catalog_migrations (id TEXT PRIMARY KEY)')
  store.transaction(() => {
    if (!db.prepare("INSERT OR IGNORE INTO catalog_migrations VALUES ('starter-publications')").run().changes) return
    const insert = db.prepare("INSERT INTO recipe_publications VALUES (?, ?, ?, ?, 'approved', ?)")
    const edit = db.prepare('SELECT recipe FROM public_recipe_edits WHERE id = ?')
    for (const recipe of recipes) {
      insert.run(recipe.id, store.legacyGroupId, recipe.id, edit.get(recipe.id)?.recipe ?? JSON.stringify(recipe), 0)
    }
    db.exec('DELETE FROM public_recipe_edits')
  })

  migrateRecipeIngredients(store)

  function fromRow(row) {
    const { catalogSnapshot, ...recipe } = JSON.parse(row.recipe)
    return { ...recipe, tags: canonicalTags(recipe) }
  }
  const publicRecipes = () => db.prepare("SELECT recipe FROM recipe_publications WHERE status = 'approved' ORDER BY created DESC").all().map(fromRow)
  store.setCatalog(state => {
    const planned = new Set(Array.isArray(state.meals) ? state.meals.map(meal => meal?.recipeId) : [])
    const archived = db.prepare("SELECT id, recipe FROM recipe_publications WHERE status = 'archived'").all().filter(row => planned.has(row.id))
    return { ...state,
      publicRecipes: Object.fromEntries([...publicRecipes(), ...archived.map(fromRow)].map(recipe => [recipe.id, recipe])),
      archivedRecipeIds: archived.map(row => row.id),
      publicIngredients: Object.fromEntries(store.publicTerms().ingredients.map(item => [item.id, item])),
      retiredIngredientIds: ingredientManagement.retiredIds(),
    }
  })
  function codeTaken(code, id) {
    if ((code !== id && Object.hasOwn(ingredientById, code)) || /^ingredient-[a-f0-9]{32}$/.test(code)) return true
    return !!db.prepare(`
      SELECT 1 FROM public_terms WHERE kind = 'ingredient' AND id <> ? AND json_extract(data, '$.code') = ?
      UNION ALL
      SELECT 1 FROM group_states g, json_each(g.data, '$.customIngredients') i
      WHERE i.key <> ? AND json_extract(i.value, '$.code') = ?
      LIMIT 1
    `).get(id, code, id, code)
  }

  return {
    ingredientManagement,
    saveTagIcons({ icons }) {
      if (!Array.isArray(icons) || !icons.every(icon => tagIcons.includes(icon)) || new Set(icons).size !== icons.length) throw new InputError('Ongeldige iconen.')
      db.prepare("INSERT INTO catalog_settings VALUES ('tag-icons', ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data").run(JSON.stringify(icons))
      return { message: 'Beschikbare iconen opgeslagen.' }
    },
    deleteTag({ id }) {
      if (typeof id !== 'string' || (!baseTags.some(tag => tag.id === id) && !store.publicTerms().tags.some(tag => tag.id === id))) throw new InputError('Kenmerk bestaat niet.')
      store.transaction(() => {
        db.prepare("DELETE FROM public_terms WHERE id = ? AND kind = 'tag'").run(id)
        db.prepare('INSERT OR IGNORE INTO public_tag_hidden VALUES (?)').run(id)
      })
      return { message: 'Publiek kenmerk verwijderd. Receptkopieën zijn behouden.' }
    },
    saveTag(body) {
      if (body.icon && !store.publicTerms().iconOptions.includes(body.icon)) throw new InputError('Dit icoon is niet beschikbaar.')
      const builtin = baseTags.find(tag => tag.id === body.id)
      const id = body.id || 'tag-' + randomUUID().replaceAll('-', '')
      const candidate = { ...body, id: builtin ? 'tag-' + '0'.repeat(32) : id }
      const term = { ...validateTerm(candidate, 'tag'), id }
      if (body.id && !builtin && !db.prepare("SELECT 1 FROM public_terms WHERE id = ? AND kind = 'tag'").get(id)) throw new InputError('Kenmerk bestaat niet.')
      db.prepare("INSERT INTO public_terms VALUES (?, 'tag', ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data").run(id, JSON.stringify(term))
      return { message: 'Publiek kenmerk opgeslagen.' }
    },
    assignCategory({ ingredients, group }) {
      if (!Array.isArray(ingredients) || !ingredients.length || ingredients.length > 100 || ingredients.some(item => !item || typeof item.id !== 'string' || (item.groupId !== undefined && typeof item.groupId !== 'string'))) throw new InputError('Selecteer één tot honderd ingrediënten.')
      ingredientManagement.requireCategory(group)
      return store.transaction(() => {
        const publicIngredients = { ...ingredientById, ...Object.fromEntries(store.publicTerms().ingredients.map(term => [term.id, term])) }
        for (const item of ingredients) {
          const previous = publicIngredients[item.id] ?? (item.groupId && store.read(item.groupId)?.state.customIngredients?.[item.id])
          if (!previous) throw new InputError('Een geselecteerd ingrediënt bestaat niet meer.')
          this.editIngredient({ id: item.id, groupId: item.groupId, name: previous.name, code: previous.code ?? '', group })
        }
        return { message: ingredients.length + ' ingrediënten toegewezen aan ' + group + '.' }
      })
    },
    publicRecipes,
    async suggestIngredientCode(name, id, reserved = []) {
      if (typeof name !== 'string' || !name.trim() || name.length > 80 || typeof id !== 'string') {
        throw new InputError('Vul eerst een ingrediëntnaam in.')
      }
      if (!Array.isArray(reserved) || reserved.length > 100 || reserved.some(code => typeof code !== 'string' || code.length > 64)) throw new InputError('Ongeldige selectie.')
      const url = new URL('https://api.mymemory.translated.net/get')
      url.search = new URLSearchParams({ q: name.trim(), langpair: 'nl|en' })
      let base
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'error' })
        const result = await response.json()
        const translated = result.responseData?.translatedText
        if (response.ok && Number(result.responseStatus) === 200 && typeof translated === 'string') base = ingredientCode(translated)
      } catch { /* The administrator can enter a code manually. */ }
      if (!base) throw new InputError('Vertalen lukt nu niet. Vul zelf een Engelse code in.')
      let code = base
      for (let suffix = 2; codeTaken(code, id) || reserved.includes(code); suffix++) code = base + '-' + suffix
      return { code }
    },
    createIngredient(body) {
      const term = validateTerm({ ...body, id: 'ingredient-' + randomUUID().replaceAll('-', '') }, 'ingredient')
      ingredientManagement.requireCategory(term.group)
      if (Object.values({ ...ingredientById, ...Object.fromEntries(store.publicTerms().ingredients.map(item => [item.id, item])) }).some(item => nameKey(item.name) === nameKey(term.name))) throw new InputError('Dit publieke ingrediënt bestaat al.')
      db.prepare("INSERT INTO public_terms VALUES (?, 'ingredient', ?)").run(term.id, JSON.stringify(term))
      return { message: 'Publiek ingrediënt toegevoegd.' }
    },
    editIngredient({ groupId, id, name, code, group, unit, units }) {
      store.transaction(() => {
        if (ingredientManagement.retiredIds().includes(id)) throw new InputError('Dit ingrediënt is inmiddels samengevoegd. Herlaad het ingrediëntenbeheer.')
        const published = db.prepare("SELECT data FROM public_terms WHERE id = ? AND kind = 'ingredient'").get(id)
        const builtin = Object.hasOwn(ingredientById, id) ? ingredientById[id] : undefined
        const previous = published ? JSON.parse(published.data) : builtin
        if (!previous) throw new InputError('Dit ingrediënt bestaat niet meer.')
        if (typeof code !== 'string' || (code && codeTaken(code, id))) throw new InputError('Deze ingrediëntcode is al bezet of ongeldig.')
        const term = validateTerm({ ...previous, name, code: code || undefined, ...(unit === undefined ? {} : { unit, units: units ?? [unit] }), ...(units === undefined ? {} : { units }), ...(group === undefined ? {} : { group }) }, 'ingredient', true)
        ingredientManagement.requireCategory(term.group)
        db.prepare("INSERT INTO public_terms VALUES (?, 'ingredient', ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data").run(id, JSON.stringify(term))
      })
    },
    editPublic(recipe, additions = {}) {
      return store.transaction(() => {
      if (!recipe?.ingredients && ingredientManagement.retiredIds().some(id => Object.hasOwn(recipe?.amounts ?? {}, id))) throw new InputError('Een ingrediënt is inmiddels samengevoegd. Herlaad het recept en kies het bestaande ingrediënt.')
      const localTags = Object.fromEntries([...baseTags, ...store.publicTerms().tags, ...(recipe.tagDetails ?? [])].map(tag => [tag.id, tag]))
      for (const entry of additions.tags ?? []) {
        const tag = validateTerm(entry, 'tag')
        localTags[tag.id] = { ...tag, icon: undefined }
      }
      if (recipe.tagIds) {
        if (!recipe.tagIds.every(id => Object.hasOwn(localTags, id))) throw new InputError('Onbekend kenmerk.')
        recipe = embedTags({ ...recipe, tagDetails: undefined, tags: recipe.tagIds.map(id => localTags[id].name) }, localTags, store.publicTerms().tags)
      }
      for (const [kind, entries] of [['ingredient', recipe.ingredients ? [] : additions.ingredients ?? []]]) {
        if (!Array.isArray(entries) || entries.length > 200) throw new InputError('Ongeldige ingrediënten of kenmerken.')
        for (const entry of entries) {
          const term = validateTerm(entry, kind)
          if (kind === 'ingredient' ? !Object.hasOwn(recipe.amounts ?? {}, term.id) : !recipe.tagIds?.includes(term.id)) throw new InputError('Een nieuwe term wordt niet gebruikt in het recept.')
          if (db.prepare('SELECT 1 FROM public_terms WHERE id = ?').get(term.id)) throw new InputError('Deze term bestaat al. Kies de bestaande term.')
          db.prepare('INSERT INTO public_terms VALUES (?, ?, ?)').run(term.id, kind, JSON.stringify(term))
        }
      }
      const terms = store.publicTerms()
      const ingredients = { ...ingredientById, ...Object.fromEntries(terms.ingredients.map(term => [term.id, term])) }
      const tags = Object.fromEntries([...baseTags, ...terms.tags].map(term => [term.id, term]))
      validateRecipe(recipe, ingredients, tags)
      const { id, title, subtitle, cuisine, description, minutes, minimumServings, theme, image, imageAi, tagIds, tagDetails, ingredients: embeddedIngredients, ingredientChoices, amounts, steps, translations, source, nutrition } = recipe
      const labels = tagIds ? tagIds.map(key => tags[key].name) : recipe.tags
      if (!recipe.tagDetails && labels.some(name => !Object.values(tags).some(tag => nameKey(tag.name) === nameKey(name)))) {
        throw new InputError('Gebruik alleen publieke kenmerken.')
      }
      const data = JSON.stringify({ id, title, subtitle, cuisine, description, minutes, minimumServings, theme, image, imageAi, tagIds, tagDetails, ingredients: embeddedIngredients ?? embedIngredients(recipe, ingredients).ingredients, ingredientChoices, amounts, steps, translations, source, nutrition, tags: labels })
      if (!db.prepare("UPDATE recipe_publications SET recipe = ? WHERE id = ? AND status = 'approved'").run(data, id).changes) {
        throw new InputError('Dit recept is niet meer publiek.')
      }
      return { recipe: JSON.parse(data), terms: store.publicTerms() }
      })
    },
    exportCatalog(ids) {
      if (!Array.isArray(ids) || !ids.length || ids.length > 500) throw new InputError('Selecteer publieke recepten.')
      const selected = publicRecipes().filter(recipe => ids.includes(recipe.id))
      if (selected.length !== new Set(ids).size) throw new InputError('Een geselecteerd recept is niet meer publiek.')
      const terms = store.publicTerms()
      return { format: 'aan-tafel-public-catalog', version: 1, recipes: selected, terms: {
        ingredients: [],
        tags: terms.tags.filter(term => selected.some(recipe => recipe.tagIds?.includes(term.id))),
      } }
    },
    importCatalog(groupId, bundle, ids) {
      if (bundle?.format !== 'aan-tafel-public-catalog' || bundle.version !== 1 ||
          !Array.isArray(bundle.recipes) || bundle.recipes.length > 500 ||
          !Array.isArray(bundle.terms?.ingredients) || !Array.isArray(bundle.terms?.tags) ||
          !Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some(id => typeof id !== 'string')) {
        throw new InputError('Kies een geldig catalogusbestand en selecteer recepten.')
      }
      const selected = bundle.recipes.filter(recipe => ids.includes(recipe?.id))
      if (selected.length !== new Set(ids).size || new Set(selected.map(recipe => recipe.id)).size !== selected.length) {
        throw new InputError('Ongeldige receptselectie.')
      }
      return store.transaction(() => {
        const known = db.prepare('SELECT 1 FROM recipe_publications WHERE id = ?')
        const additions = selected.filter(recipe => !known.get(recipe.id))
        const terms = store.publicTerms()
        const ingredients = { ...ingredientById, ...Object.fromEntries(terms.ingredients.map(term => [term.id, term])) }
        const tags = Object.fromEntries([...baseTags, ...terms.tags].map(term => [term.id, term]))
        const insertTerm = db.prepare('INSERT INTO public_terms VALUES (?, ?, ?)')
        for (const [kind, entries, target] of [['ingredient', bundle.terms.ingredients, ingredients], ['tag', bundle.terms.tags, tags]]) {
          for (const entry of entries) {
            if (!entry || !additions.some(recipe => kind === 'ingredient'
              ? Object.hasOwn(recipe.amounts ?? {}, entry.id)
              : Array.isArray(recipe.tagIds) && recipe.tagIds.includes(entry.id))) continue
            const term = validateTerm(entry, kind, true)
            const builtin = kind === 'ingredient' && Object.hasOwn(ingredientById, term.id)
            if (builtin && terms.ingredients.some(item => item.id === term.id)) continue
            if (!builtin && Object.hasOwn(target, term.id)) {
              if (target[term.id].unit !== term.unit || target[term.id].name !== term.name) throw new InputError('Een term botst met de bestaande catalogus.')
              continue
            }
            if (builtin && term.code && codeTaken(term.code, term.id)) throw new InputError('Deze ingrediëntcode is al bezet.')
            if (kind !== 'ingredient') insertTerm.run(term.id, kind, JSON.stringify(term))
            target[term.id] = term
          }
        }
        const insert = db.prepare("INSERT INTO recipe_publications VALUES (?, ?, ?, ?, 'approved', ?)")
        for (const recipe of additions) {
          if (!recipe.ingredients && ingredientManagement.retiredIds().some(id => Object.hasOwn(recipe.amounts ?? {}, id))) throw new InputError('Deze catalogus bevat een samengevoegd ingrediënt. Werk eerst de broncatalogus bij.')
          validateRecipe(recipe, ingredients, tags)
          const { id, title, subtitle, cuisine, description, minutes, minimumServings, theme, image, imageAi, tagIds, tagDetails, ingredients: embeddedIngredients, ingredientChoices, amounts, steps, translations, source, nutrition } = recipe
          const labels = tagIds ? tagIds.map(key => tags[key].name) : recipe.tags
          insert.run(id, groupId, id, JSON.stringify({ id, title, subtitle, cuisine, description, minutes, minimumServings, theme, image, imageAi, tagIds, tagDetails, ingredients: embeddedIngredients ?? embedIngredients(recipe, ingredients).ingredients, ingredientChoices, amounts, steps, translations, source, nutrition, tags: labels }), Date.now())
        }
        return { message: additions.length + ' geïmporteerd, ' + (selected.length - additions.length) + ' overgeslagen (al aanwezig).' }
      })
    },
    pendingTerms() { return [] },
    publishTerm() { throw new InputError('Privékenmerken horen bij het recept. Maak publieke kenmerken aan in beheer.') },
    copy(groupId, { id, copyId }) {
      const row = typeof id === 'string' && db.prepare("SELECT recipe, status FROM recipe_publications WHERE id = ? AND status IN ('approved', 'archived')").get(id)
      const planned = store.read(groupId).state.meals.some(meal => meal.recipeId === id)
      const recipe = row && (row.status === 'approved' || planned) ? fromRow(row) : undefined
      if (!recipe || typeof copyId !== 'string' || !/^[a-f0-9]{32}$/.test(copyId)) {
        throw new InputError('Dit publieke recept is niet beschikbaar.')
      }
      const { state } = store.read(groupId)
      if (!Object.hasOwn(state.recipeEdits ?? {}, copyId)) {
        store.write(groupId, { type: 'saveRecipe', recipe: { ...recipe, id: copyId } })
      }
    },
    submit(groupId, id) {
      const { state } = store.read(groupId)
      if (typeof id !== 'string' || !Object.hasOwn(state.recipeEdits ?? {}, id)) {
        throw new InputError('Kies een privérecept uit je groep.')
      }
      const pending = db.prepare("SELECT 1 FROM recipe_publications WHERE group_id = ? AND recipe_id = ? AND status = 'pending'")
      if (pending.get(groupId, id)) throw new InputError('Dit recept wacht al op beoordeling.')
      const publicationId = randomUUID()
      const recipe = state.recipeEdits[id]
      const catalogSnapshot = {
        ingredients: Object.fromEntries(Object.keys(recipe.amounts).filter(key => Object.hasOwn(state.customIngredients ?? {}, key))
          .map(key => [key, state.customIngredients[key]])),
      }
      db.prepare("INSERT INTO recipe_publications VALUES (?, ?, ?, ?, 'pending', ?)")
        .run(publicationId, groupId, id, JSON.stringify({ ...recipe, id: publicationId, catalogSnapshot }), Date.now())
    },
    list() {
      return db.prepare(`
        SELECT p.id, p.status, NULLIF(p.created, 0) AS created, json_extract(p.recipe, '$.title') AS title,
               json_extract(g.data, '$.household.name') AS groupName
        FROM recipe_publications p JOIN group_states g ON g.id = p.group_id
        ORDER BY p.status = 'pending' DESC, p.created DESC
      `).all()
    },
    review(id) {
      const row = db.prepare('SELECT recipe FROM recipe_publications WHERE id = ?').get(id)
      if (!row) throw new InputError('Publicatie bestaat niet.')
      const { catalogSnapshot, ...recipe } = JSON.parse(row.recipe)
      return { recipe: { ...recipe, tags: canonicalTags(recipe) }, ingredients: { ...ingredientById, ...Object.fromEntries(store.publicTerms().ingredients.map(term => [term.id, term])), ...catalogSnapshot?.ingredients, ...recipe.ingredients } }
    },
    bulkDecide(ids, status) {
      if (!Array.isArray(ids) || !ids.length || ids.length > 200 || new Set(ids).size !== ids.length) throw new InputError('Selecteer één tot 200 recepten.')
      store.transaction(() => {
        for (const id of ids) this.decide({ id, status })
      })
    },
    decide({ id, status }) {
      if (typeof id !== 'string') throw new InputError('Kies een publicatie.')
      if (status === 'approved') {
        const { recipe, ingredients } = this.review(id)
        const custom = store.publicTerms()
        const publicIngredients = { ...ingredientById, ...Object.fromEntries(custom.ingredients.map(term => [term.id, term])) }
        const publicTags = [...baseTags, ...custom.tags]
        const missingIngredients = !recipe.ingredients && Object.keys(recipe.amounts).some(key =>
          !Object.hasOwn(publicIngredients, key) || ingredients[key]?.unit !== publicIngredients[key].unit)
        const missingTags = recipe.tagIds
          ? recipe.tagIds.some(key => !publicTags.some(tag => tag.id === key))
          : recipe.tags.some(name => !publicTags.some(tag => nameKey(tag.name) === nameKey(name)))
        if (missingIngredients) {
          throw new InputError('Publiceer eerst de privé-ingrediënten en kenmerken van dit recept. Koppel oude kenmerken zo nodig opnieuw in de recepteditor.')
        }
      }
      if (status === 'deleted') {
        if (!db.prepare('DELETE FROM recipe_publications WHERE id = ?').run(id).changes) throw new InputError('Dit recept bestaat niet meer.')
        const update = db.prepare('UPDATE group_states SET data = ?, revision = revision + 1 WHERE id = ?')
        for (const group of db.prepare('SELECT id, data FROM group_states').all()) {
          const state = JSON.parse(group.data)
          if (Object.hasOwn(state.recipeEdits ?? {}, id) || !state.meals.some(meal => meal.recipeId === id)) continue
          state.meals = state.meals.filter(meal => meal.recipeId !== id)
          update.run(JSON.stringify(state), group.id)
        }
        return
      }
      const before = { approved: 'pending', restored: 'archived', rejected: 'pending', archived: 'approved' }[status]
      if (!['approved', 'restored', 'rejected', 'archived'].includes(status) || !db.prepare(
        'UPDATE recipe_publications SET status = ? WHERE id = ? AND status = ?',
      ).run(status === 'restored' ? 'approved' : status, id, before).changes) throw new InputError('De publicatiestatus is inmiddels gewijzigd.')
    },
  }
}
