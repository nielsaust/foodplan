import { ingredientById } from '../domain/catalog.ts'
import { nameKey } from '../domain/terms.ts'
import { InputError } from './store.mjs'

const fallback = 'Overige ingrediënten'
const own = (value, key) => Object.hasOwn(value ?? {}, key)
const label = value => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 80) throw new InputError('Vul een categorienaam van 1 tot 80 tekens in.')
  return value.trim()
}

export function createIngredientManagement(store) {
  const { db } = store
  db.exec(`CREATE TABLE IF NOT EXISTS ingredient_categories (name TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS ingredient_merges (source_id TEXT NOT NULL, group_id TEXT NOT NULL, target_id TEXT NOT NULL, PRIMARY KEY(source_id, group_id));`)
  const publicIngredients = () => ({ ...ingredientById, ...Object.fromEntries(store.publicTerms().ingredients.map(item => [item.id, item])) })
  const retiredIds = () => db.prepare("SELECT source_id FROM ingredient_merges WHERE group_id = ''").all().map(row => row.source_id)
  function categories() {
    const retired = new Set(retiredIds())
    const ingredients = Object.values(publicIngredients()).filter(item => !retired.has(item.id))
    const names = new Set([fallback, ...ingredients.map(item => item.group).filter(Boolean), ...db.prepare('SELECT name FROM ingredient_categories').all().map(row => row.name)])
    return [...names].sort((a, b) => a.localeCompare(b, 'nl')).map(name => ({ name,
      count: new Set(ingredients.filter(item => item.group === name).map(item => item.id)).size,
    }))
  }
  const putPublic = term => db.prepare("INSERT INTO public_terms VALUES (?, 'ingredient', ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data").run(term.id, JSON.stringify(term))
  function moveCategory(from, to) {
    const retired = new Set(retiredIds())
    for (const term of Object.values(publicIngredients())) {
      if (!retired.has(term.id) && term.group === from) putPublic({ ...term, group: to })
    }
  }
  function requireCategory(name) {
    if (name !== '' && !categories().some(item => item.name === name)) throw new InputError('Kies een bestaande categorie.')
  }
  function merge({ id, targetId, groupId }) {
    return store.transaction(() => {
      const available = publicIngredients()
      if (groupId !== undefined || typeof id !== 'string' || typeof targetId !== 'string' || id === targetId || !own(available, id) || !own(available, targetId) || retiredIds().some(key => key === id || key === targetId)) throw new InputError('Kies twee bestaande publieke ingrediënten.')
      db.prepare("DELETE FROM public_terms WHERE kind = 'ingredient' AND id = ?").run(id)
      db.prepare("INSERT INTO ingredient_merges VALUES (?, '', ?)").run(id, targetId)
      return { message: 'Publieke suggestie vervangen. Bestaande receptkopieën zijn behouden.' }
    })
  }
  return { categories, retiredIds, requireCategory, merge,
    saveCategory({ name, previous }) {
      return store.transaction(() => {
        name = label(name)
        if (previous !== undefined && (typeof previous !== 'string' || !categories().some(item => item.name === previous))) throw new InputError('Deze categorie bestaat niet meer.')
        if (previous === fallback && name !== fallback) throw new InputError('De opvangcategorie kan niet worden hernoemd.')
        if (categories().some(item => item.name !== previous && nameKey(item.name) === nameKey(name))) throw new InputError('Deze categorie bestaat al.')
        if (previous && previous !== name) { moveCategory(previous, name); db.prepare('DELETE FROM ingredient_categories WHERE name = ?').run(previous) }
        db.prepare('INSERT OR IGNORE INTO ingredient_categories VALUES (?)').run(name)
        return { message: 'Categorie opgeslagen.' }
      })
    },
    deleteCategory({ name, replacement }) {
      return store.transaction(() => {
        if (name === fallback) throw new InputError('De opvangcategorie kan niet worden verwijderd.')
        if (!categories().some(item => item.name === name) || !replacement || replacement === name) throw new InputError('Kies een andere categorie voor de ingrediënten.')
        requireCategory(replacement)
        moveCategory(name, replacement)
        db.prepare('DELETE FROM ingredient_categories WHERE name = ?').run(name)
        return { message: 'Categorie verwijderd en ingrediënten verplaatst.' }
      })
    },
  }
}
