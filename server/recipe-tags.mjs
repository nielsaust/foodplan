import { baseTags } from '../domain/terms.ts'
export function embedTags(recipe, customTags = {}, publicTags = []) {
  if (recipe.tagDetails) return recipe
  const catalog = Object.fromEntries([...baseTags, ...publicTags].map(tag => [tag.id, tag]))
  const details = recipe.tags.map((name, index) => {
    const id = recipe.tagIds?.[index]
    const published = id ? catalog[id] : Object.values(catalog).find(tag => tag.name === name)
    const item = published ?? customTags[id]
    return { id: id ?? 'local-' + index, name: item?.name ?? name, icon: published?.icon, allergy: item?.allergy ?? false, translations: { ...item?.translations, nl: { name: item?.name ?? name } } }
  })
  return { ...recipe, tags: details.map(tag => tag.name), tagIds: undefined, tagDetails: details }
}
