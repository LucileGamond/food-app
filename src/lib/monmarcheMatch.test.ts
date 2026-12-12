import { describe, expect, it } from 'vitest'
import { cartLines, cartQuantity, comparablePrice, originZone, rankCandidates, type MmProduct } from './monmarcheMatch'

// Produits réels relevés au spike du 28/11/2026 (détail produit et produits habituels).
const TOMATE: MmProduct = {
  id: 'tomate-cotelee',
  slug: 'la-tomate-cotelee-rouge',
  name: 'La Tomate côtelée rouge',
  origin: 'France',
  enabled: true,
  itemDefinition: { type: 'arbitraryQuantity', weight: { value: 1, unit: 'kg' } },
  weightPrice: { weight: 1, freeWeight: 0, unitPrice: 549, unit: 'kg' },
  packSize: 1,
  granularity: { singular: 'pièce', plural: 'pièces' },
  itemPrice: 549,
  pricing: { sellPrices: { perWeightUnit: { net: 549, unit: 'kg', value: 1 } } },
}
const LAIT: MmProduct = {
  id: 'WcfOfldPeT',
  name: 'Le Lait de montagne demi-écrémé UHT "Le Clos des Vaches"',
  origin: 'France',
  enabled: true,
  itemDefinition: { type: 'pieceWeight', terminology: { singular: 'pièce', plural: 'pièces' }, weight: { value: 1, unit: 'l' }, terminologyOverride: 'Brique' },
  weightPrice: { weight: 1, freeWeight: 0, unitPrice: 139, unit: 'l' },
  packSize: 1,
  itemPrice: 139,
  pricing: { sellPrices: { perPiece: { net: 139 }, perWeightUnit: { net: 139, unit: 'l', value: 1 } } },
}
const POMME_DE_TERRE: MmProduct = {
  id: 'grenaille',
  name: 'La Pomme de terre grenaille non lavée BIO',
  origin: 'France',
  enabled: true,
  itemDefinition: { type: 'pieceWeight', terminology: { singular: 'filet', plural: 'filets' }, weight: { value: 0.75, unit: 'kg' }, terminologyOverride: 'Sachet' },
  weightPrice: { weight: 0.75, freeWeight: 0, unitPrice: 479, unit: 'kg' },
  packSize: 1,
  itemPrice: 359,
  pricing: { sellPrices: { perPiece: { net: 359 }, perWeightUnit: { net: 479, unit: 'kg', value: 0.75 } } },
}
const SKYR: MmProduct = {
  id: 'skyr',
  name: 'Le Skyr nature',
  origin: 'Danemark',
  itemDefinition: { type: 'pieceWeight', terminology: { singular: 'pot', plural: 'pots' }, weight: { value: 0.5, unit: 'kg' } },
  weightPrice: { weight: 0.5, freeWeight: 0, unitPrice: 798, unit: 'kg' },
  packSize: 1,
  itemPrice: 399,
}
const OEUFS: MmProduct = {
  id: 'oeufs',
  name: 'Les 6 Œufs plein air',
  origin: 'France',
  itemDefinition: { type: 'piece', terminology: { singular: 'pièce', plural: 'pièces' }, terminologyOverride: 'Boîte' },
  packSize: 1,
  itemPrice: 249,
  pricing: { sellPrices: { perPiece: { net: 249 } } },
}
const CITRON: MmProduct = {
  id: 'citron',
  name: 'Le Citron jaune BIO',
  origin: 'Espagne',
  itemDefinition: { type: 'pieceWeight', terminology: { singular: 'pièce', plural: 'pièces' }, weight: { value: 0.17, unit: 'kg' }, terminologyOverride: 'Par 3' },
  weightPrice: { weight: 0.17, freeWeight: 0, unitPrice: 419, unit: 'kg' },
  packSize: 3,
  itemPrice: 71.25,
}

function product(id: string, origin: string | null, cents: number | null, extra: Partial<MmProduct> = {}): MmProduct {
  return {
    id,
    name: id,
    origin,
    enabled: true,
    ...(cents === null ? {} : { weightPrice: { weight: 1, unitPrice: cents, unit: 'kg' } }),
    ...extra,
  }
}

describe('originZone', () => {
  it.each([
    ['France', 'france'],
    ['france ', 'france'],
    ['Espagne', 'europe'],
    ['Danemark', 'europe'],
    ['Pays-Bas', 'europe'],
    ['Royaume-Uni', 'europe'],
    ['Suisse', 'europe'],
    ['Norvège', 'europe'],
    ['Grèce', 'europe'],
    ['Union Européenne', 'europe'],
    ['Maroc', 'world'],
    ['Pérou', 'world'],
    ['Nouvelle-Zélande', 'world'],
    ['', 'unknown'],
    ['   ', 'unknown'],
    [null, 'unknown'],
    [undefined, 'unknown'],
    ['Origine variable', 'unknown'],
  ])('%s → %s', (origin, zone) => {
    expect(originZone(origin)).toBe(zone)
  })

  it('plusieurs pays : la zone la plus lointaine', () => {
    expect(originZone('France, Espagne')).toBe('europe')
    expect(originZone('France / Maroc')).toBe('world')
    expect(originZone('Italie et France')).toBe('europe')
    expect(originZone('France ou origine inconnue')).toBe('unknown')
  })
})

describe('comparablePrice', () => {
  it('prix au kilo ou au litre du détail produit', () => {
    expect(comparablePrice(POMME_DE_TERRE)).toEqual({ basis: 'weight', cents: 479 })
    expect(comparablePrice(LAIT)).toEqual({ basis: 'weight', cents: 139 })
  })

  it('à défaut de weightPrice, perWeightUnit, ramené au kilo', () => {
    expect(comparablePrice({ id: 'a', name: 'a', pricing: { sellPrices: { perWeightUnit: { net: 120, unit: 'kg' } } } })).toEqual({ basis: 'weight', cents: 120 })
    expect(comparablePrice({ id: 'a', name: 'a', weightPrice: { weight: 100, unitPrice: 50, unit: 'g' } })).toEqual({ basis: 'weight', cents: 50000 })
  })

  it('sans prix au poids : prix à la pièce', () => {
    expect(comparablePrice(OEUFS)).toEqual({ basis: 'piece', cents: 249 })
    expect(comparablePrice({ id: 'a', name: 'a', itemPrice: 99 })).toEqual({ basis: 'piece', cents: 99 })
  })

  it('unité de poids inconnue : prix à la pièce', () => {
    expect(comparablePrice({ id: 'a', name: 'a', itemPrice: 99, weightPrice: { weight: 1, unitPrice: 5, unit: 'botte' } })).toEqual({ basis: 'piece', cents: 99 })
  })

  it('aucun prix → null', () => {
    expect(comparablePrice({ id: 'a', name: 'a' })).toBeNull()
  })
})

describe('rankCandidates', () => {
  it('origine d’abord : France > Europe > monde > inconnue, même plus cher', () => {
    const { ranked, best } = rankCandidates(
      [product('inconnu', null, 100), product('maroc', 'Maroc', 200), product('espagne', 'Espagne', 300), product('france', 'France', 900)],
      [],
    )
    expect(ranked.map((c) => c.product.id)).toEqual(['france', 'espagne', 'maroc', 'inconnu'])
    expect(best?.zone).toBe('france')
  })

  it('à origine égale : le produit habituel avant le moins cher', () => {
    const { best } = rankCandidates([product('cher', 'France', 900), product('pas-cher', 'France', 100)], ['cher'])
    expect(best?.product.id).toBe('cher')
    expect(best?.usual).toBe(true)
  })

  it('un habituel d’une origine moins bonne ne passe pas devant', () => {
    const { best } = rankCandidates([product('habituel', 'Espagne', 100), product('france', 'France', 900)], new Set(['habituel']))
    expect(best?.product.id).toBe('france')
  })

  it('à origine et habitude égales : le moins cher au kilo, pas le moins cher à l’unité', () => {
    // Le filet de 0,75 kg coûte 3,59 € (4,79 €/kg) ; le sachet de 2 kg coûte 6 € (3 €/kg).
    const sac = product('sac', 'France', 300, { itemPrice: 600 })
    expect(rankCandidates([POMME_DE_TERRE, sac], []).best?.product.id).toBe('sac')
  })

  it('prix au kilo avant prix à la pièce, sans prix en dernier', () => {
    const { ranked } = rankCandidates([product('sans-prix', 'France', null), OEUFS, product('kilo', 'France', 2000)], [])
    expect(ranked.map((c) => c.product.id)).toEqual(['kilo', 'oeufs', 'sans-prix'])
  })

  it('écarte les candidats indisponibles et les doublons', () => {
    const { ranked } = rankCandidates([{ ...TOMATE, enabled: false }, SKYR, SKYR, LAIT], [])
    expect(ranked.map((c) => c.product.id)).toEqual(['WcfOfldPeT', 'skyr'])
  })

  it('aucun candidat disponible → pas de meilleur', () => {
    expect(rankCandidates([{ ...TOMATE, enabled: false }], [])).toEqual({ ranked: [], best: null, tied: [] })
    expect(rankCandidates([], [])).toEqual({ ranked: [], best: null, tied: [] })
  })

  it('égalité parfaite : les ex æquo sont rendus pour départage, dans l’ordre de la recherche', () => {
    const { tied, best } = rankCandidates(
      [product('b', 'France', 500), product('a', 'France', 500), product('c', 'France', 600), product('d', 'Espagne', 500)],
      [],
    )
    expect(best?.product.id).toBe('b')
    expect(tied.map((c) => c.product.id)).toEqual(['b', 'a'])
  })

  it('pas d’égalité : un seul candidat dans tied', () => {
    expect(rankCandidates([LAIT, SKYR], []).tied.map((c) => c.product.id)).toEqual(['WcfOfldPeT'])
  })
})

describe('cartQuantity', () => {
  it.each([
    ['300 g de tomates → 1 kg', 300, 'g', TOMATE, 1, true],
    ['700 g → 1 kg', 700, 'g', TOMATE, 1, true],
    ['1,2 kg → 2 kg', 1.2, 'kg', TOMATE, 2, true],
    ['1 kg pile → 1', 1, 'kg', TOMATE, 1, false],
    ['2 kg pile → 2', 2000, 'g', TOMATE, 2, false],
    ['1 kg de pommes de terre en filets de 0,75 kg → 2', 1, 'kg', POMME_DE_TERRE, 2, true],
    ['1,5 kg en filets de 0,75 kg → 2 (pas de 3 par virgule flottante)', 1.5, 'kg', POMME_DE_TERRE, 2, false],
    ['2 l de lait en briques de 1 l → 2', 2, 'l', LAIT, 2, false],
    ['50 cl de lait → 1', 50, 'cl', LAIT, 1, true],
    ['2 briques de lait (pièces) → 2', 2, null, LAIT, 2, false],
    ['3 citrons, vendus par 3 → 1', 3, null, CITRON, 1, false],
    ['4 citrons, vendus par 3 → 2', 4, null, CITRON, 2, true],
    ['12 œufs, boîtes de 6 → 2', 12, null, OEUFS, 2, false],
    ['1,5 pièce → 2', 1.5, null, product('courgette', 'France', null, { itemDefinition: { type: 'piece' } }), 2, true],
    ['3 courgettes à la pièce → 3', 3, null, product('courgette', 'France', null, { itemDefinition: { type: 'piece' } }), 3, false],
  ] as const)('%s', (_, quantity, unit, p, expected, rounded) => {
    expect(cartQuantity([{ quantity, unit }], p)).toEqual({ quantity: expected, flag: null, rounded })
  })

  it.each([
    ['pincée', 1, 'pincée', TOMATE],
    ['c. à s.', 2, 'c. à s.', LAIT],
    ['gousse', 3, 'gousse', TOMATE],
    ['masse contre volume', 500, 'g', LAIT],
    ['poids contre pièce sans poids', 500, 'g', OEUFS],
    ['pièces contre vente au poids', 3, null, TOMATE],
  ] as const)('unité incompatible (%s) → 1, signalé', (_, quantity, unit, p) => {
    expect(cartQuantity([{ quantity, unit }], p)).toEqual({ quantity: 1, flag: 'unit_mismatch', rounded: false })
  })

  it('quantité absente → 1, signalé', () => {
    expect(cartQuantity([{ quantity: null, unit: null }], TOMATE)).toEqual({ quantity: 1, flag: 'no_quantity', rounded: false })
    expect(cartQuantity([{ quantity: 0, unit: 'g' }], TOMATE)).toEqual({ quantity: 1, flag: 'no_quantity', rounded: false })
  })

  it('aucun besoin → 1', () => {
    expect(cartQuantity([], TOMATE).quantity).toBe(1)
  })

  it('conditionnement sans poids ni packSize : une pièce par unité', () => {
    expect(cartQuantity([{ quantity: 2, unit: null }], { id: 'x', name: 'Le Basilic', itemDefinition: { type: 'pieceWeight' } })).toEqual({
      quantity: 2,
      flag: null,
      rounded: false,
    })
  })

  it('poids nul ou packSize nul : traités comme une pièce', () => {
    const p: MmProduct = { id: 'x', name: 'x', packSize: 0, itemDefinition: { type: 'pieceWeight', weight: { value: 0, unit: 'kg' } } }
    expect(cartQuantity([{ quantity: 2, unit: null }], p).quantity).toBe(2)
  })
})

describe('cartLines', () => {
  it('deux articles vers le même produit : besoins additionnés avant l’arrondi, une seule ligne', () => {
    const lines = cartLines([
      { itemId: 'tomates-salade', quantity: 300, unit: 'g', product: TOMATE },
      { itemId: 'tomates-sauce', quantity: 0.3, unit: 'kg', product: TOMATE },
      { itemId: 'lait', quantity: 1, unit: 'l', product: LAIT },
    ])
    expect(lines).toEqual([
      { product: TOMATE, itemIds: ['tomates-salade', 'tomates-sauce'], quantity: { quantity: 1, flag: null, rounded: true } },
      { product: LAIT, itemIds: ['lait'], quantity: { quantity: 1, flag: null, rounded: false } },
    ])
  })

  it('les besoins additionnés dépassent une unité → arrondi au-dessus du total', () => {
    const [line] = cartLines([
      { itemId: 'a', quantity: 700, unit: 'g', product: TOMATE },
      { itemId: 'b', quantity: 700, unit: 'g', product: TOMATE },
    ])
    expect(line.quantity).toEqual({ quantity: 2, flag: null, rounded: true })
  })

  it('un des deux articles en unité incompatible : le calculable compte, la ligne est signalée', () => {
    const [line] = cartLines([
      { itemId: 'ail-recette', quantity: 2, unit: 'gousse', product: TOMATE },
      { itemId: 'ail-main', quantity: 1.5, unit: 'kg', product: TOMATE },
    ])
    expect(line.itemIds).toEqual(['ail-recette', 'ail-main'])
    expect(line.quantity).toEqual({ quantity: 2, flag: 'unit_mismatch', rounded: false })
  })

  it('un des deux articles sans quantité : signalé, l’autre compte', () => {
    const [line] = cartLines([
      { itemId: 'a', quantity: null, unit: null, product: LAIT },
      { itemId: 'b', quantity: 3, unit: 'l', product: LAIT },
    ])
    expect(line.quantity).toEqual({ quantity: 3, flag: 'no_quantity', rounded: false })
  })

  it('aucun article → aucune ligne', () => {
    expect(cartLines([])).toEqual([])
  })
})
