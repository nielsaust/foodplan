import { openStore } from './store.mjs'
const store = openStore(process.env.DATABASE_PATH || 'data/aan-tafel.sqlite')
try { console.log('Ingrediëntenmigratie voltooid; opnieuw uitvoeren is veilig.') }
finally { store.db.close() }
