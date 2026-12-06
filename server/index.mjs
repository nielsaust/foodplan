import { isAppPath } from '../domain/navigation.ts'
import { createServer } from 'node:http'
import { createReadStream, statSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import { ingredientById } from '../domain/catalog.ts'
import { unitChoices } from '../domain/units.ts'
import { today } from '../domain/planning.ts'
import { receiveDeployWebhook } from './deploy-webhook.mjs'
import { AuthError, createAuth, requireOwner } from './auth.mjs'
import { InputError, openStore } from './store.mjs'
import { createRatings } from './ratings.mjs'
import { createRecipeImport } from './recipe-import.mjs'

const store = openStore(process.env.DATABASE_PATH || 'data/aan-tafel.sqlite')
const auth = createAuth(store)
const recipeImport = createRecipeImport(store)
const ratings = createRatings(store)
function groupSnapshot(groupId, snapshot = store.read(groupId)) {
  return { ...snapshot, state: { ...store.withCatalog(snapshot.state), recipeRatings: ratings.snapshot(groupId), linkedPeople: auth.linkedPeople(groupId), ownerPeople: auth.ownerPeople(groupId) } }
}
const root = resolve('dist')
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }
const json = (response, status, data, headers = {}) => {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
  response.end(JSON.stringify(data))
}

const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url, 'http://localhost').pathname
    if (path === '/api/ingredients') {
      if (request.method !== 'GET') return json(response, 405, { error: 'Gebruik GET.' }, { Allow: 'GET' })
      const retired = new Set(auth.moderation.ingredientManagement.retiredIds())
      const ingredients = Object.values({ ...ingredientById, ...Object.fromEntries(store.publicTerms().ingredients.map(item => [item.id, item])) })
        .filter(item => !retired.has(item.id)).map(item => ({ ...item, units: item.units ?? [item.unit], translations: { ...item.translations, nl: { name: item.name } } }))
      return json(response, 200, { locale: 'nl', optional: true, description: 'Suggesties om te kopiëren naar een recept. Eigen ingrediënten en eenheden zijn toegestaan.', ingredients, units: unitChoices }, { 'Access-Control-Allow-Origin': '*' })
    }
    if (path === '/api/recipe-import' || path === '/api/recipe-import-links') {
      if (request.method !== 'POST') return json(response, 405, { error: 'Gebruik POST met een JSON-recept.' }, { Allow: 'POST' })
      const creating = path === '/api/recipe-import-links'
      const account = creating ? auth.session(request) : undefined
      if (creating && !account) throw new AuthError(401, 'Log in om een importlink te maken.')
      const code = new URL(request.url, 'http://localhost').searchParams.get('code')
      if (!creating) recipeImport.requireActive(code)
      if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json' || request.headers['sec-fetch-site'] === 'cross-site') {
        return json(response, 415, { error: 'Verstuur het verzoek met Content-Type: application/json.' })
      }
      const parts = []
      let size = 0
      for await (const part of request) {
        size += part.length
        if (size > (creating ? 8192 : 256 * 1024)) return json(response, 413, { error: 'Dit verzoek is te groot.' })
        parts.push(part)
      }
      let data
      try { data = JSON.parse(Buffer.concat(parts).toString('utf8')) } catch { throw new InputError('Ongeldige JSON. Stuur één JSON-object volgens de instructie.') }
      return json(response, 201, creating ? recipeImport.create(account) : recipeImport.receive(code, data))
    }
    if (path === '/api/deploy' && request.method === 'POST') {
      return await receiveDeployWebhook(request, (status, data) => json(response, status, data))
    }
    if (path === '/api/auth/session' && request.method === 'GET') {
      return json(response, 200, { account: auth.session(request) ?? null })
    }
    if (path === '/api/catalog' && request.method === 'GET') {
      return json(response, 200, { recipes: auth.moderation.publicRecipes(), terms: store.publicTerms() })
    }
    const authRoute = path.startsWith('/api/auth/') ? path.slice('/api/auth/'.length) : ''
    const restore = path === '/api/backup'
    const groupRoute = path === '/api/state' || restore
    const account = groupRoute || authRoute ? auth.session(request) : undefined
    if (groupRoute && !account) throw new AuthError(401, 'Log in om verder te gaan.')
    if (restore) requireOwner(account)
    if (groupRoute && request.method === 'GET') {
      const snapshot = store.read(account.groupId)
      if (!restore) return json(response, 200, groupSnapshot(account.groupId, snapshot))
      return json(response, 200, { format: 'aan-tafel', version: 1, state: snapshot.state }, {
        'Content-Disposition': `attachment; filename="aan-tafel-${today()}.json"`,
      })
    }
    if ((groupRoute || authRoute) && request.method === 'POST') {
      if (request.headers['content-type'] !== 'application/json' || request.headers['sec-fetch-site'] === 'cross-site') {
        return json(response, 415, { error: 'Verstuur gegevens als JSON vanaf deze app.' })
      }
      const limit = (restore || authRoute === 'catalog-import') ? 10 * 1024 * 1024 : authRoute && !['public-recipe-edit', 'ingredients-save', 'ingredients-category'].includes(authRoute) ? 8192 : 256 * 1024
      let body = ''
      for await (const part of request.setEncoding('utf8')) {
        body += part
        if (body.length > limit) return json(response, 413, { error: 'Dit verzoek is te groot.' })
      }
      let action
      try { action = JSON.parse(body) } catch { throw new InputError('Ongeldige invoer.') }
      if (authRoute) {
        if (!action || typeof action !== 'object' || Array.isArray(action)) throw new InputError('Ongeldige invoer.')
        const { headers, ...result } = await auth.handle(authRoute, action, request, auth.session(request))
        return json(response, 200, result, headers)
      }
      const current = auth.session(request)
      if (!current) throw new AuthError(401, 'Log in om verder te gaan.')
      if (restore || ['renameHousehold', 'clearDatabase', 'person', 'removePerson'].includes(action?.type)) requireOwner(current)
      if (!restore && action?.type === 'removePerson' && auth.linkedPeople(current.groupId).includes(action.id)) {
        throw new InputError('Deze huisgenoot heeft een gekoppeld account.')
      }
      if (!restore && action?.type === 'rateRecipe') {
        ratings.vote(current, action)
        return json(response, 200, groupSnapshot(current.groupId))
      }
      if (!restore && action?.type === 'copyPublicRecipe') {
        auth.moderation.copy(current.groupId, action)
        return json(response, 200, groupSnapshot(current.groupId))
      }
      const snapshot = store.transaction(() => {
        const next = store.write(current.groupId, action, restore)
        ratings.prune(current.groupId)
        return next
      })
      return json(response, 200, groupSnapshot(current.groupId, snapshot))
    }

    const file = resolve(root, '.' + (isAppPath(path) ? '/index.html' : path))
    if (request.method !== 'GET' || !file.startsWith(root + sep) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
      return json(response, 404, { error: 'Pagina niet gevonden.' })
    }
    response.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream', ...(extname(file) === '.html' ? { 'Cache-Control': 'no-store' } : {}) })
    const stream = createReadStream(file)
    stream.on('error', () => response.destroy())
    stream.pipe(response)
  } catch (error) {
    const status = error instanceof AuthError ? error.status : error instanceof InputError ? 400 : 500
    if (status === 500) console.error(error)
    json(response, status, {
      error: status === 500 ? 'Opslaan of laden is niet gelukt.' : error.message,
    })
  }
})

server.listen(Number(process.env.PORT || 8787), process.env.HOST || '127.0.0.1', () => {
  console.log('Aan tafel luistert op poort ' + server.address().port)
})
