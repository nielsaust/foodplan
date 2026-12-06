import { ingredients, recipes, allergyTags } from './catalog.ts'
import type { Ingredient } from './catalog.ts'

export type Localized<T> = Partial<Record<string, Partial<T>>>
export type Tag = { id: string; name: string; icon?: string; allergy?: boolean; translations?: Localized<{ name: string }> }

export const baseTags: Tag[] = [...new Set([...recipes.flatMap(recipe => recipe.tags), ...allergyTags])]
  .map(name => ({ id: 'tag-' + name.toLowerCase(), name, allergy: allergyTags.some(tag => tag === name), translations: { nl: { name } } }))

export const emptyTerms: Terms = { ingredients: [], tags: [] }
export type Terms = { iconOptions?: string[]; retiredTagIds?: string[]; ingredients: Ingredient[]; tags: Tag[] }
export const publicBaseTerms = { ingredients, tags: baseTags }

export function nameKey(value: string) {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('nl').trim().replace(/\s+/g, ' ')
}

export function ingredientCode(name: string) {
  return nameKey(name).replace(/[^a-z0-9]+/g, '-').slice(0, 48).replace(/^-+|-+$/g, '')
}

export const tagIcons = ['wheat-off', 'milk-off', 'nut-off', 'fish-off', 'egg-off', 'bean-off', 'vegan', 'leaf', 'tag', 'fish', 'milk', 'wheat', 'nut', 'egg', 'bean', 'shell', 'shrimp']
