import { createHandler, DEFAULT_LIMIT, MAX_DAY_COUNT, MAX_LIMIT, MAX_PLAN_ENTRIES, type Deps } from './handler.ts'

// Les requêtes elles-mêmes sont vérifiées contre la vraie base (tests/integration/externalLife.test.ts) ; ici : la clé,
// les routes, la lecture seule, la validation et les pannes, avec une base simulée.

const SUPABASE = 'https://projet.supabase.co'
const PROFILE = '11111111-1111-1111-1111-111111111111'
const LIST = '33333333-3333-3333-3333-333333333333'
const ITEM = '44444444-4444-4444-4444-444444444444'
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
    for (const [method, path] of [['GET', '/'], ['GET', '/profiles'], ['DELETE', '/meals'], ['PATCH', '/shopping'], ['GET', '/water'], ['GET', '/meals/x'], ['GET', '/shopping/autre'], ['POST', '/shopping/lists'], ['DELETE', '/plan'], ['GET', '/plan/x']] as const) {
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
    for (const path of ['/meals', '/shopping', '/water', '/weight', '/plan']) {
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

  describe('plan alimentaire', () => {
    const period = { id: 'p1', start_date: '2026-12-07', end_date: '2026-12-13' }
    const consumption = (id: string, consumed_on: string, created_at: string) => ({ id, consumed_on, created_at })
    const item = (consumptions: unknown[]) => ({ id: ITEM, meal: 'BREAKFAST', name: 'Pain', allowed_occurrences: 3, consumptions })

    it('liste les aliments de la période du jour avec leur quota et leurs consommations', async () => {
      const { call, calls } = setup({
        'GET food_periods': [period],
        'GET food_period_items': [
          { id: ITEM, meal: 'BREAKFAST', category: 'Féculents', name: 'Pain', quantity: 40, unit: 'g', allowed_occurrences: 7, consumptions: [{ consumed_on: '2026-12-11' }, { consumed_on: '2026-12-12' }, { consumed_on: '2026-12-12' }] },
          { id: 'i2', meal: 'SNACK', category: 'Plaisir', name: 'Chocolat', quantity: null, unit: null, allowed_occurrences: 2, consumptions: [] },
        ],
      })
      expect(await call('GET', '/plan')).toEqual({
        status: 200,
        body: {
          date: '2026-12-12',
          period: { start: '2026-12-07', end: '2026-12-13' },
          items: [
            { id: ITEM, meal: 'breakfast', category: 'Féculents', name: 'Pain', quantity: 40, unit: 'g', allowed: 7, used: 3, on_date: 2 },
            { id: 'i2', meal: 'snack', category: 'Plaisir', name: 'Chocolat', allowed: 2, used: 0, on_date: 0 },
          ],
          next_cursor: null,
        },
      })
      expect(Object.fromEntries(calls[0]!.params)).toMatchObject({ profile_id: `eq.${PROFILE}`, start_date: 'lte.2026-12-12', end_date: 'gte.2026-12-12' })
      expect(calls[1]!.params.get('period_id')).toBe('eq.p1')
      expect(calls[1]!.params.has('meal')).toBe(false)
      await call('GET', '/plan?meal=snack&limit=1&cursor=1&date=2026-12-08')
      expect(Object.fromEntries(calls.at(-1)!.params)).toMatchObject({ meal: 'eq.SNACK', limit: '2', offset: '1' })
    })

    it('refuse un moment inconnu, une date invalide, et répond not_found sans période ce jour-là', async () => {
      const { call, calls } = setup()
      expect(await call('GET', '/plan?meal=SNACK')).toEqual({ status: 400, body: { error: 'invalid_meal' } })
      expect(await call('GET', '/plan?meal=brunch')).toEqual({ status: 400, body: { error: 'invalid_meal' } })
      expect(await call('GET', '/plan?date=demain')).toEqual({ status: 400, body: { error: 'invalid_date' } })
      expect(await call('GET', '/plan?limit=0')).toEqual({ status: 400, body: { error: 'invalid_limit' } })
      expect(calls).toHaveLength(0)
      expect(await call('GET', '/plan')).toEqual({ status: 404, body: { error: 'not_found' } })
      expect(calls.map((c) => c.table)).toEqual(['food_periods'])
    })

    it('refuse une consommation mal formée avant de toucher à la base', async () => {
      const { call, doFetch } = setup()
      const valid = { item_id: ITEM, date: '2026-12-12', count: 1 }
      const named = { date: '2026-12-12', meal: 'lunch', name: 'Pain', count: 1 }
      const invalid = [
        ...[{ item_id: 'pain' }, { item_id: 12 }, { item_id: undefined }, { count: -1 }, { count: 1.5 }, { count: '2' }, { count: undefined }, { count: MAX_DAY_COUNT + 1 }].map((change) => ({ ...valid, ...change })),
        ...[{ meal: 'LUNCH' }, { meal: 'brunch' }, { meal: undefined }, { name: '  ' }, { name: 12 }, { name: undefined }, { item_id: 'pain' }].map((change) => ({ ...named, ...change })),
        { date: '2026-12-12', items: [] },
        { date: '2026-12-12', items: [null] },
        { date: '2026-12-12', items: ['Pain'] },
        { date: '2026-12-12', items: [{ meal: 'lunch', name: 'Pain', count: 1 }, { meal: 'lunch', name: 'Riz' }] },
        { date: '2026-12-12', items: Array.from({ length: MAX_PLAN_ENTRIES + 1 }, (_, i) => ({ meal: 'lunch', name: `Aliment ${i}`, count: 1 })) },
      ]
      for (const body of invalid) expect(await call('POST', '/plan', body)).toEqual({ status: 400, body: { error: 'invalid_body' } })
      expect((await call('POST', '/plan', { ...valid, date: '12/12/2026' })).body).toEqual({ error: 'invalid_date' })
      expect((await call('POST', '/plan', { ...valid, date: '2026-12-13' })).body).toEqual({ error: 'date_out_of_range' })
      expect((await call('POST', '/plan', { ...named, date: '2026-12-04' })).body).toEqual({ error: 'date_out_of_range' })
      // La date des aliments d'un envoi groupé est celle de l'envoi.
      expect((await call('POST', '/plan', { items: [{ ...named }] })).body).toEqual({ error: 'invalid_date' })
      expect(doFetch).not.toHaveBeenCalled()
    })

    it('ne cherche que dans la période de la personne ce jour-là', async () => {
      const none = setup()
      expect(await none.call('POST', '/plan', { item_id: ITEM, date: '2026-12-12', count: 1 })).toEqual({ status: 404, body: { error: 'not_found' } })
      expect(none.calls.map((c) => c.table)).toEqual(['food_periods'])
      expect(Object.fromEntries(none.calls[0]!.params)).toMatchObject({ profile_id: `eq.${PROFILE}`, start_date: 'lte.2026-12-12', end_date: 'gte.2026-12-12' })

      const { call, calls } = setup({ 'GET food_periods': [period], 'GET food_period_items': [item([])] })
      // Un aliment d'une autre période ou d'une autre personne n'est pas dans la liste : introuvable.
      expect(await call('POST', '/plan', { item_id: LIST, date: '2026-12-12', count: 1 })).toEqual({ status: 404, body: { error: 'not_found', item_id: LIST } })
      expect(calls.at(-1)!.params.get('period_id')).toBe('eq.p1')
      expect(await call('POST', '/plan', { date: '2026-12-12', meal: 'lunch', name: 'Pain', count: 1 })).toEqual({ status: 404, body: { error: 'not_found', meal: 'lunch', name: 'Pain' } })
      expect(calls.every((c) => c.method === 'GET')).toBe(true)
    })

    it('ajoute ce qui manque pour atteindre le nombre demandé, au nom de la personne', async () => {
      const { call, calls } = setup({ 'GET food_periods': [period], 'GET food_period_items': [item([consumption('c1', '2026-12-12', '2026-12-12T08:00:00+00:00'), consumption('c0', '2026-12-10', '2026-12-10T08:00:00+00:00')])], 'POST food_consumptions': [{ id: 'c2' }, { id: 'c3' }] })
      expect(await call('POST', '/plan', { item_id: ITEM, date: '2026-12-12', count: 3, created_by: 'autre' })).toEqual({
        status: 200,
        // 4 consommations sur la période pour un quota de 3 : la dernière est hors plan.
        body: { ok: true, items: [{ name: 'Pain', used: 4, allowed: 3 }] },
      })
      const row = { item_id: ITEM, consumed_on: '2026-12-12', created_by: PROFILE }
      expect(calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.body])).toEqual([['POST', [row, row]]])
    })

    it('ne change rien quand le nombre est déjà le bon', async () => {
      const { call, calls } = setup({ 'GET food_periods': [period], 'GET food_period_items': [item([consumption('c1', '2026-12-12', '2026-12-12T08:00:00+00:00')])] })
      expect((await call('POST', '/plan', { item_id: ITEM, date: '2026-12-12', count: 1 })).body).toEqual({ ok: true, items: [{ name: 'Pain', used: 1, allowed: 3 }] })
      expect(calls.every((c) => c.method === 'GET')).toBe(true)
    })

    it('retire les consommations en trop, les plus récentes d’abord, sans toucher aux autres jours', async () => {
      const day = [consumption('matin', '2026-12-11', '2026-12-11T07:00:00+00:00'), consumption('soir', '2026-12-11', '2026-12-11T19:00:00+00:00'), consumption('midi', '2026-12-11', '2026-12-11T12:00:00+00:00')]
      const { call, calls } = setup({ 'GET food_periods': [period], 'GET food_period_items': [item([...day, consumption('veille', '2026-12-10', '2026-12-11T20:00:00+00:00')])] })
      expect((await call('POST', '/plan', { item_id: ITEM, date: '2026-12-11', count: 1 })).body).toEqual({ ok: true, items: [{ name: 'Pain', used: 2, allowed: 3 }] })
      expect(calls.at(-1)).toMatchObject({ method: 'DELETE', table: 'food_consumptions' })
      expect(calls.at(-1)!.params.get('id')).toBe('in.(soir,midi)')
      await call('POST', '/plan', { item_id: ITEM, date: '2026-12-11', count: 0 })
      expect(calls.at(-1)!.params.get('id')).toBe('in.(soir,midi,matin)')
    })

    it('retrouve un aliment par son repas et son nom, sans tenir compte des accents ni des majuscules', async () => {
      const food = (id: string, meal: string, name: string, consumptions: unknown[] = []) => ({ id, meal, name, allowed_occurrences: 2, consumptions })
      const { call, calls } = setup({
        'GET food_periods': [period],
        'GET food_period_items': [food('pain-matin', 'BREAKFAST', 'Pain'), food('pain-midi', 'LUNCH', 'Pain'), food('pate', 'LUNCH', 'Pâte  feuilletée'), food('pates', 'LUNCH', 'Pâtes'), food('pates-exact', 'LUNCH', 'pates')],
        'POST food_consumptions': [{ id: 'c1' }],
      })
      const written = async (name: string, meal = 'lunch') => {
        await call('POST', '/plan', { date: '2026-12-12', meal, name, count: 1 })
        return (calls.at(-1)!.body as { item_id: string }[]).map((row) => row.item_id)
      }
      expect(await written('Pain')).toEqual(['pain-midi'])
      expect(await written(' pain ', 'breakfast')).toEqual(['pain-matin'])
      expect(await written('PATE feuilletee')).toEqual(['pate'])
      // Le nom exact l'emporte sur un nom seulement ressemblant.
      expect(await written('pates')).toEqual(['pates-exact'])
      expect(await written('Pâtes')).toEqual(['pates'])
      expect((await call('POST', '/plan', { date: '2026-12-12', meal: 'dinner', name: 'Pain', count: 1 })).body).toEqual({ error: 'not_found', meal: 'dinner', name: 'Pain' })
    })

    it('note plusieurs aliments en une requête : un ajout et une suppression au plus', async () => {
      const food = (id: string, name: string, consumptions: unknown[]) => ({ id, meal: 'LUNCH', name, allowed_occurrences: 5, consumptions })
      const { call, calls } = setup({
        'GET food_periods': [period],
        'GET food_period_items': [food(ITEM, 'Pain', []), food('riz', 'Riz', [consumption('r1', '2026-12-12', '2026-12-12T12:00:00+00:00'), consumption('r2', '2026-12-12', '2026-12-12T12:01:00+00:00')]), food('yaourt', 'Yaourt', [consumption('y1', '2026-12-12', '2026-12-12T12:00:00+00:00')])],
        'POST food_consumptions': [{ id: 'c1' }],
      })
      const items = [{ item_id: ITEM, count: 2 }, { meal: 'lunch', name: 'riz', count: 0 }, { meal: 'lunch', name: 'Yaourt', count: 1 }]
      expect(await call('POST', '/plan', { date: '2026-12-12', items })).toEqual({
        status: 200,
        body: { ok: true, items: [{ name: 'Pain', used: 2, allowed: 5 }, { name: 'Riz', used: 0, allowed: 5 }, { name: 'Yaourt', used: 1, allowed: 5 }] },
      })
      const row = { item_id: ITEM, consumed_on: '2026-12-12', created_by: PROFILE }
      const writes = calls.filter((c) => c.method !== 'GET')
      expect(writes.map((c) => [c.method, c.body ?? c.params.get('id')])).toEqual([['POST', [row, row]], ['DELETE', 'in.(r2,r1)']])
    })

    it('n’écrit rien si un seul aliment de l’envoi est introuvable ou cité deux fois', async () => {
      const { call, calls } = setup({ 'GET food_periods': [period], 'GET food_period_items': [item([])] })
      const good = { item_id: ITEM, count: 1 }
      expect(await call('POST', '/plan', { date: '2026-12-12', items: [good, { meal: 'snack', name: 'Chocola', count: 1 }] })).toEqual({ status: 404, body: { error: 'not_found', meal: 'snack', name: 'Chocola' } })
      expect(await call('POST', '/plan', { date: '2026-12-12', items: [good, { meal: 'breakfast', name: 'pain', count: 2 }] })).toEqual({ status: 400, body: { error: 'invalid_body' } })
      expect(calls.every((c) => c.method === 'GET')).toBe(true)
    })

    it('répond server_error quand la suppression échoue', async () => {
      const { call, log } = setup({ 'GET food_periods': [period], 'GET food_period_items': [item([consumption('c1', '2026-12-12', '2026-12-12T08:00:00+00:00')])], 'DELETE food_consumptions': 503 })
      expect(await call('POST', '/plan', { item_id: ITEM, date: '2026-12-12', count: 0 })).toEqual({ status: 500, body: { error: 'server_error' } })
      expect(log).toHaveBeenCalledWith('external-life en erreur', { error: 'Error: suppression food_consumptions : 503' })
    })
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
