// Envoi d'une liste de courses vers le panier Mon Marché : lecture des réponses de la fonction monmarche,
// préparation des lignes (produit mémorisé, nouveau, remplaçant, introuvable), lignes à mettre au panier et récap.

import { cartLines, cartQuantity, comparablePrice, rankCandidates, type CartLine, type CartQuantity, type MmItemDefinition, type MmProduct } from './monmarcheMatch'
import { productKey, type ShoppingItem } from './shopping'

export interface MmCredentials {
  email: string
  password: string
}

export interface MmSearchHit {
  slug: string
  name: string
  bio?: boolean
  labelRouge?: boolean
  antiGaspi?: boolean
  producer?: string | null
  image?: string | null
}

export interface MmSlot {
  id: string
  /** Début et fin de livraison, heure limite de commande (ms). */
  from: number
  to: number
  orderUntil: number
}

export interface FillLine {
  id: string
  quantity: number
}

export type AddStatus = 'added' | 'unavailable' | 'failed' | 'not_sent'

export interface FillResult {
  results: { id: string; status: AddStatus }[]
  /** Code de l'erreur qui a arrêté l'envoi (`session`, `slot`…), null s'il est allé au bout. */
  interrupted: string | null
  /** Montants en centimes ; null si le panier n'a pas été relu. */
  cart: {
    net: number | null
    shipping: number | null
    minOrderAmountReached: boolean | null
  } | null
}

/** Ligne de `monmarche_products`. */
export interface MemorizedProduct {
  product_key: string
  mm_product_id: string
  mm_slug: string
  mm_label: string
}

// ---------------------------------------------------------------------------
// Lecture des réponses de la fonction

type Json = Record<string, unknown>

const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {})
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

export function parseSearch(data: unknown): MmSearchHit[] {
  return list(obj(data).products).flatMap((p) => {
    const hit = obj(p)
    const slug = str(hit.slug)
    const name = str(hit.name)
    if (!slug || !name) return []
    const image = str(hit.image)
    return [
      {
        slug,
        name,
        bio: hit.bio === true,
        labelRouge: hit.labelRouge === true,
        antiGaspi: hit.antiGaspi === true,
        producer: str(hit.producer),
        image: image?.startsWith('https://') ? image : null,
      },
    ]
  })
}

/** Détail produit renvoyé par la fonction → forme attendue par `monmarcheMatch`. */
export function toProduct(raw: unknown): MmProduct | null {
  const p = obj(raw)
  const id = str(p.id)
  const name = str(p.name)
  if (!id || !name) return null
  const wp = obj(p.weightPrice)
  const unitPrice = num(wp.unitPrice)
  const unit = str(wp.unit)
  const def = obj(p.itemDefinition)
  const weight = obj(def.weight)
  const itemDefinition: MmItemDefinition | undefined = str(def.type)
    ? {
        type: str(def.type)!,
        ...(num(weight.value) !== null && str(weight.unit) ? { weight: { value: num(weight.value)!, unit: str(weight.unit)! } } : {}),
      }
    : undefined
  const promo = obj(p.promo)
  const originalPrice = num(promo.originalPrice)
  return {
    id,
    name,
    slug: str(p.slug) ?? undefined,
    origin: str(p.origin),
    enabled: p.enabled !== false,
    itemPrice: num(p.itemPrice) ?? undefined,
    weightPrice: unitPrice !== null && unit ? { weight: num(wp.weight) ?? 0, unitPrice, unit } : null,
    itemDefinition,
    packSize: num(p.packSize) ?? undefined,
    availableQuantity: num(p.availableQuantity) ?? undefined,
    promo: originalPrice !== null ? { originalPrice, until: num(promo.until) } : null,
    consumptionDate: num(p.consumptionDate),
    freshnessDays: num(p.freshnessDays),
  }
}

export function parseProducts(data: unknown): (MmProduct | null)[] {
  return list(obj(data).products).map(toProduct)
}

export function parseSlots(data: unknown): MmSlot[] {
  return list(obj(data).slots)
    .flatMap((s) => {
      const id = str(obj(s).id)
      const from = num(obj(s).from)
      const to = num(obj(s).to)
      const orderUntil = num(obj(s).orderUntil)
      return id && from !== null && to !== null && orderUntil !== null ? [{ id, from, to, orderUntil }] : []
    })
    .sort((a, b) => a.from - b.from)
}

const STATUSES = new Set<AddStatus>(['added', 'unavailable', 'failed', 'not_sent'])

export function parseFillResult(data: unknown): FillResult {
  const d = obj(data)
  const results = list(d.results).flatMap((r) => {
    const id = str(obj(r).id)
    const status = obj(r).status as AddStatus
    return id && STATUSES.has(status) ? [{ id, status }] : []
  })
  const cart = d.cart && typeof d.cart === 'object' ? obj(d.cart) : null
  return {
    results,
    interrupted: str(d.interrupted),
    cart: cart && {
      net: num(cart.net),
      shipping: num(cart.shipping),
      minOrderAmountReached: typeof cart.minOrderAmountReached === 'boolean' ? cart.minOrderAmountReached : null,
    },
  }
}

// ---------------------------------------------------------------------------
// Préparation des lignes

/**
 * `memorized` : produit déjà retenu par le foyer, disponible (pas de revue) ;
 * `new` : produit proposé pour un article jamais envoyé (à valider) ;
 * `replacement` : le produit retenu est indisponible, un remplaçant est proposé (à valider) ;
 * `not_found` : aucun produit disponible (pas envoyé).
 */
export type LineKind = 'memorized' | 'new' | 'replacement' | 'not_found'

export interface PreparedLine {
  item: ShoppingItem
  key: string
  kind: LineKind
  /** Choix mémorisé du foyer, s'il existe (même indisponible). */
  memorized: MemorizedProduct | null
  /** Candidats disponibles, du meilleur au moins bon (le choix compris). Vide tant qu'on n'a pas cherché. */
  candidates: MmProduct[]
  /** Produit qui partira au panier ; null = article non envoyé. */
  choice: MmProduct | null
  /** Le choix sera mémorisé pour le foyer à l'envoi. */
  remember: boolean
  /** Nombre d'unités réglé à la main ; absent = calculé d'après la quantité de la liste. */
  units?: number
}

export interface SearchDeps {
  search: (query: string) => Promise<MmSearchHit[]>
  products: (slugs: string[]) => Promise<(MmProduct | null)[]>
  pick: (item: string, candidates: { id: string; name: string; packaging?: string }[]) => Promise<string | null>
}

/** Résultats de recherche lus en détail pour chaque article : assez pour choisir, peu d'appels. */
export const CANDIDATES_PER_ITEM = 8

export interface Candidates {
  ranked: MmProduct[]
  /** Le départage par l'IA a échoué (budget, réseau) : le premier candidat est gardé. */
  pickFailed: boolean
}

function packaging(product: MmProduct): string | undefined {
  const weight = product.itemDefinition?.weight
  if (weight) return `${weight.value} ${weight.unit}${product.packSize && product.packSize > 1 ? ` × ${product.packSize}` : ''}`
  return product.packSize && product.packSize > 1 ? `${product.packSize} pièces` : undefined
}

/**
 * Candidats disponibles pour un article, classés (règle 4) ; à égalité parfaite, l'IA choisit celui qui
 * correspond le mieux au nom de l'article et il passe en tête.
 */
const words = (text: string) => productKey(text).split(/[^a-z0-9]+/).filter((w) => w.length >= 3)

/**
 * La recherche Mon Marché répond toujours, même sans rapport (« Licorne » → terrines) : on ne garde que les
 * produits dont le nom contient au moins un mot de l'article. Un article sans mot de 3 lettres n'est pas filtré.
 */
export function isRelevant(query: string, productName: string): boolean {
  const wanted = words(query)
  if (wanted.length === 0) return true
  const name = new Set(words(productName))
  return wanted.some((w) => name.has(w))
}

export async function findCandidates(name: string, usualIds: readonly string[], deps: SearchDeps): Promise<Candidates> {
  const hits = (await deps.search(name)).filter((h) => isRelevant(name, h.name)).slice(0, CANDIDATES_PER_ITEM)
  if (hits.length === 0) return { ranked: [], pickFailed: false }
  const details = await deps.products(hits.map((h) => h.slug))
  const products = details.flatMap((p, i) => {
    if (!p) return []
    const hit = hits[i]
    const { bio, labelRouge, antiGaspi, producer, image } = hit
    return [{ ...p, slug: p.slug ?? hit.slug, bio, labelRouge, antiGaspi, producer, image }]
  })
  const { ranked, tied } = rankCandidates(products, usualIds)
  const order = ranked.map((c) => c.product)
  if (tied.length < 2) return { ranked: order, pickFailed: false }
  try {
    const picked = await deps.pick(
      name,
      tied.map((c) => ({
        id: c.product.id,
        name: c.product.name,
        packaging: packaging(c.product),
      })),
    )
    const winner = order.find((p) => p.id === picked)
    return {
      ranked: winner ? [winner, ...order.filter((p) => p !== winner)] : order,
      pickFailed: false,
    }
  } catch {
    return { ranked: order, pickFailed: true }
  }
}

export interface Prepared {
  lines: PreparedLine[]
  pickFailed: boolean
}

/**
 * Prépare chaque article non coché : produit mémorisé relu (disponible → envoyé sans revue), sinon recherche
 * et proposition. `onProgress` reçoit le nombre d'articles traités.
 */
export async function prepareLines(
  items: readonly ShoppingItem[],
  memorized: readonly MemorizedProduct[],
  usualIds: readonly string[],
  deps: SearchDeps,
  onProgress?: (done: number) => void,
): Promise<Prepared> {
  const byKey = new Map(memorized.map((m) => [m.product_key, m]))
  const lines: PreparedLine[] = []
  let pickFailed = false
  for (const item of items) {
    const key = productKey(item.name)
    const mem = byKey.get(key) ?? null
    const known = mem ? (await deps.products([mem.mm_slug]))[0] : null
    if (mem && known && known.enabled !== false) {
      const product = { ...known, slug: known.slug ?? mem.mm_slug }
      lines.push({
        item,
        key,
        kind: 'memorized',
        memorized: mem,
        candidates: [product],
        choice: product,
        remember: false,
      })
    } else {
      const found = await findCandidates(item.name, usualIds, deps)
      pickFailed ||= found.pickFailed
      const choice = found.ranked[0] ?? null
      const kind: LineKind = !choice ? 'not_found' : mem ? 'replacement' : 'new'
      lines.push({
        item,
        key,
        kind,
        memorized: mem,
        candidates: found.ranked,
        choice,
        remember: kind === 'new',
      })
    }
    onProgress?.(lines.length)
  }
  return { lines, pickFailed }
}

/** Lignes qui demandent une décision à l'écran de revue. */
export const needsReview = (line: PreparedLine) => line.kind !== 'memorized'

/** Produits à mémoriser pour le foyer à l'envoi. */
export function memoryRows(lines: readonly PreparedLine[]): MemorizedProduct[] {
  return lines.flatMap((l) =>
    l.remember && l.choice?.slug
      ? [
          {
            product_key: l.key,
            mm_product_id: l.choice.id,
            mm_slug: l.choice.slug,
            mm_label: l.choice.name,
          },
        ]
      : [],
  )
}

/** Lignes de panier (deux articles vers le même produit : une ligne, besoins additionnés). */
export function planCart(lines: readonly PreparedLine[]): CartLine[] {
  return cartLines(
    lines.flatMap((l) =>
      l.choice
        ? [
            {
              itemId: l.item.id,
              quantity: l.item.quantity,
              unit: l.item.unit,
              units: l.units,
              product: l.choice,
            },
          ]
        : [],
    ),
  )
}

export const fillLines = (cart: readonly CartLine[]): FillLine[] => cart.map((c) => ({ id: c.product.id, quantity: c.quantity.quantity }))

// ---------------------------------------------------------------------------
// Récap

export type NotAddedReason = 'not_found' | 'skipped' | 'unavailable' | 'failed' | 'not_sent'

export interface Summary {
  added: CartLine[]
  notAdded: { name: string; reason: NotAddedReason }[]
  /** Articles dont le produit mémorisé était indisponible et qui sont partis avec un remplaçant. */
  replacements: { name: string; product: string }[]
  /** Quantités arrondies au conditionnement, ou forcées à 1. */
  adjusted: CartLine[]
}

export function summarize(lines: readonly PreparedLine[], cart: readonly CartLine[], result: FillResult): Summary {
  const status = new Map(result.results.map((r) => [r.id, r.status]))
  const names = new Map(lines.map((l) => [l.item.id, l.item.name]))
  const added = cart.filter((c) => status.get(c.product.id) === 'added')
  const addedItems = new Set(added.flatMap((c) => c.itemIds))
  const notAdded = [
    ...lines
      .filter((l) => !l.choice)
      .map((l) => ({
        name: l.item.name,
        reason: (l.kind === 'not_found' ? 'not_found' : 'skipped') as NotAddedReason,
      })),
    ...cart
      .filter((c) => status.get(c.product.id) !== 'added')
      .flatMap((c) =>
        c.itemIds.map((id) => ({
          name: names.get(id) ?? '',
          reason: (status.get(c.product.id) ?? 'not_sent') as NotAddedReason,
        })),
      ),
  ]
  const replacements = lines
    .filter((l) => l.kind === 'replacement' && l.choice && addedItems.has(l.item.id))
    .map((l) => ({ name: l.item.name, product: l.choice!.name }))
  const adjusted = added.filter((c) => c.quantity.flag !== null || c.quantity.rounded)
  return { added, notAdded, replacements, adjusted }
}

// ---------------------------------------------------------------------------
// Créneau du dernier envoi

const PARIS = 'Europe/Paris'

/** Jour de la semaine et heure de début (heure de Paris), pour retrouver « le même créneau » d'une semaine à l'autre. */
export function slotHabit(slot: Pick<MmSlot, 'from'>): string {
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: PARIS,
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
  }).format(slot.from)
}

/** Premier créneau au même jour et à la même heure que le dernier envoi. */
export function habitualSlot(slots: readonly MmSlot[], habit: string | null): MmSlot | null {
  return habit ? (slots.find((s) => slotHabit(s) === habit) ?? null) : null
}

export function slotLabel(slot: Pick<MmSlot, 'from' | 'to'>): string {
  const day = new Intl.DateTimeFormat('fr-FR', {
    timeZone: PARIS,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(slot.from)
  const hour = new Intl.DateTimeFormat('fr-FR', {
    timeZone: PARIS,
    hour: '2-digit',
    minute: '2-digit',
  })
  return `${day} · ${hour.format(slot.from)} – ${hour.format(slot.to)}`
}

export function deadlineLabel(orderUntil: number): string {
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: PARIS,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  }).format(orderUntil)
}

export function euros(cents: number): string {
  return new Intl.NumberFormat('fr-FR', {
    style: 'currency',
    currency: 'EUR',
  }).format(cents / 100)
}

// ---------------------------------------------------------------------------
// Choix d'un produit à la revue

/** Alternatives affichées sous le produit retenu ; les suivantes sont dans « Autres produits ». */
export const ALTERNATIVES_SHOWN = 3

/**
 * Retient un autre candidat : il passe en tête et le produit qu'il remplace devient la première alternative,
 * les autres gardent leur ordre.
 */
export function chooseCandidate(line: Pick<PreparedLine, 'candidates' | 'choice'>, productId: string): Pick<PreparedLine, 'candidates' | 'choice'> {
  const chosen = line.candidates.find((p) => p.id === productId)
  if (!chosen) return line
  const previous = line.choice && line.choice.id !== chosen.id ? line.choice : null
  const rest = line.candidates.filter((p) => p.id !== chosen.id && p.id !== previous?.id)
  return { candidates: [chosen, ...(previous ? [previous] : []), ...rest], choice: chosen }
}

/** Bio d'après la recherche ; à défaut (produit relu par son slug), d'après le nom. */
export const isBio = (product: MmProduct) => product.bio ?? /\bbio\b/i.test(product.name)

export interface ProductFacts {
  /** Prix d'une unité vendue. */
  price: string | null
  /** Prix au kilo, au litre ou à la pièce, quand il diffère du prix de l'unité. */
  unitPrice: string | null
  packaging: string | null
  quantity: CartQuantity
  /** Prix des unités envoyées. */
  total: string | null
  /** Stock restant quand il ne couvre pas la quantité envoyée. */
  lowStock: number | null
  /** Prix d'avant, réduction en % et fin de la promo. */
  promo: { was: string; percent: number; until: string | null } | null
  /** « 8 déc. », ou « fraîcheur garantie 3 j » sans date. */
  freshness: string | null
}

const BASE_UNIT: Readonly<Record<string, string>> = { kg: 'kg', g: 'kg', l: 'l', cl: 'l', ml: 'l' }

/** Ce qu'il faut savoir d'un produit pour un article : prix, conditionnement, quantité envoyée, stock. */
export function productFacts(product: MmProduct, item: Pick<ShoppingItem, 'quantity' | 'unit'>, units?: number): ProductFacts {
  const quantity = units !== undefined ? { quantity: units, flag: null, rounded: false } : cartQuantity([{ quantity: item.quantity, unit: item.unit }], product)
  const compared = comparablePrice(product)
  const base = product.weightPrice ? BASE_UNIT[product.weightPrice.unit] : undefined
  const unitPrice = compared?.basis === 'weight' && base ? `${euros(compared.cents)}/${base}` : null
  const price = product.itemPrice !== undefined ? euros(product.itemPrice) : null
  const stock = product.availableQuantity
  return {
    price,
    unitPrice,
    packaging: packaging(product) ?? null,
    quantity,
    total: product.itemPrice !== undefined ? euros(product.itemPrice * quantity.quantity) : null,
    lowStock: stock !== undefined && stock < quantity.quantity ? stock : null,
    promo:
      product.promo && product.itemPrice !== undefined
        ? {
            was: euros(product.promo.originalPrice),
            percent: Math.round((1 - product.itemPrice / product.promo.originalPrice) * 100),
            until: product.promo.until !== null ? shortDate(product.promo.until) : null,
          }
        : null,
    freshness: product.consumptionDate
      ? `à consommer jusqu’au ${shortDate(product.consumptionDate)}`
      : product.freshnessDays
        ? `fraîcheur garantie ${product.freshnessDays} j`
        : null,
  }
}

const shortDate = (ms: number) => new Intl.DateTimeFormat('fr-FR', { timeZone: PARIS, day: 'numeric', month: 'short' }).format(ms)
