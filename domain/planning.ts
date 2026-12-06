import type { Ingredient, Recipe } from './catalog.ts'
import { ingredientById, recipeById } from './catalog.ts'
import type { Terms, Tag } from './terms.ts'
import { nameKey } from './terms.ts'
import { convertQuantity } from './units.ts'
import type { UnitSystem } from './units.ts'

export type Person = { id: string; name: string; factor: number }
export type Meal = { date: string; recipeId: string; text?: string; leftoverOf?: string; leftoverInstructions?: string; ingredientSelections?: Record<string, string> }
export type Extra = { id: string; name: string; checked: boolean }
export type RecipeRating = { total: number; count: number; household: Record<string, number> }
export type State = {
  ingredientModelVersion?: 2
  recipeRatings?: { public: Record<string, RecipeRating>; private: Record<string, RecipeRating> }
  household: { id: string; name: string }
  includeStarterRecipes?: boolean
  linkedPeople?: string[]
  ownerPeople?: string[]
  customIngredients?: Record<string, Ingredient>
  customTags?: Record<string, Tag>
  publicRecipes?: Record<string, Recipe>
  archivedRecipeIds?: string[]
  retiredIngredientIds?: string[]
  publicIngredients?: Record<string, Ingredient>
  recipeEdits?: Record<string, Recipe>
  people: Person[]
  meals: Meal[]
  attendance: Record<string, string[]>
  checked: string[]
  purchased?: string[]
  extras: Extra[]
}
export const householdRecipes = (state: State) => ({ ...(state.publicRecipes ?? (state.includeStarterRecipes === false ? {} : recipeById)), ...state.recipeEdits })

export const canScheduleRecipe = (state: State, id: string) =>
  Object.hasOwn(householdRecipes(state), id) && (!state.archivedRecipeIds?.includes(id) || Object.hasOwn(state.recipeEdits ?? {}, id))

export const householdIngredients = (state: State) => Object.fromEntries(Object.entries({ ...ingredientById, ...state.publicIngredients, ...state.customIngredients })
  .filter(([id]) => !state.retiredIngredientIds?.includes(id)))

export const recipeIngredients = (recipe: Recipe, fallback: Record<string, Ingredient> = ingredientById) => recipe.ingredients ?? fallback
export const ingredientOptions = (recipe: Recipe): [string, string[]][] => {
  const choices = recipe.ingredientChoices ?? {}
  const grouped = new Set(Object.values(choices).flat())
  return Object.keys(recipe.amounts).flatMap(id => choices[id] ? [[id, choices[id]] as [string, string[]]] : grouped.has(id) ? [] : [[id, [id]] as [string, string[]]])
}

export type Action =
  | { type: 'leftoverInstructions'; date: string; instructions: string }
  | { type: 'ingredientSelections'; date: string; selections: Record<string, string> }
  | { type: 'rateRecipe'; recipeId: string; privateRecipe: boolean; score: number }
  | { type: 'renameHousehold'; name: string }
  | { type: 'clearDatabase' }
  | { type: 'copyPublicRecipe'; id: string; copyId: string }
  | { type: 'deleteRecipe'; id: string }
  | { type: 'saveRecipe'; recipe: Recipe; terms?: Terms }
  | { type: 'moveMeal'; from: string; to: string; recipeId: string; text?: string; insert?: boolean }
  | { type: 'person'; id: string; name: string; factor: number }
  | { type: 'removePerson'; id: string }
  | { type: 'meal'; date: string; recipeId: string | null; text?: string; leftoverOf?: string; leftoverInstructions?: string; ingredientSelections?: Record<string, string> }
  | { type: 'copyWeek'; from: string }
  | { type: 'attendance'; date: string; id: string; present: boolean }
  | { type: 'checkAll'; start: string; days: number; checked?: boolean }
  | { type: 'removeChecked'; start: string; days: number }
  | { type: 'check'; key: string; checked: boolean; start: string; days: number }
  | { type: 'extra'; id: string; name: string }
  | { type: 'checkExtra'; id: string; checked: boolean }
  | { type: 'removeExtra'; id: string }

const zone = 'Europe/Amsterdam'
export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(new Date())
const utcDate = (date: string) => new Date(date + 'T12:00:00Z')
export function addDays(date: string, days: number) {
  const value = utcDate(date)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}
export const weekStart = (date: string) => addDays(date, -((utcDate(date).getUTCDay() + 6) % 7))
export const datesFrom = (date: string, days: number) => Array.from({ length: days }, (_, i) => addDays(date, i))
export const formatDate = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('nl-NL', { ...options, timeZone: 'UTC' }).format(utcDate(date))

export const diners = (state: State, date: string) =>
  state.people.filter(person => (state.attendance[date] ?? state.people.map(item => item.id)).includes(person.id))

export const portions = (people: Person[]) => people.reduce((total, person) => total + person.factor, 0)
const quantity = new Intl.NumberFormat('nl-NL', { maximumFractionDigits: 2 })
export function cookingQuantity(value: number, unit: string) {
  const step = unit === 'teen' ? 1 : unit === 'tl' || unit === 'st.' ? 0.5 : 0
  return step && value > 0 ? Math.max(step, Math.ceil(value / step - 1e-9) * step) : value
}

export function ingredientAmount(value: number | null, unit: string, system: UnitSystem = 'metric', fraction = 1) {
  if (!unit || value === null) return 'naar smaak'
  const converted = convertQuantity(value, unit, system)
  const rounded = converted.unit === unit ? cookingQuantity(value, unit) : converted.value
  return amount(rounded * fraction, converted.unit)
}
export const amount = (value: number, unit: string) => quantity.format(value) + ' ' + unit

export const purchaseKey = (id: string, date: string, quantity: number | null) => JSON.stringify([id, date, quantity])

// Ingredient amounts remain per serving; round only the combined demand for a cooking day.
export function recipePortions(recipe: Recipe, requested: number) {
  const minimum = recipe.minimumServings ?? 1
  return minimum > 1 && requested > 0 ? Math.ceil(requested / minimum - 1e-9) * minimum : requested
}

export const requestedPortions = (state: State, date: string) => portions(diners(state, date)) +
  state.meals.filter(meal => meal.leftoverOf === date).reduce((sum, meal) => sum + portions(diners(state, meal.date)), 0)

export function cookingPortions(state: State, date: string) {
  const requested = requestedPortions(state, date)
  const meal = state.meals.find(meal => meal.date === date)
  const recipe = meal && householdRecipes(state)[meal.recipeId]
  return recipe && !meal.leftoverOf ? recipePortions(recipe, requested) : requested
}

type ShoppingIngredient = Ingredient & { alternatives?: { name: string; value: number | null; unit: string }[] }
export function shoppingIngredientName(item: ShoppingIngredient, system: UnitSystem = 'metric', includeQuantity = true) {
  return item.alternatives?.map(option => (includeQuantity ? ingredientAmount(option.value, option.unit, system) + ' ' : '') + option.name).join(' of ') ?? item.name
}

export function shoppingItems(state: State, start: string, days: number) {
  const catalog = householdRecipes(state)
  const fallback = householdIngredients(state)
  const purchased = new Set(state.purchased)
  const totals = new Map<string, { ingredient: ShoppingIngredient; total: number | null; uses: [string, number | null][] }>()
  for (const date of datesFrom(start, days)) {
    const meal = state.meals.find(item => item.date === date)
    const scale = cookingPortions(state, date)
    if (!meal || meal.leftoverOf || !scale || !catalog[meal.recipeId]) continue
    const recipe = catalog[meal.recipeId]
    const ingredients = recipeIngredients(recipe, fallback)
    for (const [choice, options] of ingredientOptions(recipe)) {
      const selected = meal.ingredientSelections?.[choice]
      const ids = selected && options.includes(selected) ? [selected] : options
      const unresolved = ids.length > 1
      const item = ingredients[ids[0]]
      if (!item || (!unresolved && !item.group)) continue
      const base = recipe.amounts[ids[0]]
      const value = unresolved || !item.unit || base === null ? null : base * scale
      const id = unresolved ? 'choice:' + recipe.id + ':' + choice + ':' + date : nameKey(item.name) + ':' + item.unit
      const ingredient: ShoppingIngredient = unresolved ? { id, alternatives: ids.map(id => ({ name: ingredients[id].name, value: recipe.amounts[id] === null ? null : recipe.amounts[id]! * scale, unit: ingredients[id].unit })), name: ids.map(id => ingredientAmount(recipe.amounts[id] === null ? null : recipe.amounts[id]! * scale, ingredients[id].unit) + ' ' + ingredients[id].name).join(' of '), unit: '', group: item.group || 'Overige ingrediënten' } : { ...item, id }
      if (purchased.has(purchaseKey(id, date, value))) continue
      const entry = totals.get(id) ?? { ingredient, total: 0, uses: [] }
      entry.total = value === null || entry.total === null ? null : entry.total + value
      entry.uses.push([date, value])
      totals.set(id, entry)
    }
  }
  return [...totals].map(([id, entry]) => {
    const key = JSON.stringify([id, entry.uses])
    return { ...entry.ingredient, total: entry.total, uses: entry.uses, key, checked: state.checked.includes(key) }
  }).sort((a, b) => a.name.localeCompare(b.name, 'nl'))
}
