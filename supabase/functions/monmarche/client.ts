// Client de l'API interne de Mon Marché (non documentée, relevée au spike du 2026-11-28), sans dépendance Deno pour
// pouvoir être testé avec un fetch simulé.
//
// Sécurité : le mot de passe ne part que dans le corps du POST de connexion ; le jeton et le cookie de session ne vivent
// que dans l'instance (jamais renvoyés, stockés ni journalisés) ; aucun message d'erreur ne reprend un corps de réponse.
// Aucun appel de commande ni de paiement : le client s'arrête au créneau et au panier.

export const BASE_URL = 'https://www.mon-marche.fr'
export const SEARCH_URL = 'https://ac.cnstrc.com'
/** Clé publique de la recherche Constructor.io relevée au spike ; remplacée par celle trouvée sur le site si refusée. */
export const DEFAULT_CONSTRUCTOR_KEY = 'key_CyEfvRvhpdVG1Sfm'
const SEARCH_CLIENT = 'ciojs-client-2.45.0'
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
const TIMEOUT_MS = 15_000
/** Code renvoyé par l'ajout au panier quand le produit n'est pas disponible pour le créneau. */
export const UNAVAILABLE_CODE = 'E_ECOM_01_0012'
const KEY_PATTERN = /key_[A-Za-z0-9]{12,24}/
const MAX_SCRIPTS = 60

export type MonMarcheErrorCode = 'credentials' | 'session' | 'slot' | 'not_found' | 'search_key' | 'upstream'

const MESSAGES: Record<MonMarcheErrorCode, string> = {
  credentials: 'E-mail ou mot de passe Mon Marché refusé.',
  session: 'La session Mon Marché a expiré : reconnecte-toi.',
  slot: 'Ce créneau n’est plus disponible : choisis-en un autre.',
  not_found: 'Produit introuvable sur Mon Marché.',
  search_key: 'La recherche Mon Marché refuse notre clé : elle a sans doute changé.',
  upstream: 'Mon Marché ne répond pas comme prévu.',
}

/** Erreur typée : le message est toujours le nôtre, jamais une réponse de Mon Marché. */
export class MonMarcheError extends Error {
  readonly code: MonMarcheErrorCode
  readonly status: number | null

  constructor(code: MonMarcheErrorCode, status: number | null = null) {
    super(MESSAGES[code])
    this.name = 'MonMarcheError'
    this.code = code
    this.status = status
  }
}

export interface SearchResult {
  slug: string
  name: string
  bio: boolean
  labelRouge: boolean
  antiGaspi: boolean
  /** Fournisseur affiché par Mon Marché (« Biofrais (FL) »). */
  producer: string | null
  /** Photo du produit (https seulement). */
  image: string | null
}

export interface ProductDetail {
  /** Identifiant à mettre au panier (pas le slug). */
  id: string
  slug: string | null
  sku: string | null
  name: string
  /** Pays d'origine (« France », « Danemark »…), tel que Mon Marché l'écrit. */
  origin: string | null
  enabled: boolean
  availableQuantity: number | null
  shortage: string | null
  /** Prix de l'article, en centimes. */
  itemPrice: number | null
  /** Prix au kilo, au litre… en centimes (`unit` = `kg`, `l`…). */
  weightPrice: { weight: number | null; unitPrice: number | null; unit: string | null } | null
  /** `pieceWeight` (pièce de poids fixe) ou `arbitraryQuantity` (au poids). */
  itemDefinition: Record<string, unknown> | null
  granularity: unknown
  packSize: unknown
  /** Promo en cours : prix d'avant (centimes) et fin (ms) ; null sans réduction réelle. */
  promo: { originalPrice: number; until: number | null } | null
  /** Date de consommation annoncée (ms) et jours de fraîcheur garantis. */
  consumptionDate: number | null
  freshnessDays: number | null
}

export interface DeliverySlot {
  id: string
  from: number
  to: number
  /** Heure limite de commande (ms) : le créneau posé semble tenir jusque-là, sans garantie de stock. */
  orderUntil: number
}

export interface CartLine {
  id: string
  name: string
  quantity: number | null
  /** Total de la ligne, en centimes. */
  net: number | null
}

export interface Cart {
  products: CartLine[]
  /** Montants en centimes. */
  net: number | null
  shipping: number | null
  minOrderAmountReached: boolean | null
  slot: { from: number | null; to: number | null; orderUntil: number | null; validity: string | null } | null
}

export type AddStatus = 'added' | 'unavailable' | 'failed' | 'not_sent'

export interface AddResult {
  id: string
  status: AddStatus
}

/** Clé Constructor.io en cours, gardée d'un appel à l'autre tant que l'instance de la fonction vit. */
export interface KeyHolder {
  current: string
}

export interface ClientOptions {
  fetch: typeof fetch
  constructorKey?: KeyHolder
  now?: () => number
}

type Json = Record<string, unknown>

export function createMonMarcheClient(options: ClientOptions) {
  const doFetch = options.fetch
  const keyHolder = options.constructorKey ?? { current: DEFAULT_CONSTRUCTOR_KEY }
  const now = options.now ?? Date.now
  const searchClientId = crypto.randomUUID()
  let token: string | null = null
  let cookie: string | null = null
  /** Corps attendus par la pose du créneau, gardés depuis la dernière liste des créneaux. */
  let slotContext: { address: Json; zones: Map<string, { zone: Json; slot: Json }> } | null = null

  function request(url: string, init: RequestInit = {}): Promise<Response> {
    const headers: Record<string, string> = { 'User-Agent': USER_AGENT, Accept: 'application/json', 'Content-Type': 'application/json' }
    if (token) headers.Authorization = `Bearer ${token}`
    if (cookie) headers.Cookie = cookie
    return doFetch(url, { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => {
      throw new MonMarcheError('upstream')
    })
  }

  async function api(path: string, init: RequestInit = {}): Promise<Json> {
    if (!token) throw new MonMarcheError('session')
    const response = await request(`${BASE_URL}${path}`, init)
    if (response.status === 401 || response.status === 403) throw new MonMarcheError('session', response.status)
    if (!response.ok) throw new MonMarcheError('upstream', response.status)
    return readJson(response)
  }

  return {
    get signedIn() {
      return token !== null
    },

    async signin(email: string, password: string): Promise<void> {
      token = null
      cookie = null
      const response = await request(`${BASE_URL}/api/auth/signin`, { method: 'POST', body: JSON.stringify({ email, password }) })
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        await response.body?.cancel()
        throw new MonMarcheError('credentials', response.status)
      }
      if (!response.ok) {
        await response.body?.cancel()
        throw new MonMarcheError('upstream', response.status)
      }
      const body = await readJson(response)
      if (typeof body.accessToken !== 'string' || !body.accessToken) throw new MonMarcheError('upstream', response.status)
      token = body.accessToken
      cookie = sessionCookie(response.headers)
    },

    /** Recherche par nom : slug, nom, labels, fournisseur et photo (le prix de la recherche est périmé, lire le détail). */
    async searchProducts(query: string, limit = 20): Promise<SearchResult[]> {
      const search = (key: string) => {
        const stamp = now()
        const params = new URLSearchParams({ key, c: SEARCH_CLIENT, i: searchClientId, s: '1', num_results_per_page: String(limit), _dt: String(stamp) })
        return doFetch(`${SEARCH_URL}/search/${encodeURIComponent(query)}?${params}`, {
          headers: { 'User-Agent': USER_AGENT },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        }).catch(() => {
          throw new MonMarcheError('upstream')
        })
      }
      let response = await search(keyHolder.current)
      if (isRefused(response)) {
        await response.body?.cancel()
        const found = await discoverConstructorKey(doFetch)
        if (!found || found === keyHolder.current) throw new MonMarcheError('search_key', response.status)
        response = await search(found)
        if (isRefused(response)) {
          await response.body?.cancel()
          throw new MonMarcheError('search_key', response.status)
        }
        keyHolder.current = found
      }
      if (!response.ok) throw new MonMarcheError('upstream', response.status)
      const body = await readJson(response)
      const results = asArray(asObject(body.response).results)
      return results.flatMap((result) => {
        const data = asObject(result.data)
        const slug = str(data.id)
        const name = str(result.value)
        if (!slug || !name) return []
        const image = str(data.image_url)
        return [
          {
            slug,
            name,
            bio: data.is_bio === true,
            labelRouge: data.is_label_rouge === true,
            antiGaspi: data.is_antigaspi === true,
            producer: str(data.fournisseur),
            image: image?.startsWith('https://') ? image : null,
          },
        ]
      })
    },

    /** Détail d'un produit (sans connexion) : seule source du prix, de l'origine et de la disponibilité. */
    async getProduct(slug: string): Promise<ProductDetail> {
      const response = await request(`${BASE_URL}/api/articleDetailBySlug/${encodeURIComponent(slug)}`)
      if (response.status === 404) {
        await response.body?.cancel()
        throw new MonMarcheError('not_found', 404)
      }
      if (!response.ok) throw new MonMarcheError('upstream', response.status)
      const product = toProduct(await readJson(response), slug)
      if (!product) throw new MonMarcheError('upstream', response.status)
      return product
    },

    async myUsualProducts(): Promise<ProductDetail[]> {
      const body = await api('/api/account/top-products')
      return asArray(body.items).flatMap((item) => toProduct(item, null) ?? [])
    },

    /** Créneaux libres à l'adresse du compte (la première), triés par début. */
    async listDeliverySlots(): Promise<DeliverySlot[]> {
      const addresses = asArray((await api('/api/account/addresses')).items)
      const address = addresses[0]
      if (!address) throw new MonMarcheError('slot')
      const components = asObject(address.addressComponents)
      const body = await api('/api/addresses/deliverySlots2', {
        method: 'POST',
        body: JSON.stringify({ postalCode: components.postalCode, countryCode: components.countryCode, location: address.location }),
      })
      const zones = new Map<string, { zone: Json; slot: Json }>()
      const slots: DeliverySlot[] = []
      const at = now()
      for (const zone of asArray(body.deliveryZones)) {
        for (const slot of asArray(zone.deliverySlots)) {
          const parsed = toSlot(slot)
          if (!parsed || slot.isFull || slot.isExpired || slot.isExcluded || parsed.orderUntil <= at) continue
          zones.set(parsed.id, { zone, slot })
          slots.push(parsed)
        }
      }
      slotContext = { address, zones }
      return slots.sort((a, b) => a.from - b.from)
    },

    /** Pose le créneau sur le panier (avant tout ajout). Créneau absent, plein ou refusé → erreur `slot`. */
    async setDeliverySlot(id: string): Promise<void> {
      if (!slotContext?.zones.has(id)) await this.listDeliverySlots()
      const found = slotContext!.zones.get(id)
      if (!found) throw new MonMarcheError('slot')
      const { deliverySlots: _slots, ...zone } = found.zone
      const address = slotContext!.address
      try {
        await api('/api/cart/delivery2', {
          method: 'PATCH',
          body: JSON.stringify({
            timeSlot: found.slot,
            delivery: {
              note: address.note ?? '',
              address: { formattedAddress: address.formattedAddress, location: address.location, addressComponents: address.addressComponents },
              deliveryZone: zone,
            },
            reasonForChange: 'new address',
          }),
        })
      } catch (error) {
        if (error instanceof MonMarcheError && error.code === 'upstream' && error.status !== null && error.status < 500) {
          throw new MonMarcheError('slot', error.status)
        }
        throw error
      }
    },

    async viewCart(): Promise<Cart> {
      return toCart(await api('/api/cart'))
    },

    /**
     * Ajoute un seul produit : l'ajout groupé de Mon Marché est tout-ou-rien (un produit indisponible fait tout échouer).
     * Session expirée → erreur `session` (l'appelant arrête l'envoi) ; autre refus → statut de la ligne.
     */
    async addToCart(id: string, quantity: number): Promise<AddResult> {
      if (!token) throw new MonMarcheError('session')
      const response = await request(`${BASE_URL}/api/cart/products`, { method: 'PATCH', body: JSON.stringify({ products: [{ id, quantity }] }) })
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel()
        throw new MonMarcheError('session', response.status)
      }
      if (response.ok) {
        await response.body?.cancel()
        return { id, status: 'added' }
      }
      const body = await readJson(response).catch(() => ({}) as Json)
      return { id, status: body.code === UNAVAILABLE_CODE ? 'unavailable' : 'failed' }
    },

    /** Ajoute les lignes une par une, dans l'ordre ; une session expirée laisse les suivantes « non envoyées ». */
    async addEach(lines: { id: string; quantity: number }[]): Promise<{ results: AddResult[]; interrupted: MonMarcheErrorCode | null }> {
      const results: AddResult[] = []
      for (const [index, line] of lines.entries()) {
        try {
          results.push(await this.addToCart(line.id, line.quantity))
        } catch (error) {
          if (!(error instanceof MonMarcheError)) throw error
          for (const rest of lines.slice(index)) results.push({ id: rest.id, status: 'not_sent' })
          return { results, interrupted: error.code }
        }
      }
      return { results, interrupted: null }
    },
  }
}

export type MonMarcheClient = ReturnType<typeof createMonMarcheClient>

/**
 * Cherche la clé Constructor.io sur le site : page d'accueil (HTML et configuration intégrée), puis ses scripts, puis
 * les morceaux chargés à la demande qu'ils citent (manifeste Next.js…). Null si aucune trouvée.
 */
export async function discoverConstructorKey(doFetch: typeof fetch): Promise<string | null> {
  const get = async (url: string) => {
    try {
      const response = await doFetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) })
      if (!response.ok) {
        await response.body?.cancel()
        return null
      }
      return await response.text()
    } catch {
      return null
    }
  }
  const html = await get(`${BASE_URL}/`)
  if (html === null) return null
  const inline = html.match(KEY_PATTERN)
  if (inline) return inline[0]
  const queue = scriptUrls(html)
  const seen = new Set(queue)
  for (let i = 0; i < queue.length && i < MAX_SCRIPTS; i++) {
    const js = await get(queue[i])
    if (js === null) continue
    const key = js.match(KEY_PATTERN)
    if (key) return key[0]
    for (const chunk of chunkUrls(js)) {
      if (!seen.has(chunk)) {
        seen.add(chunk)
        queue.push(chunk)
      }
    }
  }
  return null
}

function scriptUrls(html: string): string[] {
  const urls = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((match) => absolute(match[1]))
  return [...new Set(urls.filter((url): url is string => url !== null))]
}

function chunkUrls(js: string): string[] {
  const paths = [...js.matchAll(/(?:\/_next\/)?static\/chunks\/[\w\-./[\]%]+?\.js/g)].map((match) =>
    absolute(match[0].startsWith('/_next/') ? match[0] : `/_next/${match[0]}`),
  )
  return paths.filter((url): url is string => url !== null)
}

function absolute(path: string): string | null {
  try {
    const url = new URL(path, BASE_URL)
    return url.origin === BASE_URL ? url.href : null
  } catch {
    return null
  }
}

function isRefused(response: Response): boolean {
  return response.status === 401 || response.status === 403
}

/** Cookie `session` posé à la connexion, renvoyé tel quel aux appels suivants. */
function sessionCookie(headers: Headers): string | null {
  const all = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : []
  const pairs = all.map((line) => line.split(';')[0].trim()).filter((pair) => pair.includes('='))
  return pairs.length ? pairs.join('; ') : null
}

async function readJson(response: Response): Promise<Json> {
  const body = await response.json().catch(() => {
    throw new MonMarcheError('upstream', response.status)
  })
  return asObject(body)
}

function toProduct(raw: Json, slug: string | null): ProductDetail | null {
  const id = str(raw.id)
  const name = str(raw.name)
  if (!id || !name) return null
  const weight = asObject(raw.weightPrice)
  const promo = asObject(raw.promo)
  const itemPrice = num(raw.itemPrice)
  const originalPrice = num(promo.itemOriginalPrice)
  return {
    id,
    slug: str(raw.slug) ?? slug,
    sku: str(raw.sku),
    name,
    origin: str(raw.origin),
    enabled: raw.enabled === true,
    availableQuantity: num(raw.availableQuantity),
    shortage: str(raw.shortage),
    itemPrice,
    weightPrice: raw.weightPrice ? { weight: num(weight.weight), unitPrice: num(weight.unitPrice), unit: str(weight.unit) } : null,
    itemDefinition: raw.itemDefinition && typeof raw.itemDefinition === 'object' ? (raw.itemDefinition as Json) : null,
    granularity: raw.granularity ?? null,
    packSize: raw.packSize ?? null,
    promo:
      promo.active === true && originalPrice !== null && itemPrice !== null && originalPrice > itemPrice
        ? { originalPrice, until: num(asObject(promo.conditions).endDate) }
        : null,
    consumptionDate: num(raw.consumptionDate),
    freshnessDays: num(raw.freshnessWarranty),
  }
}

function toSlot(raw: Json): DeliverySlot | null {
  const id = str(raw.id)
  const from = num(raw.from)
  const to = num(raw.to)
  const orderUntil = num(raw.orderUntil)
  return id && from !== null && to !== null && orderUntil !== null ? { id, from, to, orderUntil } : null
}

function toCart(raw: Json): Cart {
  const quotation = asObject(asObject(raw.price).quotation)
  const delivery = raw.delivery ? asObject(raw.delivery) : null
  const timeSlot = asObject(delivery?.timeSlot)
  return {
    products: asArray(raw.products).flatMap((line) => {
      const id = str(line.id)
      if (!id) return []
      const q2 = asObject(line.quotation2)
      const quantity = num(asObject(q2.count).quantity) ?? num(asObject(line.quotation).count)
      return [{ id, name: str(line.name) ?? '', quantity, net: num(asObject(q2.totals).net) }]
    }),
    net: num(quotation.net),
    shipping: num(quotation.shipping),
    minOrderAmountReached: typeof raw.minOrderAmountReached === 'boolean' ? raw.minOrderAmountReached : null,
    slot: delivery
      ? { from: num(timeSlot.from), to: num(timeSlot.to), orderUntil: num(timeSlot.orderUntil), validity: str(delivery.timeSlotValidity) }
      : null,
  }
}

function asObject(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {}
}

function asArray(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter((item): item is Json => !!item && typeof item === 'object') : []
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
