// Petite API REST pour un assistant externe : il lit et note quelques données d'une seule
// personne (EXTERNAL_PROFILE_ID), sans compte ni clé Supabase. Chaque requête porte l'en-tête x-external-key ; les réponses sont
// courtes (listes paginées, 20 par défaut, 50 au plus) et les erreurs tiennent en un code : { "error": "not_found" }.
//
//   GET  /summary?date=        journal des repas, repas planifiés, eau, poids et agenda du jour (aujourd'hui par défaut)
//   GET  /meals?date=          journal (végé / viande / sauté) et repas planifiés du jour
//   POST /meals                { date, meal_type: breakfast|lunch|dinner, kind: vegetarian|meat|skipped }
//   GET  /recipes?q=&ingredients=a,b&fields=ingredients,notes
//   GET  /shopping/lists       listes de courses, la plus récente d'abord
//   GET  /shopping?list_id=    articles non cochés (liste la plus récente par défaut)
//   POST /shopping             { name, quantity?, unit?, list_id? }
//   POST /water                { volume_ml, drunk_at? }
//   POST /weight               { date, weight_kg }
//   GET  /plan?date=&meal=     aliments du plan alimentaire sur la période du jour : quota (allowed), consommé sur la
//                              période (used) et ce jour-là (on_date)
//   POST /plan                 { date, meal, name, count } : l'aliment a été consommé `count` fois ce jour-là (0 : aucune).
//                              item_id peut remplacer meal + name ; plusieurs aliments d'un coup : { date, items: [{ meal, name, count }] }
//
// Renvoyer deux fois la même écriture ne crée pas de doublon : le journal et la pesée remplacent la valeur du jour, un
// article déjà dans la liste (non coché, même nom) et un verre déjà noté (même volume, même drunk_at) sont renvoyés tels quels,
// et POST /plan fixe le nombre de consommations du jour (il en ajoute ou en retire pour y arriver).
// Les écritures datées (repas, verre, pesée, consommation) ne touchent que les 7 derniers jours : sinon 400 date_out_of_range.

import { occurrencesOn, type OccurrenceTime } from '../_shared/agenda/occurrence.ts'
import { inScope, isAgendaScope } from '../_shared/agenda/scope.ts'
import { json } from '../_shared/anthropic.ts'
import { sameSecret } from '../_shared/secret.ts'
import { addDays, isCivilDate, toCivilDate } from '../_shared/watering/civil-date.ts'

export const DEFAULT_LIMIT = 20
export const MAX_LIMIT = 50
const MAX_EVENTS = 20
export const WRITE_DAYS = 7
const DEFAULT_GOAL_ML = 1500
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const SLOTS = { breakfast: 'BREAKFAST', lunch: 'LUNCH', dinner: 'DINNER' } as const
type MealType = keyof typeof SLOTS
const MEAL_TYPES = Object.keys(SLOTS) as MealType[]
const KINDS = ['vegetarian', 'meat', 'skipped']
const PLAN_MEALS = ['breakfast', 'lunch', 'snack', 'aperitif', 'dinner', 'pool', 'sport']
export const MAX_DAY_COUNT = 20
export const MAX_PLAN_ENTRIES = 30

export interface Deps {
  /** Secret attendu dans x-external-key : sans lui, tout est refusé. */
  externalKey: string | undefined
  /** Profil dont l'assistant lit et note les données. */
  profileId: string | undefined
  /** Faux : lecture seule (les écritures répondent 403 read_only). */
  allowWrites: boolean
  supabaseUrl: string
  serviceKey: string | undefined
  fetch: typeof fetch
  now?: () => Date
  log?: (message: string, data?: Record<string, unknown>) => void
}

class ApiError extends Error {
  readonly status: number
  /** Ce qui a posé problème, quand le code seul ne suffit pas à corriger la requête. */
  readonly detail: Record<string, unknown>

  constructor(status: number, code: string, detail: Record<string, unknown> = {}) {
    super(code)
    this.status = status
    this.detail = detail
  }
}

type Body = Record<string, unknown>

interface Context {
  url: URL
  /** Segment après la ressource (/shopping/lists → « lists »). */
  sub: string | undefined
  body: Body
}

function civilDate(value: unknown, fallback?: string): string {
  if (value == null && fallback) return fallback
  if (typeof value !== 'string' || !isCivilDate(value)) throw new ApiError(400, 'invalid_date')
  return value
}

/** Texte de recherche sans les caractères qui ont un sens dans un filtre PostgREST. */
function searchTerm(value: string): string {
  return value
    .replace(/[^\p{L}\p{N} '-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
}

/** Nom d'aliment comparable : sans majuscules, accents ni espaces en trop. */
function foodKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

function page(url: URL): { limit: number; offset: number } {
  const limit = Number(url.searchParams.get('limit') ?? DEFAULT_LIMIT)
  const offset = Number(url.searchParams.get('cursor') ?? 0)
  if (!Number.isInteger(limit) || limit < 1) throw new ApiError(400, 'invalid_limit')
  if (!Number.isInteger(offset) || offset < 0) throw new ApiError(400, 'invalid_cursor')
  return { limit: Math.min(limit, MAX_LIMIT), offset }
}

/** `rows` contient une ligne de plus que la page quand il en reste. */
function paged<T>(rows: T[], { limit, offset }: { limit: number; offset: number }) {
  return { items: rows.slice(0, limit), next_cursor: rows.length > limit ? String(offset + limit) : null }
}

function compact<T extends Record<string, unknown>>(row: T): Partial<T> {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value != null && !(Array.isArray(value) && value.length === 0))) as Partial<T>
}

export function createHandler(deps: Deps) {
  const now = deps.now ?? (() => new Date())
  const profile = deps.profileId!

  async function db(table: string, params: Record<string, string>, init?: RequestInit): Promise<Response> {
    return deps.fetch(`${deps.supabaseUrl}/rest/v1/${table}?${new URLSearchParams(params)}`, {
      ...init,
      headers: { apikey: deps.serviceKey!, authorization: `Bearer ${deps.serviceKey}`, 'content-type': 'application/json', ...init?.headers },
    })
  }

  async function read<T>(table: string, params: Record<string, string>): Promise<T[]> {
    const response = await db(table, params)
    if (!response.ok) throw new Error(`lecture ${table} : ${response.status}`)
    return (await response.json()) as T[]
  }

  /** Écrit une ligne et la renvoie ; une valeur refusée par la base (contrainte) est une requête invalide. */
  async function write<T>(table: string, row: Body | Body[], select: string, onConflict?: string): Promise<T> {
    const response = await db(table, onConflict ? { select, on_conflict: onConflict } : { select }, {
      method: 'POST',
      headers: { prefer: `return=representation${onConflict ? ',resolution=merge-duplicates' : ''}` },
      body: JSON.stringify(row),
    })
    if (response.status >= 400 && response.status < 500) throw new ApiError(400, 'invalid_body')
    if (!response.ok) throw new Error(`écriture ${table} : ${response.status}`)
    return ((await response.json()) as T[])[0]!
  }

  /** Jour d'une écriture : aujourd'hui (à Paris) ou l'un des 7 jours d'avant, pour que l'historique reste intact. */
  function recentDate(value: unknown): string {
    const date = civilDate(value)
    const today = toCivilDate(now())
    if (date > today || date < addDays(today, -WRITE_DAYS)) throw new ApiError(400, 'date_out_of_range')
    return date
  }

  async function mealsOn(date: string) {
    const [log, planned] = await Promise.all([
      read<{ slot: string; kind: string }>('meal_log', { select: 'slot,kind', profile_id: `eq.${profile}`, eaten_on: `eq.${date}` }),
      read<{ slot: string; recipes: { title: string } | null }>('meals', {
        select: 'slot,recipes(title)',
        meal_date: `eq.${date}`,
        people: `cs.{${profile}}`,
        order: 'slot.asc',
      }),
    ])
    return {
      log: Object.fromEntries(MEAL_TYPES.map((type) => [type, log.find((entry) => entry.slot === SLOTS[type])?.kind ?? null])),
      planned: planned.flatMap((meal) => (meal.recipes ? [{ meal_type: meal.slot.toLowerCase(), title: meal.recipes.title }] : [])),
    }
  }

  async function summary({ url }: Context) {
    const date = civilDate(url.searchParams.get('date'), toCivilDate(now()))
    const [meals, settings, water, weight, events] = await Promise.all([
      mealsOn(date),
      read<{ hydration_goal_ml: number; agenda_scope: string }>('user_settings', { select: 'hydration_goal_ml,agenda_scope', profile_id: `eq.${profile}` }),
      // Le jour est celui de Paris : on lit large, puis on garde les verres de ce jour-là.
      read<{ volume_ml: number; drunk_at: string }>('water_intakes', {
        select: 'volume_ml,drunk_at',
        profile_id: `eq.${profile}`,
        and: `(drunk_at.gte.${addDays(date, -1)}T00:00:00Z,drunk_at.lt.${addDays(date, 2)}T00:00:00Z)`,
      }),
      read<{ weight_kg: number }>('weight_entries', { select: 'weight_kg', profile_id: `eq.${profile}`, measured_on: `eq.${date}` }),
      read<{ title: string; location: string | null; all_day: boolean; starts_at: string; ends_at: string; start_date: string; end_date: string; calendar_sources: { owner_id: string } }>(
        'calendar_events',
        {
          select: 'title,location,all_day,starts_at,ends_at,start_date,end_date,calendar_sources(owner_id)',
          or: `(and(all_day.is.true,start_date.lte.${date},end_date.gt.${date}),and(all_day.is.false,starts_at.lt.${addDays(date, 2)}T00:00:00Z,ends_at.gte.${addDays(date, -1)}T00:00:00Z))`,
          limit: '500',
        },
      ),
    ])
    const scope = isAgendaScope(settings[0]?.agenda_scope) ? settings[0].agenda_scope : 'all'
    const occurrences = events
      .filter((event) => inScope(event.calendar_sources.owner_id, profile, scope))
      .map((event) => {
        const time: OccurrenceTime = event.all_day
          ? { allDay: true, startDate: event.start_date, endDate: event.end_date }
          : { allDay: false, startsAt: event.starts_at, endsAt: event.ends_at }
        return { ...time, title: event.title, location: event.location }
      })
    return {
      date,
      meals,
      water: {
        ml: water.filter((glass) => toCivilDate(glass.drunk_at) === date).reduce((total, glass) => total + glass.volume_ml, 0),
        goal_ml: settings[0]?.hydration_goal_ml ?? DEFAULT_GOAL_ML,
      },
      weight_kg: weight[0]?.weight_kg ?? null,
      events: occurrencesOn(occurrences, date)
        .slice(0, MAX_EVENTS)
        .map((event) => compact({ title: event.title, location: event.location, ...(event.allDay ? { all_day: true } : { start: event.startsAt, end: event.endsAt }) })),
    }
  }

  async function getMeals({ url }: Context) {
    const date = civilDate(url.searchParams.get('date'), toCivilDate(now()))
    return { date, ...(await mealsOn(date)) }
  }

  async function postMeal({ body }: Context) {
    const date = recentDate(body.date)
    const type = body.meal_type as MealType
    if (!MEAL_TYPES.includes(type) || !KINDS.includes(body.kind as string)) throw new ApiError(400, 'invalid_body')
    await write('meal_log', { profile_id: profile, eaten_on: date, slot: SLOTS[type], kind: body.kind, updated_at: now().toISOString() }, 'slot', 'profile_id,eaten_on,slot')
    return { ok: true, id: `${date}-${type}` }
  }

  async function getRecipes({ url }: Context) {
    const range = page(url)
    const fields = (url.searchParams.get('fields') ?? '').split(',')
    const q = searchTerm(url.searchParams.get('q') ?? '')
    const ingredients = (url.searchParams.get('ingredients') ?? '').split(',').map(searchTerm).filter(Boolean).slice(0, 10)
    const select = ['id,title,tags,servings,nutrition_per,kcal,protein_g,carbs_g,fat_g']
    if (fields.includes('notes')) select.push('notes')
    if (fields.includes('ingredients')) select.push('ingredients:recipe_ingredients(name,quantity,unit)')
    const params: Record<string, string> = { is_saved: 'eq.true', order: 'title.asc,id.asc', limit: String(range.limit + 1), offset: String(range.offset) }
    if (q) params.title = `ilike.*${q}*`
    if (ingredients.length > 0) {
      // Deuxième jointure, filtrée : la liste complète des ingrédients (fields=ingredients) reste entière.
      select.push('match:recipe_ingredients!inner(name)')
      params['match.or'] = `(${ingredients.map((name) => `name.ilike.*${name}*`).join(',')})`
    }
    type Recipe = Record<string, unknown> & { ingredients?: { name: string; quantity: number | null; unit: string | null }[] }
    const rows = await read<Recipe>('recipes', { ...params, select: select.join(',') })
    return paged(
      rows.map(({ match: _match, ingredients: list, ...recipe }) =>
        compact({ ...recipe, ingredients: list?.map((line) => [line.quantity, line.unit, line.name].filter((part) => part != null).join(' ')) }),
      ),
      range,
    )
  }

  async function shoppingList(id: unknown): Promise<{ id: string; name: string }> {
    if (id != null && (typeof id !== 'string' || !UUID.test(id))) throw new ApiError(400, 'invalid_list_id')
    const [list] = await read<{ id: string; name: string }>('shopping_lists', { select: 'id,name', order: 'updated_at.desc', limit: '1', ...(id ? { id: `eq.${id}` } : {}) })
    if (!list) throw new ApiError(404, 'not_found')
    return list
  }

  async function getShopping({ url, sub }: Context) {
    const range = page(url)
    const window = { limit: String(range.limit + 1), offset: String(range.offset) }
    if (sub === 'lists') return paged(await read('shopping_lists', { select: 'id,name', order: 'updated_at.desc,id.asc', ...window }), range)
    if (sub) throw new ApiError(404, 'not_found')
    const list = await shoppingList(url.searchParams.get('list_id'))
    const rows = await read<Body>('shopping_items', { select: 'id,name,quantity,unit', list_id: `eq.${list.id}`, checked: 'is.false', order: 'position.asc,id.asc', ...window })
    return { list, ...paged(rows.map(compact), range) }
  }

  async function postShopping({ body, sub }: Context) {
    if (sub) throw new ApiError(404, 'not_found')
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name) throw new ApiError(400, 'invalid_body')
    const list = await shoppingList(body.list_id)
    const items = await read<{ id: string; name: string; checked: boolean; position: number }>('shopping_items', { select: 'id,name,checked,position', list_id: `eq.${list.id}`, limit: '1000' })
    const existing = items.find((item) => !item.checked && item.name.trim().toLowerCase() === name.toLowerCase())
    if (existing) return { ok: true, id: existing.id, existing: true }
    const position = Math.max(-1, ...items.map((item) => item.position)) + 1
    const created = await write<{ id: string }>('shopping_items', { list_id: list.id, name, quantity: body.quantity ?? null, unit: body.unit ?? null, position, created_by: profile }, 'id')
    return { ok: true, id: created.id }
  }

  async function postWater({ body }: Context) {
    const volume = body.volume_ml
    if (!Number.isInteger(volume)) throw new ApiError(400, 'invalid_body')
    const row: Body = { profile_id: profile, volume_ml: volume }
    if (body.drunk_at != null) {
      const instant = typeof body.drunk_at === 'string' ? Date.parse(body.drunk_at) : NaN
      if (Number.isNaN(instant)) throw new ApiError(400, 'invalid_date')
      row.drunk_at = new Date(instant).toISOString()
      recentDate(toCivilDate(row.drunk_at as string))
      const [existing] = await read<{ id: string }>('water_intakes', { select: 'id', profile_id: `eq.${profile}`, drunk_at: `eq.${row.drunk_at}`, volume_ml: `eq.${volume}`, limit: '1' })
      if (existing) return { ok: true, id: existing.id, existing: true }
    }
    const created = await write<{ id: string }>('water_intakes', row, 'id')
    return { ok: true, id: created.id }
  }

  async function postWeight({ body }: Context) {
    const date = recentDate(body.date)
    if (typeof body.weight_kg !== 'number') throw new ApiError(400, 'invalid_body')
    const saved = await write<{ id: string }>('weight_entries', { profile_id: profile, measured_on: date, weight_kg: body.weight_kg, created_by: profile }, 'id', 'profile_id,measured_on')
    return { ok: true, id: saved.id }
  }

  async function getPlan({ url }: Context) {
    const range = page(url)
    const date = civilDate(url.searchParams.get('date'), toCivilDate(now()))
    const meal = url.searchParams.get('meal')
    if (meal != null && !PLAN_MEALS.includes(meal)) throw new ApiError(400, 'invalid_meal')
    const [period] = await read<{ id: string; start_date: string; end_date: string }>('food_periods', {
      select: 'id,start_date,end_date',
      profile_id: `eq.${profile}`,
      start_date: `lte.${date}`,
      end_date: `gte.${date}`,
      limit: '1',
    })
    if (!period) throw new ApiError(404, 'not_found')
    type Item = { id: string; meal: string; category: string; name: string; quantity: number | null; unit: string | null; allowed_occurrences: number; consumptions: { consumed_on: string }[] }
    const rows = await read<Item>('food_period_items', {
      select: 'id,meal,category,name,quantity,unit,allowed_occurrences,consumptions:food_consumptions(consumed_on)',
      period_id: `eq.${period.id}`,
      ...(meal ? { meal: `eq.${meal.toUpperCase()}` } : {}),
      order: 'position.asc,name.asc,id.asc',
      limit: String(range.limit + 1),
      offset: String(range.offset),
    })
    return {
      date,
      period: { start: period.start_date, end: period.end_date },
      ...paged(
        rows.map((item) =>
          compact({
            id: item.id,
            meal: item.meal.toLowerCase(),
            category: item.category,
            name: item.name,
            quantity: item.quantity,
            unit: item.unit,
            allowed: item.allowed_occurrences,
            used: item.consumptions.length,
            on_date: item.consumptions.filter((consumption) => consumption.consumed_on === date).length,
          }),
        ),
        range,
      ),
    }
  }

  async function postPlan({ body }: Context) {
    const date = recentDate(body.date)
    const entries: unknown[] = Array.isArray(body.items) ? body.items : [body]
    if (entries.length === 0 || entries.length > MAX_PLAN_ENTRIES) throw new ApiError(400, 'invalid_body')
    const wanted = entries.map((entry) => {
      const { item_id: id, meal, name, count } = (entry ?? {}) as Body
      const byId = typeof id === 'string' && UUID.test(id)
      const byName = id == null && typeof meal === 'string' && PLAN_MEALS.includes(meal) && typeof name === 'string' && foodKey(name) !== ''
      if ((!byId && !byName) || typeof count !== 'number' || !Number.isInteger(count) || count < 0 || count > MAX_DAY_COUNT) throw new ApiError(400, 'invalid_body')
      return byId ? { id, count } : { meal: (meal as string).toUpperCase(), name: name as string, count }
    })

    const [period] = await read<{ id: string }>('food_periods', { select: 'id', profile_id: `eq.${profile}`, start_date: `lte.${date}`, end_date: `gte.${date}`, limit: '1' })
    if (!period) throw new ApiError(404, 'not_found')
    type Item = { id: string; meal: string; name: string; allowed_occurrences: number; consumptions: { id: string; consumed_on: string; created_at: string }[] }
    const items = await read<Item>('food_period_items', {
      select: 'id,meal,name,allowed_occurrences,consumptions:food_consumptions(id,consumed_on,created_at)',
      period_id: `eq.${period.id}`,
      limit: '1000',
    })

    // Tout est vérifié avant la première écriture : un aliment introuvable n'en laisse passer aucun.
    const changes = wanted.map((entry) => {
      const item =
        'id' in entry
          ? items.find((candidate) => candidate.id === entry.id)
          : (items.find((candidate) => candidate.meal === entry.meal && candidate.name === entry.name) ??
            items.find((candidate) => candidate.meal === entry.meal && foodKey(candidate.name) === foodKey(entry.name)))
      if (!item) throw new ApiError(404, 'not_found', 'id' in entry ? { item_id: entry.id } : { meal: entry.meal.toLowerCase(), name: entry.name })
      return { item, count: entry.count }
    })
    if (new Set(changes.map((change) => change.item.id)).size < changes.length) throw new ApiError(400, 'invalid_body')

    const added: Body[] = []
    const removed: string[] = []
    const result = changes.map(({ item, count }) => {
      const onDate = item.consumptions.filter((consumption) => consumption.consumed_on === date).sort((a, b) => b.created_at.localeCompare(a.created_at))
      for (let missing = count - onDate.length; missing > 0; missing--) added.push({ item_id: item.id, consumed_on: date, created_by: profile })
      // Les plus récentes d'abord : ce sont celles qu'on vient de noter en trop.
      if (count < onDate.length) removed.push(...onDate.slice(0, onDate.length - count).map((consumption) => consumption.id))
      return { name: item.name, used: item.consumptions.length - onDate.length + count, allowed: item.allowed_occurrences }
    })
    if (added.length > 0) await write('food_consumptions', added, 'id')
    if (removed.length > 0) {
      const response = await db('food_consumptions', { id: `in.(${removed.join(',')})` }, { method: 'DELETE' })
      if (!response.ok) throw new Error(`suppression food_consumptions : ${response.status}`)
    }
    return { ok: true, items: result }
  }

  const routes: Record<string, (context: Context) => Promise<unknown>> = {
    'GET summary': summary,
    'GET meals': getMeals,
    'POST meals': postMeal,
    'GET recipes': getRecipes,
    'GET shopping': getShopping,
    'POST shopping': postShopping,
    'POST water': postWater,
    'POST weight': postWeight,
    'GET plan': getPlan,
    'POST plan': postPlan,
  }

  return async (request: Request): Promise<Response> => {
    if (!deps.externalKey || !sameSecret(request.headers.get('x-external-key'), deps.externalKey)) return json({ error: 'unauthorized' }, 401)
    try {
      if (!deps.profileId || !deps.serviceKey) throw new Error('EXTERNAL_PROFILE_ID ou clé de service absente')
      const url = new URL(request.url)
      const segments = url.pathname.split('/').filter(Boolean)
      const [resource = '', sub] = segments.slice(segments.lastIndexOf('external-life') + 1)
      const route = routes[`${request.method} ${resource}`]
      if (!route || (sub && resource !== 'shopping')) throw new ApiError(404, 'not_found')
      let body: Body = {}
      if (request.method !== 'GET') {
        if (!deps.allowWrites) throw new ApiError(403, 'read_only')
        const parsed: unknown = await request.json().catch(() => null)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new ApiError(400, 'invalid_json')
        body = parsed as Body
      }
      return json(await route({ url, sub, body }))
    } catch (error) {
      if (error instanceof ApiError) return json({ error: error.message, ...error.detail }, error.status)
      deps.log?.('external-life en erreur', { error: String(error) })
      return json({ error: 'server_error' }, 500)
    }
  }
}
