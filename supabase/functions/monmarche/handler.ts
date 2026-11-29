// Logique de la fonction monmarche, indépendante de Deno pour pouvoir être testée.
//
// POST { action, ... } → 200 { ... } | 4xx/5xx { error: message lisible, code? }
//   search   { query }                                   → { products: [SearchResult] }
//   products { slugs }                                   → { products: [ProductDetail | null] } (null : introuvable)
//   slots    { email, password }                         → { slots: [{ id, from, to, orderUntil }] }
//   usual    { email, password }                         → { products: [ProductDetail] }
//   cart     { email, password }                         → { cart }
//   fill     { email, password, slotId, lines: [{ id, quantity }] }
//            → { results: [{ id, status }], interrupted: code | null, cart | null }
//            fusion : un produit déjà au panier en quantité suffisante n'est pas renvoyé (voir mergeWithCart)
//   pick     { item, candidates: [{ id, name, packaging? }] } → { id: string | null } (départage par le modèle, voir pick.ts)
//            402 { error, code: 'budget' } si le budget IA du mois est atteint : le modèle n'est pas appelé.
//
// Les identifiants Mon Marché arrivent à chaque appel (corps du POST) : la fonction se connecte, fait l'action et oublie
// le jeton. Ni le corps, ni une erreur, ni une réponse de Mon Marché ne passent au journal. `pick` ne lit pas ces
// identifiants : seule action qui appelle le modèle, sa consommation est enregistrée dans llm_usage (mode `pick`).

import { CORS_HEADERS, HttpError, json, misconfigured } from '../_shared/anthropic.ts'
import type { SignedInCheck } from '../_shared/auth.ts'
import type { BudgetCheck } from '../_shared/budget.ts'
import { trackUsage, type RecordUsage } from '../_shared/usage.ts'
import {
  createMonMarcheClient,
  MonMarcheError,
  type AddResult,
  type Cart,
  type KeyHolder,
  type MonMarcheClient,
  type MonMarcheErrorCode,
} from './client.ts'
import { parsePickInput, pickCandidate, type PickInput } from './pick.ts'

export const MAX_LINES = 150
export const MAX_SLUGS = 30

export interface Deps {
  fetch: typeof fetch
  isSignedIn: SignedInCheck
  constructorKey: KeyHolder
  log?: (message: string, data?: Record<string, unknown>) => void
  createClient?: (deps: Deps) => MonMarcheClient
  /** Clé du modèle, pour `pick` seulement. */
  apiKey?: string
  model?: string
  /** Fetch des appels au modèle (`fetch` par défaut). */
  fetchModel?: typeof fetch
  recordUsage?: RecordUsage
  checkBudget?: BudgetCheck
}

interface FillInputLine {
  id: string
  quantity: number
}

interface Credentials {
  email: string
  password: string
}

type Input =
  | { action: 'search'; query: string }
  | { action: 'products'; slugs: string[] }
  | ({ action: 'slots' | 'usual' | 'cart' } & Credentials)
  | ({ action: 'fill'; slotId: string; lines: FillInputLine[] } & Credentials)
  | ({ action: 'pick' } & PickInput)

const STATUS: Record<MonMarcheErrorCode, number> = {
  credentials: 422,
  session: 422,
  slot: 409,
  not_found: 404,
  search_key: 503,
  upstream: 502,
}

export function createHandler(deps: Deps) {
  const makeClient = deps.createClient ?? ((d: Deps) => createMonMarcheClient({ fetch: d.fetch, constructorKey: d.constructorKey }))
  return async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS })
    if (request.method !== 'POST') return json({ error: 'Méthode non autorisée.' }, 405)
    const signedIn = await deps.isSignedIn(request.headers.get('authorization'))
    if (!signedIn) return json({ error: 'Connexion requise.' }, 401)
    let input: Input
    try {
      input = parseInput(await request.json())
    } catch (error) {
      return json({ error: error instanceof HttpError ? error.message : 'Requête invalide.' }, error instanceof HttpError ? error.status : 400)
    }
    if (input.action === 'pick') return pick(input, deps, typeof signedIn === 'string' ? signedIn : null)
    const started = Date.now()
    try {
      const body = await run(input, makeClient(deps))
      deps.log?.('mon marché : réussi', { action: input.action, ms: Date.now() - started })
      return json(body)
    } catch (error) {
      if (error instanceof MonMarcheError) {
        deps.log?.('mon marché : refusé', { action: input.action, code: error.code, status: error.status })
        return json({ error: error.message, code: error.code }, STATUS[error.code])
      }
      deps.log?.('mon marché : erreur', { action: input.action, error: error instanceof Error ? error.name : typeof error })
      return json({ error: 'L’échange avec Mon Marché a échoué.' }, 500)
    }
  }
}

async function pick(input: PickInput, deps: Deps, userId: string | null): Promise<Response> {
  const started = Date.now()
  const tracked = trackUsage(deps.fetchModel ?? deps.fetch, deps.model)
  let ok = false
  try {
    const overBudget = await deps.checkBudget?.()
    if (overBudget) {
      deps.log?.('départage : budget atteint')
      return json({ error: overBudget, code: 'budget' }, 402)
    }
    if (!deps.apiKey) throw misconfigured()
    const id = await pickCandidate(input, { apiKey: deps.apiKey, model: deps.model, fetch: tracked.fetch })
    ok = true
    deps.log?.('départage : réussi', { candidates: input.candidates.length, picked: id !== null, ms: Date.now() - started })
    return json({ id })
  } catch (error) {
    if (error instanceof HttpError) {
      deps.log?.('départage : refusé', { status: error.status, message: error.message })
      return json({ error: error.message, code: 'model', ...(error.detail ? { detail: error.detail } : {}) }, error.status)
    }
    deps.log?.('départage : erreur', { error: error instanceof Error ? error.name : typeof error })
    return json({ error: 'Le départage des produits a échoué.', code: 'model' }, 500)
  } finally {
    const total = tracked.total()
    if (total) await deps.recordUsage?.({ user_id: userId, mode: 'pick', ok, ...total })
  }
}

async function run(input: Exclude<Input, { action: 'pick' }>, client: MonMarcheClient): Promise<unknown> {
  switch (input.action) {
    case 'search':
      return { products: await client.searchProducts(input.query) }
    case 'products': {
      const products = []
      for (const slug of input.slugs) {
        try {
          products.push(await client.getProduct(slug))
        } catch (error) {
          if (!(error instanceof MonMarcheError && error.code === 'not_found')) throw error
          products.push(null)
        }
      }
      return { products }
    }
    case 'slots':
      await client.signin(input.email, input.password)
      return { slots: await client.listDeliverySlots() }
    case 'usual':
      await client.signin(input.email, input.password)
      return { products: await client.myUsualProducts() }
    case 'cart':
      await client.signin(input.email, input.password)
      return { cart: await client.viewCart() }
    case 'fill': {
      await client.signin(input.email, input.password)
      await client.setDeliverySlot(input.slotId)
      const { send, kept } = mergeWithCart(input.lines, await client.viewCart())
      const { results, interrupted } = await client.addEach(send)
      const cart = interrupted ? null : await client.viewCart()
      return { results: [...kept, ...results], interrupted, cart }
    }
  }
}

/**
 * Fusion avec le panier : `addToCart` remplace la quantité au lieu de l'additionner. Un produit déjà au panier
 * en quantité suffisante n'est pas renvoyé (rien ne baisse, rien n'est retiré) et compte comme ajouté ; les autres
 * partent avec la quantité demandée. Relancer un envoi interrompu ne double donc rien.
 */
export function mergeWithCart(lines: FillInputLine[], cart: Cart): { send: FillInputLine[]; kept: AddResult[] } {
  const inCart = new Map(cart.products.map((p) => [p.id, p.quantity ?? 0]))
  const send: FillInputLine[] = []
  const kept: AddResult[] = []
  for (const line of lines) {
    if ((inCart.get(line.id) ?? 0) >= line.quantity) kept.push({ id: line.id, status: 'added' })
    else send.push(line)
  }
  return { send, kept }
}

export function parseInput(body: unknown): Input {
  const raw = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  switch (raw.action) {
    case 'search': {
      const query = text(raw.query, 100)
      if (!query) throw new HttpError('Recherche vide.', 400)
      return { action: 'search', query }
    }
    case 'products': {
      const slugs = Array.isArray(raw.slugs) ? raw.slugs.map((slug) => text(slug, 200)) : []
      if (!slugs.length || slugs.some((slug) => !slug)) throw new HttpError('Produits invalides.', 400)
      if (slugs.length > MAX_SLUGS) throw new HttpError(`${MAX_SLUGS} produits au plus.`, 413)
      return { action: 'products', slugs: slugs as string[] }
    }
    case 'slots':
    case 'usual':
    case 'cart':
      return { action: raw.action, ...credentials(raw) }
    case 'fill': {
      const creds = credentials(raw)
      const slotId = text(raw.slotId, 100)
      if (!slotId) throw new HttpError('Créneau manquant.', 400)
      const lines = Array.isArray(raw.lines) ? raw.lines : []
      if (!lines.length) throw new HttpError('Rien à envoyer.', 400)
      if (lines.length > MAX_LINES) throw new HttpError(`${MAX_LINES} articles au plus.`, 413)
      return { action: 'fill', ...creds, slotId, lines: lines.map(line) }
    }
    case 'pick':
      return { action: 'pick', ...parsePickInput(raw) }
    default:
      throw new HttpError('Action inconnue.', 400)
  }
}

function credentials(raw: Record<string, unknown>): Credentials {
  const email = text(raw.email, 254)
  const password = typeof raw.password === 'string' && raw.password.length <= 200 ? raw.password : ''
  if (!email || !password) throw new HttpError('E-mail et mot de passe Mon Marché requis.', 400)
  return { email, password }
}

function line(value: unknown): { id: string; quantity: number } {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const id = text(raw.id, 100)
  const quantity = raw.quantity
  if (!id || typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
    throw new HttpError('Article invalide.', 400)
  }
  return { id, quantity }
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed && trimmed.length <= max ? trimmed : null
}
