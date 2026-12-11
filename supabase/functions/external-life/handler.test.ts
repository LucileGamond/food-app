import { createHandler, DEFAULT_LIMIT, MAX_LIMIT, type Deps } from './handler.ts'

// Les requêtes elles-mêmes sont vérifiées contre la vraie base (tests/integration/externalLife.test.ts) ; ici : la clé,
// les routes, la lecture seule, la validation et les pannes, avec une base simulée.

const SUPABASE = 'https://projet.supabase.co'
const PROFILE = '11111111-1111-1111-1111-111111111111'
const LIST = '33333333-3333-3333-3333-333333333333'
const NOW = new Date('2026-12-11T23:30:00Z')

type Table = unknown[] | number | ((params: URLSearchParams, init?: RequestInit) => unknown[])

function setup(tables: Record<string, Table> = {}, overrides: Partial<Deps> = {}) {
  const calls: { method: string; table: string; params: URLSearchParams; body: unknown; headers: Record<string, string> }[] = []
  const doFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const table = url.pathname.replace('/rest/v1/', '')
    const method = init?.method ?? 'GET'
    calls.push({ method, table, params: url.searchParams, body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: init?.headers as Record<string, string> })
    const answer = tables[`${method} ${table}`] ?? []
    if (typeof answer === 'number') return new Response('{"message":"refusé"}', { status: answer })
    return new Response(JSON.stringify(typeof answer === 'function' ? answer(url.searchParams, init) : answer))
  })
  const log = vi.fn()
  const deps: Deps = { externalKey: 'secret', profileId: PROFILE, allowWrites: true, supabaseUrl: SUPABASE, serviceKey: 'cle-service', fetch: doFetch, now: () => NOW, log, ...overrides }
  const handle = createHandler(deps)
  async function call(method: string, path: string, body?: unknown, key: string | null = 'secret') {
    const headers: Record<string, string> = key === null ? {} : { 'x-external-key': key }
    const response = await handle(new Request(`https://projet.supabase.co/functions/v1/external-life${path}`, { method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) }))
    return { status: response.status, body: await response.json() }
  }
  return { call, calls, log, doFetch }
}

describe('external-life', () => {
  it('refuse toute requête sans la bonne clé, même si le secret n’est pas configuré', async () => {
    const { call, doFetch } = setup()
    expect(await call('GET', '/summary', undefined, null)).toEqual({ status: 401, body: { error: 'unauthorized' } })
    expect((await call('GET', '/summary', undefined, 'autre')).status).toBe(401)
    expect((await call('POST', '/water', { volume_ml: 200 }, 'secre')).status).toBe(401)
    const unset = setup({}, { externalKey: undefined })
    expect((await unset.call('GET', '/summary', undefined, '')).status).toBe(401)
    expect((await unset.call('GET', '/summary', undefined, 'undefined')).status).toBe(401)
    expect(doFetch).not.toHaveBeenCalled()
  })

  it('signale une configuration incomplète sans rien dévoiler', async () => {
    for (const overrides of [{ profileId: undefined }, { serviceKey: undefined }]) {
      const { call, log, doFetch } = setup({}, overrides)
      expect(await call('GET', '/summary')).toEqual({ status: 500, body: { error: 'server_error' } })
      expect(log).toHaveBeenCalledWith('external-life en erreur', expect.anything())
      expect(doFetch).not.toHaveBeenCalled()
    }
  })

  it('ne connaît que ses routes', async () => {
    const { call } = setup()
    for (const [method, path] of [['GET', '/'], ['GET', '/profiles'], ['DELETE', '/meals'], ['PATCH', '/shopping'], ['GET', '/water'], ['GET', '/meals/x'], ['GET', '/shopping/autre'], ['POST', '/shopping/lists']] as const) {
      expect(await call(method, path, method === 'GET' ? undefined : {})).toEqual({ status: 404, body: { error: 'not_found' } })
    }
  })

  it('fonctionne aussi quand l’adresse ne contient pas le nom de la fonction', async () => {
    const { calls } = setup()
    const handle = createHandler({ externalKey: 'secret', profileId: PROFILE, allowWrites: false, supabaseUrl: SUPABASE, serviceKey: 'k', fetch: async () => new Response('[]') })
    const response = await handle(new Request('http://localhost:9999/meals?date=2026-12-01', { headers: { 'x-external-key': 'secret' } }))
    expect(await response.json()).toEqual({ date: '2026-12-01', log: { breakfast: null, lunch: null, dinner: null }, planned: [] })
    expect(calls).toHaveLength(0)
  })

  it('en lecture seule, lit mais refuse toute écriture', async () => {
    const { call, calls } = setup({}, { allowWrites: false })
    expect((await call('GET', '/meals')).status).toBe(200)
    const reads = calls.length
    for (const path of ['/meals', '/shopping', '/water', '/weight']) {
      expect(await call('POST', path, { volume_ml: 200 })).toEqual({ status: 403, body: { error: 'read_only' } })
    }
    expect(calls).toHaveLength(reads)
  })

  it('prend le jour de Paris par défaut et la clé de service pour lire', async () => {
    const { call, calls } = setup()
    // 23 h 30 UTC le 11 : déjà le 12 à Paris.
    expect((await call('GET', '/meals')).body.date).toBe('2026-12-12')
    expect((await call('GET', '/summary')).body.date).toBe('2026-12-12')
    expect(calls[0]!.headers).toMatchObject({ apikey: 'cle-service', authorization: 'Bearer cle-service' })
    expect(calls.every((c) => c.method === 'GET')).toBe(true)
    expect(calls.find((c) => c.table === 'meal_log')!.params.get('profile_id')).toBe(`eq.${PROFILE}`)
  })

  it('refuse une date qui n’existe pas', async () => {
    const { call, doFetch } = setup()
    for (const date of ['2026-02-30', '11/12/2026', '2026-12-11T10:00:00Z', '']) {
      expect(await call('GET', `/summary?date=${encodeURIComponent(date)}`)).toEqual({ status: 400, body: { error: 'invalid_date' } })
      expect((await call('GET', `/meals?date=${encodeURIComponent(date)}`)).status).toBe(400)
    }
    expect((await call('POST', '/meals', { meal_type: 'lunch', kind: 'meat' })).body).toEqual({ error: 'invalid_date' })
    expect((await call('POST', '/weight', { date: 20261211, weight_kg: 60 })).body).toEqual({ error: 'invalid_date' })
    expect((await call('POST', '/water', { volume_ml: 200, drunk_at: 'hier soir' })).body).toEqual({ error: 'invalid_date' })
    expect((await call('POST', '/water', { volume_ml: 200, drunk_at: 1765485000 })).body).toEqual({ error: 'invalid_date' })
    expect(doFetch).not.toHaveBeenCalled()
  })

  it('refuse un corps qui n’est pas un objet JSON ou des valeurs inconnues', async () => {
    const { call, doFetch } = setup()
    for (const body of ['pas du json', '[1]', '"texte"', 'null']) {
      expect(await call('POST', '/meals', body)).toEqual({ status: 400, body: { error: 'invalid_json' } })
    }
    const invalid: [string, unknown][] = [
      ['/meals', { date: '2026-12-11', meal_type: 'snack', kind: 'meat' }],
      ['/meals', { date: '2026-12-11', meal_type: 'dinner', kind: 'vegan' }],
      ['/meals', { date: '2026-12-11', meal_type: 'dinner', description: 'Pâtes', calories: 650 }],
      ['/shopping', { name: '   ' }],
      ['/shopping', { name: 12 }],
      ['/water', { volume_ml: '200' }],
      ['/water', { volume_ml: 200.5 }],
      ['/weight', { date: '2026-12-11', weight_kg: '61' }],
    ]
    for (const [path, body] of invalid) expect(await call('POST', path, body)).toEqual({ status: 400, body: { error: 'invalid_body' } })
    expect((await call('POST', '/shopping', { name: 'Riz', list_id: 'pas-un-uuid' })).body).toEqual({ error: 'invalid_list_id' })
    expect((await call('GET', '/shopping?list_id=1')).body).toEqual({ error: 'invalid_list_id' })
    expect(doFetch).not.toHaveBeenCalled()
  })

  it('borne les listes : 20 par défaut, 50 au plus, curseur vérifié', async () => {
    const many = (params: URLSearchParams) => Array.from({ length: Number(params.get('limit')) }, (_, i) => ({ id: `r${i}`, title: `Recette ${i}`, tags: [], kcal: null }))
    const { call, calls } = setup({ 'GET recipes': many, 'GET shopping_lists': many })
    const byDefault = await call('GET', '/recipes')
    expect(byDefault.body.items).toHaveLength(DEFAULT_LIMIT)
    expect(byDefault.body.items[0]).toEqual({ id: 'r0', title: 'Recette 0' })
    expect(byDefault.body.next_cursor).toBe(String(DEFAULT_LIMIT))
    const capped = await call('GET', '/recipes?limit=5000&cursor=100')
    expect(capped.body.items).toHaveLength(MAX_LIMIT)
    expect(capped.body.next_cursor).toBe(String(100 + MAX_LIMIT))
    expect(calls.at(-1)!.params.get('offset')).toBe('100')
    expect(calls.at(-1)!.params.get('is_saved')).toBe('eq.true')
    expect((await call('GET', '/shopping/lists?limit=3')).body).toMatchObject({ next_cursor: '3' })
    for (const query of ['limit=0', 'limit=abc', 'limit=2.5', 'cursor=-1', 'cursor=x']) {
      expect((await call('GET', `/recipes?${query}`)).status).toBe(400)
      expect((await call('GET', `/shopping?${query}`)).status).toBe(400)
    }
    expect((await call('GET', '/recipes?limit=0')).body).toEqual({ error: 'invalid_limit' })
    expect((await call('GET', '/recipes?cursor=x')).body).toEqual({ error: 'invalid_cursor' })
  })

  it('ne laisse passer aucun caractère de filtre dans la recherche de recettes', async () => {
    const { call, calls } = setup()
    await call('GET', `/recipes?q=${encodeURIComponent('tarte*),id.gt.(0')}&ingredients=${encodeURIComponent('crème fraîche,  ,or(a.b),' + 'x'.repeat(60))}`)
    const params = calls[0]!.params
    expect(params.get('title')).toBe('ilike.*tarte id gt 0*')
    expect(params.get('match.or')).toBe(`(name.ilike.*crème fraîche*,name.ilike.*or a b*,name.ilike.*${'x'.repeat(40)}*)`)
    expect(params.get('select')).toBe('id,title,tags,servings,nutrition_per,kcal,protein_g,carbs_g,fat_g,match:recipe_ingredients!inner(name)')
    await call('GET', '/recipes?fields=notes,ingredients,password')
    expect(calls[1]!.params.get('select')).toBe('id,title,tags,servings,nutrition_per,kcal,protein_g,carbs_g,fat_g,notes,ingredients:recipe_ingredients(name,quantity,unit)')
    expect(calls[1]!.params.has('title')).toBe(false)
    expect(calls[1]!.params.has('match.or')).toBe(false)
  })

  it('limite l’agenda du résumé à 20 rendez-vous et ignore un repas planifié sans recette', async () => {
    const events = Array.from({ length: 30 }, (_, i) => ({ title: `RDV ${String(i).padStart(2, '0')}`, location: null, all_day: false, starts_at: `2026-12-11T10:${String(i).padStart(2, '0')}:00+00:00`, ends_at: '2026-12-11T11:00:00+00:00', start_date: null, end_date: null, calendar_sources: { owner_id: 'autre' } }))
    const { call } = setup({
      'GET calendar_events': events,
      'GET meals': [{ slot: 'LUNCH', recipes: null }, { slot: 'DINNER', recipes: { title: 'Soupe' } }],
      'GET user_settings': [{ hydration_goal_ml: 1800, agenda_scope: 'inconnu' }],
    })
    const { body } = await call('GET', '/summary?date=2026-12-11')
    expect(body.events).toHaveLength(20)
    expect(body.events[0]).toEqual({ title: 'RDV 00', start: '2026-12-11T10:00:00+00:00', end: '2026-12-11T11:00:00+00:00' })
    expect(body.meals.planned).toEqual([{ meal_type: 'dinner', title: 'Soupe' }])
    expect(body.water).toEqual({ ml: 0, goal_ml: 1800 })
  })

  it('n’écrit que pour la personne configurée, quoi que dise la requête', async () => {
    const { call, calls } = setup({ 'GET shopping_lists': [{ id: LIST, name: 'Semaine' }], 'POST shopping_items': [{ id: 'a1' }], 'POST water_intakes': [{ id: 'w1' }], 'POST weight_entries': [{ id: 'p1' }], 'POST meal_log': [{ slot: 'DINNER' }] })
    const intruder = { profile_id: 'autre', created_by: 'autre', checked: true }
    await call('POST', '/meals', { ...intruder, date: '2026-12-11', meal_type: 'dinner', kind: 'meat' })
    await call('POST', '/shopping', { ...intruder, name: 'Riz' })
    await call('POST', '/water', { ...intruder, volume_ml: 200 })
    await call('POST', '/weight', { ...intruder, date: '2026-12-11', weight_kg: 61 })
    const writes = calls.filter((c) => c.method === 'POST')
    expect(writes.map((c) => c.body)).toEqual([
      { profile_id: PROFILE, eaten_on: '2026-12-11', slot: 'DINNER', kind: 'meat', updated_at: NOW.toISOString() },
      { list_id: LIST, name: 'Riz', quantity: null, unit: null, position: 0, created_by: PROFILE },
      { profile_id: PROFILE, volume_ml: 200 },
      { profile_id: PROFILE, measured_on: '2026-12-11', weight_kg: 61, created_by: PROFILE },
    ])
    expect(writes[0]!.params.get('on_conflict')).toBe('profile_id,eaten_on,slot')
    expect(writes[0]!.headers.prefer).toBe('return=representation,resolution=merge-duplicates')
    expect(writes[1]!.headers.prefer).toBe('return=representation')
    expect(writes[3]!.params.get('on_conflict')).toBe('profile_id,measured_on')
  })

  it('n’écrit que sur les 7 derniers jours (heure de Paris), jamais dans le futur ni dans l’historique', async () => {
    const { call, calls } = setup({ 'POST meal_log': [{ slot: 'DINNER' }], 'POST water_intakes': [{ id: 'w1' }], 'POST weight_entries': [{ id: 'p1' }] })
    const outOfRange = { status: 400, body: { error: 'date_out_of_range' } }
    // Aujourd'hui à Paris : le 12 (23 h 30 UTC le 11).
    for (const date of ['2026-12-13', '2026-12-04', '2025-12-12']) {
      expect(await call('POST', '/meals', { date, meal_type: 'dinner', kind: 'meat' })).toEqual(outOfRange)
      expect(await call('POST', '/weight', { date, weight_kg: 61 })).toEqual(outOfRange)
    }
    expect(await call('POST', '/water', { volume_ml: 200, drunk_at: '2026-12-12T23:30:00Z' })).toEqual(outOfRange)
    expect(await call('POST', '/water', { volume_ml: 200, drunk_at: '2026-12-04T22:59:00Z' })).toEqual(outOfRange)
    expect(calls).toHaveLength(0)
    for (const date of ['2026-12-12', '2026-12-05']) {
      expect((await call('POST', '/meals', { date, meal_type: 'dinner', kind: 'meat' })).status).toBe(200)
      expect((await call('POST', '/weight', { date, weight_kg: 61 })).status).toBe(200)
    }
    // 4 décembre 23 h UTC : déjà le 5 à Paris.
    expect((await call('POST', '/water', { volume_ml: 200, drunk_at: '2026-12-04T23:00:00Z' })).status).toBe(200)
    // La lecture, elle, remonte aussi loin qu'on veut.
    expect((await call('GET', '/meals?date=2020-01-01')).status).toBe(200)
  })

  it('renvoie l’existant au lieu de créer un doublon (article non coché, verre à la même heure)', async () => {
    const { call, calls } = setup({
      'GET shopping_lists': [{ id: LIST, name: 'Semaine' }],
      'GET shopping_items': [{ id: 'coché', name: 'Riz', checked: true, position: 7 }, { id: 'a1', name: ' riz ', checked: false, position: 2 }],
      'GET water_intakes': [{ id: 'w1' }],
      'POST shopping_items': [{ id: 'a2' }],
    })
    expect((await call('POST', '/shopping', { name: 'RIZ' })).body).toEqual({ ok: true, id: 'a1', existing: true })
    expect((await call('POST', '/water', { volume_ml: 330, drunk_at: '2026-12-11T21:00:00+01:00' })).body).toEqual({ ok: true, id: 'w1', existing: true })
    expect(calls.at(-1)!.params.get('drunk_at')).toBe('eq.2026-12-11T20:00:00.000Z')
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
    // Nouvel article : rangé après le dernier, cochés compris.
    expect((await call('POST', '/shopping', { name: 'Pâtes', quantity: 500, unit: 'g' })).body).toEqual({ ok: true, id: 'a2' })
    expect(calls.at(-1)!.body).toMatchObject({ name: 'Pâtes', quantity: 500, unit: 'g', position: 8 })
  })

  it('garde dans le résumé les journées entières et les agendas choisis dans les réglages', async () => {
    const event = (title: string, owner: string) => ({ title, location: 'Lyon', all_day: true, starts_at: null, ends_at: null, start_date: '2026-12-11', end_date: '2026-12-12', calendar_sources: { owner_id: owner } })
    const { call } = setup({ 'GET calendar_events': [event('À moi', PROFILE), event('À lui', 'autre')], 'GET user_settings': [{ hydration_goal_ml: 1500, agenda_scope: 'other' }] })
    expect((await call('GET', '/summary?date=2026-12-11')).body.events).toEqual([{ title: 'À lui', location: 'Lyon', all_day: true }])
  })

  it('répond server_error, sans détail, quand la base ne répond pas', async () => {
    const reading = setup({ 'GET meal_log': 503 })
    expect(await reading.call('GET', '/meals')).toEqual({ status: 500, body: { error: 'server_error' } })
    expect(reading.log).toHaveBeenCalledWith('external-life en erreur', { error: 'Error: lecture meal_log : 503' })
    const writing = setup({ 'POST water_intakes': 500 })
    expect(await writing.call('POST', '/water', { volume_ml: 200 })).toEqual({ status: 500, body: { error: 'server_error' } })
    const refused = setup({ 'POST water_intakes': 400 })
    expect(await refused.call('POST', '/water', { volume_ml: 200 })).toEqual({ status: 400, body: { error: 'invalid_body' } })
    const silent = createHandler({ externalKey: 'secret', profileId: PROFILE, allowWrites: true, supabaseUrl: SUPABASE, serviceKey: 'k', fetch: async () => Promise.reject(new Error('réseau')) })
    expect((await silent(new Request('https://x.test/external-life/meals', { headers: { 'x-external-key': 'secret' } }))).status).toBe(500)
  })
})
