import { createAppClient } from '@/api/client'
import { createHandler } from '../../supabase/functions/external-life/handler.ts'
import { ERIC, LOCAL_SERVICE_KEY, LOCAL_URL, LUCILE, resetData } from './helpers'

// Le vrai handler de l'Edge Function, branché sur la base locale : les requêtes PostgREST sont celles de la production.
const admin = createAppClient(LOCAL_URL, LOCAL_SERVICE_KEY, { persistSession: false })
const NOW = new Date('2026-12-11T20:00:00Z')
const handle = createHandler({
  externalKey: 'cle-test',
  profileId: LUCILE.id,
  allowWrites: true,
  supabaseUrl: LOCAL_URL,
  serviceKey: LOCAL_SERVICE_KEY,
  fetch,
  now: () => NOW,
})

async function call(method: string, path: string, body?: unknown) {
  const response = await handle(
    new Request(`https://projet.supabase.co/functions/v1/external-life${path}`, {
      method,
      headers: { 'x-external-key': 'cle-test', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  return { status: response.status, body: await response.json() }
}

async function insert(table: string, rows: Record<string, unknown> | Record<string, unknown>[]) {
  const { data, error } = await admin
    .from(table as never)
    .insert(rows as never)
    .select()
  if (error) throw error
  return data as Record<string, string>[]
}

async function recipe(title: string, ingredients: string[], extra: Record<string, unknown> = {}) {
  const [row] = await insert('recipes', { title, is_saved: true, ...extra })
  await insert(
    'recipe_ingredients',
    ingredients.map((name, position) => ({ recipe_id: row!.id, name, position, quantity: position === 0 ? 200 : null, unit: position === 0 ? 'g' : null })),
  )
  return row!.id
}

beforeEach(async () => {
  await resetData()
})

describe('external-life contre la base locale', () => {
  it('résume la journée : journal, repas planifiés, eau, poids et agenda de la personne', async () => {
    const curry = await recipe('Curry de pois chiches', ['pois chiches'])
    const gratin = await recipe('Gratin', ['pommes de terre'])
    await insert('meals', [
      { meal_date: '2026-12-11', slot: 'DINNER', people: [LUCILE.id, ERIC.id], recipe_id: curry },
      { meal_date: '2026-12-11', slot: 'LUNCH', people: [ERIC.id], recipe_id: gratin },
      { meal_date: '2026-12-12', slot: 'LUNCH', people: [LUCILE.id], recipe_id: gratin },
    ])
    await insert('meal_log', [
      { profile_id: LUCILE.id, eaten_on: '2026-12-11', slot: 'LUNCH', kind: 'vegetarian' },
      { profile_id: ERIC.id, eaten_on: '2026-12-11', slot: 'DINNER', kind: 'meat' },
    ])
    await insert('user_settings', { profile_id: LUCILE.id, hydration_goal_ml: 2000, agenda_scope: 'mine' })
    await insert('water_intakes', [
      // Minuit et demi à Paris le 11 : compte pour le 11, pas pour le 10.
      { profile_id: LUCILE.id, volume_ml: 200, drunk_at: '2026-12-10T23:30:00Z' },
      { profile_id: LUCILE.id, volume_ml: 330, drunk_at: '2026-12-11T12:00:00Z' },
      { profile_id: LUCILE.id, volume_ml: 500, drunk_at: '2026-12-11T23:30:00Z' },
      { profile_id: ERIC.id, volume_ml: 1000, drunk_at: '2026-12-11T12:00:00Z' },
    ])
    await insert('weight_entries', { profile_id: LUCILE.id, measured_on: '2026-12-11', weight_kg: 61.4 })
    const [mine] = await insert('calendar_sources', { owner_id: LUCILE.id, provider: 'ical', name: 'Perso' })
    const [other] = await insert('calendar_sources', { owner_id: ERIC.id, provider: 'ical', name: 'Eric' })
    await insert('calendar_events', [
      { source_id: mine!.id, uid: 'a', title: 'Dentiste', location: 'Cabinet', all_day: false, starts_at: '2026-12-11T14:00:00Z', ends_at: '2026-12-11T15:00:00Z' },
      { source_id: mine!.id, uid: 'b', title: 'Vacances', all_day: true, start_date: '2026-12-10', end_date: '2026-12-13' },
      { source_id: mine!.id, uid: 'c', title: 'Demain', all_day: false, starts_at: '2026-12-12T09:00:00Z', ends_at: '2026-12-12T10:00:00Z' },
      { source_id: mine!.id, uid: 'd', title: 'Fini la veille', all_day: true, start_date: '2026-12-09', end_date: '2026-12-11' },
      { source_id: other!.id, uid: 'e', title: 'Réunion Eric', all_day: false, starts_at: '2026-12-11T09:00:00Z', ends_at: '2026-12-11T10:00:00Z' },
    ])

    expect(await call('GET', '/summary')).toEqual({
      status: 200,
      body: {
        date: '2026-12-11',
        meals: { log: { breakfast: null, lunch: 'vegetarian', dinner: null }, planned: [{ meal_type: 'dinner', title: 'Curry de pois chiches' }] },
        water: { ml: 530, goal_ml: 2000 },
        weight_kg: 61.4,
        events: [
          { title: 'Vacances', all_day: true },
          { title: 'Dentiste', location: 'Cabinet', start: '2026-12-11T14:00:00+00:00', end: '2026-12-11T15:00:00+00:00' },
        ],
      },
    })

    // Un jour sans rien : valeurs par défaut, pas d'erreur.
    await admin.from('user_settings').delete().eq('profile_id', LUCILE.id)
    expect((await call('GET', '/summary?date=2026-01-05')).body).toEqual({
      date: '2026-01-05',
      meals: { log: { breakfast: null, lunch: null, dinner: null }, planned: [] },
      water: { ml: 0, goal_ml: 1500 },
      weight_kg: null,
      events: [],
    })
  })

  it('note un repas dans le journal, puis le remplace sans doublon', async () => {
    expect(await call('POST', '/meals', { date: '2026-12-11', meal_type: 'dinner', kind: 'meat' })).toEqual({ status: 200, body: { ok: true, id: '2026-12-11-dinner' } })
    expect(await call('POST', '/meals', { date: '2026-12-11', meal_type: 'dinner', kind: 'vegetarian' })).toEqual({ status: 200, body: { ok: true, id: '2026-12-11-dinner' } })

    const { data } = await admin.from('meal_log').select('profile_id,eaten_on,slot,kind')
    expect(data).toEqual([{ profile_id: LUCILE.id, eaten_on: '2026-12-11', slot: 'DINNER', kind: 'vegetarian' }])
    expect((await call('GET', '/meals?date=2026-12-11')).body).toEqual({ date: '2026-12-11', log: { breakfast: null, lunch: null, dinner: 'vegetarian' }, planned: [] })
  })

  it('cherche les recettes enregistrées par titre et par ingrédient, page par page', async () => {
    await recipe('Curry de pois chiches', ['pois chiches', 'lait de coco'], { tags: ['végé'], servings: 4, nutrition_per: 'portion', kcal: 420, protein_g: 18, carbs_g: 50, fat_g: 14, notes: 'Doux' })
    await recipe('Houmous', ['pois chiches', 'tahin'])
    await recipe('Tarte aux pommes', ['pommes', 'beurre'])
    await insert('recipes', { title: 'Curry ponctuel', is_saved: false })

    const all = await call('GET', '/recipes')
    expect(all.body.items.map((r: { title: string }) => r.title)).toEqual(['Curry de pois chiches', 'Houmous', 'Tarte aux pommes'])
    expect(all.body.next_cursor).toBeNull()
    expect(all.body.items[0]).toEqual({ id: expect.any(String), title: 'Curry de pois chiches', tags: ['végé'], servings: 4, nutrition_per: 'portion', kcal: 420, protein_g: 18, carbs_g: 50, fat_g: 14 })
    expect(all.body.items[1]).toEqual({ id: expect.any(String), title: 'Houmous' })

    const first = await call('GET', '/recipes?limit=2')
    expect(first.body.items).toHaveLength(2)
    expect(first.body.next_cursor).toBe('2')
    const second = await call('GET', `/recipes?limit=2&cursor=${first.body.next_cursor}`)
    expect(second.body).toEqual({ items: [{ id: expect.any(String), title: 'Tarte aux pommes' }], next_cursor: null })

    expect((await call('GET', '/recipes?q=CURRY')).body.items.map((r: { title: string }) => r.title)).toEqual(['Curry de pois chiches'])
    const byIngredient = await call('GET', '/recipes?ingredients=tahin,coco&fields=ingredients,notes')
    expect(byIngredient.body.items).toEqual([
      expect.objectContaining({ title: 'Curry de pois chiches', notes: 'Doux', ingredients: ['200 g pois chiches', 'lait de coco'] }),
      expect.objectContaining({ title: 'Houmous', ingredients: ['200 g pois chiches', 'tahin'] }),
    ])
    expect((await call('GET', '/recipes?ingredients=pois%20chiches&q=houm')).body.items).toHaveLength(1)
    // Les caractères de filtre sont neutralisés : pas d'erreur, pas de résultat.
    expect(await call('GET', '/recipes?q=*)%2C(&ingredients=a.b%2C)')).toEqual({ status: 200, body: { items: [], next_cursor: null } })
  })

  it('lit les courses non cochées et ajoute un article une seule fois', async () => {
    expect((await call('GET', '/shopping')).status).toBe(404)
    const [old] = await insert('shopping_lists', { name: 'Ancienne' })
    const [list] = await insert('shopping_lists', { name: 'Semaine' })
    await insert('shopping_items', [
      { list_id: list!.id, name: 'Lait', quantity: 1, unit: 'l', checked: false, position: 0 },
      { list_id: list!.id, name: 'Pain', quantity: null, unit: null, checked: true, position: 4 },
    ])

    expect((await call('GET', '/shopping/lists')).body).toEqual({ items: [{ id: list!.id, name: 'Semaine' }, { id: old!.id, name: 'Ancienne' }], next_cursor: null })

    const added = await call('POST', '/shopping', { name: ' Tomates ', quantity: 500, unit: 'g' })
    expect(added).toEqual({ status: 200, body: { ok: true, id: expect.any(String) } })
    expect(await call('POST', '/shopping', { name: 'tomates' })).toEqual({ status: 200, body: { ok: true, id: added.body.id, existing: true } })
    // Un article déjà coché (dans le caddie) ne bloque pas un nouvel achat.
    expect((await call('POST', '/shopping', { name: 'Pain' })).body.existing).toBeUndefined()

    expect((await call('GET', '/shopping')).body).toEqual({
      list: { id: list!.id, name: 'Semaine' },
      items: [
        { id: expect.any(String), name: 'Lait', quantity: 1, unit: 'l' },
        { id: added.body.id, name: 'Tomates', quantity: 500, unit: 'g' },
        { id: expect.any(String), name: 'Pain' },
      ],
      next_cursor: null,
    })
    const { data } = await admin.from('shopping_items').select('position,created_by').eq('id', added.body.id).single()
    expect(data).toEqual({ position: 5, created_by: LUCILE.id })

    expect((await call('POST', '/shopping', { name: 'Savon', list_id: old!.id })).status).toBe(200)
    expect((await call('GET', `/shopping?list_id=${old!.id}`)).body.items).toEqual([{ id: expect.any(String), name: 'Savon' }])
    expect((await call('GET', '/shopping?list_id=11111111-1111-1111-1111-111111111111')).status).toBe(404)
    expect(await call('POST', '/shopping', { name: 'Riz', unit: 'camion' })).toEqual({ status: 400, body: { error: 'invalid_body' } })
  })

  it("note un verre d'eau (une seule fois pour la même heure) et la pesée du jour", async () => {
    const glass = await call('POST', '/water', { volume_ml: 330, drunk_at: '2026-12-11T21:00:00+01:00' })
    expect(glass).toEqual({ status: 200, body: { ok: true, id: expect.any(String) } })
    expect(await call('POST', '/water', { volume_ml: 330, drunk_at: '2026-12-11T20:00:00Z' })).toEqual({ status: 200, body: { ok: true, id: glass.body.id, existing: true } })
    expect((await call('POST', '/water', { volume_ml: 200 })).status).toBe(200)
    expect(await call('POST', '/water', { volume_ml: 5 })).toEqual({ status: 400, body: { error: 'invalid_body' } })
    const water = await admin.from('water_intakes').select('profile_id,volume_ml').order('volume_ml')
    expect(water.data).toEqual([
      { profile_id: LUCILE.id, volume_ml: 200 },
      { profile_id: LUCILE.id, volume_ml: 330 },
    ])

    const first = await call('POST', '/weight', { date: '2026-12-11', weight_kg: 61.4 })
    const second = await call('POST', '/weight', { date: '2026-12-11', weight_kg: 61.2 })
    expect(second).toEqual({ status: 200, body: { ok: true, id: first.body.id } })
    const weights = await admin.from('weight_entries').select('profile_id,measured_on,weight_kg')
    expect(weights.data).toEqual([{ profile_id: LUCILE.id, measured_on: '2026-12-11', weight_kg: 61.2 }])
    expect(await call('POST', '/weight', { date: '2026-12-11', weight_kg: 900 })).toEqual({ status: 400, body: { error: 'invalid_body' } })
  })
})
