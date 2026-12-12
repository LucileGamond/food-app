// Correspondance entre la liste de courses et les produits Mon Marché : choix du produit parmi les candidats
// et nombre d'unités à mettre au panier. Logique pure ; les formes d'entrée sont celles du détail produit
// (`GET /api/articleDetailBySlug/<slug>`) et des produits habituels (`GET /api/account/top-products`).

import { convertQuantity } from './shopping'
import { foldText } from './text'

// ---------------------------------------------------------------------------
// Formes Mon Marché (prix en centimes)

export interface MmWeight {
  value: number
  /** `kg`, `l`… */
  unit: string
}

export interface MmItemDefinition {
  /** `arbitraryQuantity` (au poids), `pieceWeight` (pièce de poids fixe), `piece` (pièce sans poids). */
  type: string
  weight?: MmWeight
  terminology?: { singular: string; plural: string }
  terminologyOverride?: string
}

export interface MmPrice {
  net: number
  unit?: string
  value?: number
}

export interface MmProduct {
  /** Identifiant à mettre au panier. */
  id: string
  slug?: string
  name: string
  /** Pays (« France », « Danemark »…). */
  origin?: string | null
  /** Absent dans les produits habituels : considéré disponible. */
  enabled?: boolean
  itemPrice?: number
  weightPrice?: { weight: number; unitPrice: number; unit: string; freeWeight?: number } | null
  pricing?: { sellPrices?: { perWeightUnit?: MmPrice; perPiece?: MmPrice; perGranularity?: MmPrice } }
  itemDefinition?: MmItemDefinition
  /** Nombre de pièces par unité vendue (« citron par 3 » : 3). */
  packSize?: number
  granularity?: { singular: string; plural: string }
  /** Stock restant, quand Mon Marché le donne. */
  availableQuantity?: number
  /** Labels, fournisseur et photo : lus dans la recherche, absents d'un produit relu par son seul slug. */
  bio?: boolean
  labelRouge?: boolean
  antiGaspi?: boolean
  producer?: string | null
  image?: string | null
  /** Promo en cours : prix d'avant (centimes) et fin (ms). */
  promo?: { originalPrice: number; until: number | null } | null
  /** Date de consommation annoncée (ms) ; à défaut, jours de fraîcheur garantis. */
  consumptionDate?: number | null
  freshnessDays?: number | null
}

// ---------------------------------------------------------------------------
// Origine

export type OriginZone = 'france' | 'europe' | 'world' | 'unknown'

const ZONE_RANK: Readonly<Record<OriginZone, number>> = { france: 0, europe: 1, world: 2, unknown: 3 }

/** Pays européens, membres de l'UE ou non (noms repliés : minuscules, sans accents). */
const EUROPE = new Set([
  'allemagne', 'autriche', 'belgique', 'bulgarie', 'chypre', 'croatie', 'danemark', 'espagne', 'estonie', 'finlande',
  'grece', 'hongrie', 'irlande', 'italie', 'lettonie', 'lituanie', 'luxembourg', 'malte', 'pays-bas', 'pays bas',
  'hollande', 'pologne', 'portugal', 'republique tcheque', 'tchequie', 'roumanie', 'slovaquie', 'slovenie', 'suede',
  'albanie', 'andorre', 'bielorussie', 'bosnie-herzegovine', 'bosnie', 'islande', 'kosovo', 'liechtenstein',
  'macedoine du nord', 'macedoine', 'moldavie', 'monaco', 'montenegro', 'norvege', 'royaume-uni', 'royaume uni',
  'angleterre', 'ecosse', 'pays de galles', 'irlande du nord', 'saint-marin', 'serbie', 'suisse', 'ukraine', 'vatican',
  'europe', 'union europeenne', 'ue',
])

const UNKNOWN = /variable|inconnu|divers|multiple|non communique|non precise/

function countryZone(country: string): OriginZone {
  if (country === '' || UNKNOWN.test(country)) return 'unknown'
  if (country === 'france') return 'france'
  return EUROPE.has(country) ? 'europe' : 'world'
}

/**
 * Zone d'origine d'un produit. Plusieurs pays (« France, Espagne ») : la zone la plus lointaine, puisque
 * rien ne dit lequel sera livré.
 */
export function originZone(origin: string | null | undefined): OriginZone {
  const countries = foldText(origin ?? '')
    .split(/\s*(?:[,/;+]|\bet\b|\bou\b)\s*/)
    .map((c) => c.trim())
    .filter((c) => c !== '')
  if (countries.length === 0) return 'unknown'
  return countries.map(countryZone).reduce((a, b) => (ZONE_RANK[b] > ZONE_RANK[a] ? b : a))
}

// ---------------------------------------------------------------------------
// Prix comparable

export interface ComparablePrice {
  /** `weight` : centimes au kilo (ou au litre) ; `piece` : centimes la pièce vendue. */
  basis: 'weight' | 'piece'
  cents: number
}

/** Facteur vers le kilo ou le litre ; null pour une unité inconnue. */
const PER_BASE_UNIT: Readonly<Record<string, number>> = { kg: 1, l: 1, g: 1000, ml: 1000, cl: 100 }

/** Prix au kilo (ou au litre) lu dans le détail produit ; à défaut prix à la pièce ; null sans prix. */
export function comparablePrice(product: MmProduct): ComparablePrice | null {
  const perWeight = product.weightPrice
    ? { net: product.weightPrice.unitPrice, unit: product.weightPrice.unit }
    : product.pricing?.sellPrices?.perWeightUnit
  const factor = perWeight?.unit ? PER_BASE_UNIT[perWeight.unit] : undefined
  if (perWeight && factor !== undefined && Number.isFinite(perWeight.net)) return { basis: 'weight', cents: perWeight.net * factor }
  const perPiece = product.pricing?.sellPrices?.perPiece?.net ?? product.itemPrice
  return perPiece !== undefined && Number.isFinite(perPiece) ? { basis: 'piece', cents: perPiece } : null
}

// ---------------------------------------------------------------------------
// Classement des candidats

export interface RankedCandidate {
  product: MmProduct
  zone: OriginZone
  usual: boolean
  price: ComparablePrice | null
}

export interface Ranking {
  /** Candidats disponibles, du meilleur au moins bon. */
  ranked: RankedCandidate[]
  best: RankedCandidate | null
  /**
   * Candidats à égalité parfaite avec le meilleur (lui compris) : origine, habituel et prix identiques.
   * Plus d'un → départage par l'IA sur le nom.
   */
  tied: RankedCandidate[]
}

/** Prix au kilo avant prix à la pièce (incomparables entre eux), sans prix en dernier. */
function priceOrder(p: ComparablePrice | null): [number, number] {
  if (!p) return [2, 0]
  return [p.basis === 'weight' ? 0 : 1, p.cents]
}

function compare(a: RankedCandidate, b: RankedCandidate): number {
  const [aBasis, aCents] = priceOrder(a.price)
  const [bBasis, bCents] = priceOrder(b.price)
  return (
    ZONE_RANK[a.zone] - ZONE_RANK[b.zone] ||
    Number(b.usual) - Number(a.usual) ||
    aBasis - bBasis ||
    aCents - bCents
  )
}

/**
 * Candidats classés selon la règle 4 : origine France > Europe > monde > inconnue, puis produit habituel,
 * puis le moins cher au kilo (ou à la pièce). Les candidats indisponibles (`enabled: false`) sont écartés ;
 * un même produit présent deux fois n'est gardé qu'une fois. Le tri est stable : à égalité, l'ordre de la
 * recherche est conservé.
 */
export function rankCandidates(candidates: readonly MmProduct[], usualProductIds: Iterable<string>): Ranking {
  const usual = new Set(usualProductIds)
  const seen = new Set<string>()
  const ranked = candidates
    .filter((p) => p.enabled !== false && !seen.has(p.id) && seen.add(p.id))
    .map((product) => ({ product, zone: originZone(product.origin), usual: usual.has(product.id), price: comparablePrice(product) }))
    .sort(compare)
  const best = ranked[0] ?? null
  return { ranked, best, tied: best ? ranked.filter((c) => compare(c, best) === 0) : [] }
}

// ---------------------------------------------------------------------------
// Quantités

export interface Need {
  quantity: number | null
  /** Unité food-app (`g`, `kg`, `ml`…, `gousse`…) ; null = pièces. */
  unit: string | null
}

/** `unit_mismatch` : unité incompatible avec le conditionnement ; `no_quantity` : quantité absente. */
export type QuantityFlag = 'unit_mismatch' | 'no_quantity'

export interface CartQuantity {
  /** Nombre d'unités Mon Marché à mettre au panier (au moins 1). */
  quantity: number
  /** Forcé à 1 faute de pouvoir calculer. */
  flag: QuantityFlag | null
  /** Le besoin n'est pas un multiple exact du conditionnement : arrondi au-dessus. */
  rounded: boolean
}

/** Ce que contient une unité vendue : un poids (ou volume) en unité food-app, ou un nombre de pièces. */
function saleUnit(product: MmProduct): { amount: number; unit: string | null } {
  const packSize = product.packSize && product.packSize > 0 ? product.packSize : 1
  const weight = product.itemDefinition?.weight
  if (product.itemDefinition?.type === 'piece' || !weight || !(weight.value > 0)) {
    return { amount: packSize * piecesInName(product.name), unit: null }
  }
  return { amount: weight.value * packSize, unit: weight.unit }
}

/** « Les 6 Œufs plein air » : 6 pièces par boîte. */
function piecesInName(name: string): number {
  const match = /^(?:les\s+)?(\d+)\s/i.exec(name.trim())
  return match ? Number(match[1]) : 1
}

/**
 * Part du conditionnement couverte par le besoin (1,2 kg pour des sachets de 1 kg → 1,2) ; null si le besoin
 * ne s'exprime pas dans l'unité du produit (pièces contre poids, masse contre volume, `pincée`…).
 */
function fractionOfUnit(need: Need & { quantity: number }, product: MmProduct): number | null {
  const sale = saleUnit(product)
  if (sale.unit === null) return need.unit === null ? need.quantity / sale.amount : null
  if (need.unit === null) {
    // Article compté en pièces, produit vendu à la pièce de poids fixe (citron « par 3 ») : une pièce par pièce.
    return product.itemDefinition?.type === 'pieceWeight' ? need.quantity / (product.packSize || 1) : null
  }
  const converted = convertQuantity(need.quantity, need.unit, sale.unit)
  return converted === null ? null : converted / sale.amount
}

/** Arrondi au-dessus, sans qu'une erreur de virgule flottante (2,0000000001) n'ajoute une unité. */
function ceilUnits(fraction: number): number {
  return Math.max(1, Math.ceil(Math.round(fraction * 1e6) / 1e6))
}

/**
 * Nombre d'unités Mon Marché couvrant un ou plusieurs besoins (deux articles vers le même produit : besoins
 * additionnés avant l'arrondi, 300 g + 300 g → 1 sachet de 1 kg). Un besoin sans quantité ou dans une unité
 * incompatible compte pour 1 unité au plus et est signalé.
 */
export function cartQuantity(needs: readonly Need[], product: MmProduct): CartQuantity {
  let total = 0
  let flag: QuantityFlag | null = null
  for (const need of needs) {
    if (need.quantity === null || !(need.quantity > 0)) {
      flag ??= 'no_quantity'
      continue
    }
    const fraction = fractionOfUnit({ ...need, quantity: need.quantity }, product)
    if (fraction === null) flag = 'unit_mismatch'
    else total += fraction
  }
  const quantity = ceilUnits(total)
  return { quantity, flag, rounded: flag === null && Math.abs(quantity - total) > 1e-6 }
}

// ---------------------------------------------------------------------------
// Fusion des articles vers le même produit

export interface MatchedItem {
  itemId: string
  quantity: number | null
  unit: string | null
  /** Unités réglées à la main : remplacent le calcul pour cet article. */
  units?: number
  product: MmProduct
}

export interface CartLine {
  product: MmProduct
  /** Articles de la liste couverts par cette ligne, à cocher ensemble si l'ajout réussit. */
  itemIds: string[]
  quantity: CartQuantity
}

/** Une ligne de panier par produit : deux articles vers le même produit sont additionnés. */
export function cartLines(items: readonly MatchedItem[]): CartLine[] {
  const groups = new Map<string, MatchedItem[]>()
  for (const item of items) groups.set(item.product.id, [...(groups.get(item.product.id) ?? []), item])
  return [...groups.values()].map((group) => {
    const manual = group.reduce((sum, i) => sum + (i.units ?? 0), 0)
    const computed = group.filter((i) => i.units === undefined)
    const rest = computed.length > 0 ? cartQuantity(computed, group[0].product) : { quantity: 0, flag: null, rounded: false }
    const quantity: CartQuantity = { ...rest, quantity: rest.quantity + manual }
    return { product: group[0].product, itemIds: group.map((i) => i.itemId), quantity }
  })
}
