import type { MmProduct } from './monmarcheMatch'
import {
  chooseCandidate,
  deadlineLabel,
  euros,
  fillLines,
  findCandidates,
  habitualSlot,
  isBio,
  isRelevant,
  memoryRows,
  needsReview,
  parseFillResult,
  parseProducts,
  parseSearch,
  parseSlots,
  planCart,
  prepareLines,
  productFacts,
  slotHabit,
  slotLabel,
  summarize,
  toProduct,
  type MemorizedProduct,
  type PreparedLine,
  type SearchDeps,
} from './monmarcheSend'
import type { ShoppingItem } from './shopping'

const item = (overrides: Partial<ShoppingItem>): ShoppingItem => ({
  id: 'x',
  list_id: 'l1',
  name: 'x',
  quantity: null,
  unit: null,
  aisle: 'AUTRE',
  checked: false,
  position: 0,
  ...overrides,
})

const product = (id: string, overrides: Partial<MmProduct> = {}): MmProduct => ({
  id,
  slug: `${id}-slug`,
  name: id,
  origin: 'France',
  enabled: true,
  itemPrice: 300,
  itemDefinition: { type: 'pieceWeight', weight: { value: 1, unit: 'kg' } },
  ...overrides,
})

/** Recherche simulée : un catalogue de produits par mot recherché. */
function deps(
  catalog: Record<string, MmProduct[]>,
  pick: SearchDeps['pick'] = vi.fn(async () => null),
): SearchDeps & { products: ReturnType<typeof vi.fn> } {
  const bySlug = new Map(
    Object.values(catalog)
      .flat()
      .map((p) => [p.slug!, p]),
  )
  return {
    search: vi.fn(async (q: string) => (catalog[q] ?? []).map((p) => ({ slug: p.slug!, name: `${q} ${p.name}` }))),
    products: vi.fn(async (slugs: string[]) => slugs.map((s) => bySlug.get(s) ?? null)),
    pick,
  }
}

const memo = (key: string, p: MmProduct): MemorizedProduct => ({
  product_key: key,
  mm_product_id: p.id,
  mm_slug: p.slug!,
  mm_label: p.name,
})

describe('lecture des réponses', () => {
  it('garde les résultats de recherche complets', () => {
    const plain = { bio: false, labelRouge: false, antiGaspi: false, producer: null, image: null }
    expect(
      parseSearch({
        products: [
          { slug: 'a', name: 'A' },
          { slug: '', name: 'B' },
          { name: 'C' },
          'x',
          { slug: 'c', name: 'Citron', bio: true, labelRouge: true, antiGaspi: true, producer: 'Biofrais', image: 'https://img.test/c.jpg' },
          { slug: 'h', name: 'Http', image: 'http://img.test/h.jpg' },
        ],
      }),
    ).toEqual([
      { slug: 'a', name: 'A', ...plain },
      { slug: 'c', name: 'Citron', bio: true, labelRouge: true, antiGaspi: true, producer: 'Biofrais', image: 'https://img.test/c.jpg' },
      { slug: 'h', name: 'Http', ...plain },
    ])
    expect(parseSearch(null)).toEqual([])
  })

  it('garde le stock restant d’un détail produit', () => {
    expect(toProduct({ id: 'p', name: 'P', availableQuantity: 4 })?.availableQuantity).toBe(4)
    expect(toProduct({ id: 'p', name: 'P', availableQuantity: null })?.availableQuantity).toBeUndefined()
  })

  it('convertit un détail produit', () => {
    expect(
      toProduct({
        id: 'p1',
        slug: 'pommes',
        name: 'Pommes',
        origin: 'France',
        enabled: true,
        itemPrice: 359,
        weightPrice: { weight: 0.75, unitPrice: 479, unit: 'kg' },
        itemDefinition: { type: 'pieceWeight', weight: { value: 0.75, unit: 'kg' } },
        packSize: 2,
        promo: { originalPrice: 449, until: 1796252399999 },
        consumptionDate: 1796767199000,
        freshnessDays: 3,
      }),
    ).toEqual({
      id: 'p1',
      slug: 'pommes',
      name: 'Pommes',
      origin: 'France',
      enabled: true,
      itemPrice: 359,
      weightPrice: { weight: 0.75, unitPrice: 479, unit: 'kg' },
      itemDefinition: { type: 'pieceWeight', weight: { value: 0.75, unit: 'kg' } },
      packSize: 2,
      availableQuantity: undefined,
      promo: { originalPrice: 449, until: 1796252399999 },
      consumptionDate: 1796767199000,
      freshnessDays: 3,
    })
  })

  it('tolère les champs absents ou mal formés', () => {
    expect(
      toProduct({ id: 'p1', name: 'Sel', enabled: false, weightPrice: { unitPrice: null }, itemDefinition: { type: 'piece', weight: {} } }),
    ).toEqual({
      id: 'p1',
      name: 'Sel',
      slug: undefined,
      origin: null,
      enabled: false,
      itemPrice: undefined,
      weightPrice: null,
      itemDefinition: { type: 'piece' },
      packSize: undefined,
      availableQuantity: undefined,
      promo: null,
      consumptionDate: null,
      freshnessDays: null,
    })
    expect(toProduct({ id: 'p1' })).toBeNull()
    expect(parseProducts({ products: [null, { id: 'a', name: 'A' }] }).map((p) => p?.id ?? null)).toEqual([null, 'a'])
    expect(toProduct({ id: 'a', name: 'A', itemDefinition: null })?.itemDefinition).toBeUndefined()
  })

  it('trie les créneaux complets par date', () => {
    expect(
      parseSlots({
        slots: [
          { id: 'b', from: 20, to: 30, orderUntil: 10 },
          { id: 'a', from: 10, to: 20, orderUntil: 5 },
          { id: 'c', from: 1 },
        ],
      }).map((s) => s.id),
    ).toEqual(['a', 'b'])
    expect(parseSlots({})).toEqual([])
  })

  it('lit le résultat de l’envoi', () => {
    expect(
      parseFillResult({
        results: [{ id: 'a', status: 'added' }, { id: 'b', status: 'bizarre' }, {}],
        interrupted: 'session',
        cart: { net: 1234, shipping: 'x', minOrderAmountReached: true },
      }),
    ).toEqual({
      results: [{ id: 'a', status: 'added' }],
      interrupted: 'session',
      cart: { net: 1234, shipping: null, minOrderAmountReached: true },
    })
    expect(parseFillResult({ results: [], interrupted: null, cart: { minOrderAmountReached: 'oui' } })).toEqual({
      results: [],
      interrupted: null,
      cart: { net: null, shipping: null, minOrderAmountReached: null },
    })
    expect(parseFillResult(undefined)).toEqual({ results: [], interrupted: null, cart: null })
  })
})

describe('findCandidates', () => {
  it('ne cherche pas plus loin sans résultat', async () => {
    const d = deps({})
    expect(await findCandidates('licorne', [], d)).toEqual({ ranked: [], pickFailed: false })
    expect(d.products).not.toHaveBeenCalled()
  })

  it('classe les candidats lus en détail, sans les indisponibles ni les introuvables', async () => {
    const espagne = product('espagne', { origin: 'Espagne' })
    const france = product('france')
    const off = product('off', { enabled: false })
    const d = deps({ tomate: [espagne, off, france] })
    d.products.mockImplementation(async (slugs: string[]) =>
      slugs.map((s) => (s === 'off-slug' ? off : s === 'france-slug' ? { ...france, slug: undefined } : espagne)),
    )
    const { ranked } = await findCandidates('tomate', [], d)
    expect(ranked.map((p) => [p.id, p.slug])).toEqual([
      ['france', 'france-slug'],
      ['espagne', 'espagne-slug'],
    ])
  })

  it('lit au plus 8 résultats', async () => {
    const many = Array.from({ length: 10 }, (_, i) => product(`p${i}`, { itemPrice: 100 + i }))
    const d = deps({ riz: many })
    await findCandidates('riz', [], d)
    expect(d.products).toHaveBeenCalledWith(Array.from({ length: 8 }, (_, i) => `p${i}-slug`))
  })

  it('reporte labels, fournisseur et photo de la recherche sur le détail', async () => {
    const citron = product('citron', { name: 'Citron' })
    const d = deps({ citron: [citron] })
    d.search = vi.fn(async () => [
      { slug: 'citron-slug', name: 'Citron', bio: true, labelRouge: false, antiGaspi: true, producer: 'Biofrais', image: 'https://img.test/c.jpg' },
    ])
    const { ranked } = await findCandidates('citron', [], d)
    expect(ranked[0]).toMatchObject({ id: 'citron', bio: true, labelRouge: false, antiGaspi: true, producer: 'Biofrais', image: 'https://img.test/c.jpg' })
  })

  it('fait départager une égalité par l’IA, le gagnant passe en tête', async () => {
    const a = product('a', { name: 'Lait demi-écrémé' })
    const b = product('b', { name: 'Lait entier', itemDefinition: { type: 'pieceWeight', weight: { value: 1, unit: 'l' } }, packSize: 6 })
    const c = product('c', { packSize: 3, itemDefinition: { type: 'piece' } })
    const pick = vi.fn(async () => 'b')
    const { ranked } = await findCandidates('lait entier', [], deps({ 'lait entier': [a, b, c] }, pick))
    expect(ranked.map((p) => p.id)).toEqual(['b', 'a', 'c'])
    expect(pick).toHaveBeenCalledWith('lait entier', [
      { id: 'a', name: 'Lait demi-écrémé', packaging: '1 kg' },
      { id: 'b', name: 'Lait entier', packaging: '1 l × 6' },
      { id: 'c', name: 'c', packaging: '3 pièces' },
    ])
  })

  it('garde l’ordre si l’IA ne choisit aucun candidat connu', async () => {
    const a = product('a', { itemDefinition: { type: 'piece' } })
    const b = product('b', { itemDefinition: { type: 'piece' } })
    const { ranked, pickFailed } = await findCandidates(
      'x',
      [],
      deps(
        { x: [a, b] },
        vi.fn(async () => 'inconnu'),
      ),
    )
    expect(ranked.map((p) => p.id)).toEqual(['a', 'b'])
    expect(pickFailed).toBe(false)
  })

  it('garde le premier candidat si le départage échoue (budget)', async () => {
    const a = product('a')
    const b = product('b')
    const pick = vi.fn(async () => {
      throw new Error('budget')
    })
    expect(await findCandidates('x', [], deps({ x: [a, b] }, pick))).toMatchObject({ pickFailed: true, ranked: [a, b] })
  })

  it('ne départage pas un candidat seul en tête', async () => {
    const pick = vi.fn(async () => null)
    await findCandidates('x', ['b'], deps({ x: [product('a'), product('b')] }, pick))
    expect(pick).not.toHaveBeenCalled()
  })
})

describe('prepareLines', () => {
  const tomates = item({ id: 'i1', name: 'Tomates', quantity: 500, unit: 'g' })
  const lait = item({ id: 'i2', name: 'Lait', quantity: 1, unit: 'l' })
  const licorne = item({ id: 'i3', name: 'Licorne' })

  it('envoie sans revue un produit mémorisé disponible', async () => {
    const t = product('t')
    const d = deps({ Tomates: [product('autre')] })
    d.products.mockResolvedValueOnce([{ ...t, slug: undefined }])
    const progress = vi.fn()
    const { lines } = await prepareLines([tomates], [memo('tomate', t)], [], d, progress)
    expect(lines[0]).toMatchObject({ kind: 'memorized', choice: { id: 't', slug: 't-slug' }, remember: false })
    expect(needsReview(lines[0])).toBe(false)
    expect(d.search).not.toHaveBeenCalled()
    expect(progress).toHaveBeenCalledWith(1)
  })

  it('propose un remplaçant si le produit mémorisé est indisponible ou introuvable', async () => {
    const old = product('old', { enabled: false })
    const neu = product('neu')
    const d = deps({ Tomates: [neu], Lait: [neu] })
    d.products.mockResolvedValueOnce([old]).mockResolvedValueOnce([neu]).mockResolvedValueOnce([null])
    const { lines } = await prepareLines([tomates, lait], [memo('tomate', old), memo('lait', product('gone'))], [], d)
    expect(lines.map((l) => [l.kind, l.choice?.id, l.remember])).toEqual([
      ['replacement', 'neu', false],
      ['replacement', 'neu', false],
    ])
    expect(needsReview(lines[0])).toBe(true)
  })

  it('propose un nouveau produit à mémoriser, ou signale un article introuvable', async () => {
    const l = product('lait')
    const { lines, pickFailed } = await prepareLines([lait, licorne], [], [], deps({ Lait: [l] }))
    expect(lines.map((x) => [x.kind, x.choice?.id ?? null, x.remember])).toEqual([
      ['new', 'lait', true],
      ['not_found', null, false],
    ])
    expect(pickFailed).toBe(false)
  })

  it('remonte l’échec du départage', async () => {
    const pick = vi.fn(async () => {
      throw new Error('402')
    })
    const { pickFailed } = await prepareLines([lait], [], [], deps({ Lait: [product('a'), product('b')] }, pick))
    expect(pickFailed).toBe(true)
  })
})

describe('envoi et récap', () => {
  const sachet = product('farine', { itemDefinition: { type: 'pieceWeight', weight: { value: 1, unit: 'kg' } } })
  const line = (id: string, overrides: Partial<PreparedLine>): PreparedLine => ({
    item: item({ id, name: id, quantity: 300, unit: 'g' }),
    key: id,
    kind: 'new',
    memorized: null,
    candidates: [],
    choice: sachet,
    remember: true,
    ...overrides,
  })

  it('mémorise seulement les choix à retenir qui ont un slug', () => {
    expect(
      memoryRows([
        line('farine', {}),
        line('b', { remember: false }),
        line('c', { choice: { ...sachet, slug: undefined } }),
        line('d', { choice: null }),
      ]),
    ).toEqual([{ product_key: 'farine', mm_product_id: 'farine', mm_slug: 'farine-slug', mm_label: 'farine' }])
  })

  it('additionne deux articles vers le même produit, arrondi au-dessus', () => {
    const cart = planCart([
      line('a', {}),
      line('b', { item: item({ id: 'b', name: 'b', quantity: 800, unit: 'g' }) }),
      line('c', { choice: null }),
    ])
    expect(cart).toHaveLength(1)
    expect(cart[0].itemIds).toEqual(['a', 'b'])
    expect(fillLines(cart)).toEqual([{ id: 'farine', quantity: 2 }])
  })

  it('résume ce qui est parti, ce qui manque et pourquoi', () => {
    const sel = product('sel', { itemDefinition: { type: 'pieceWeight', weight: { value: 1, unit: 'kg' } } })
    const lait = product('lait', { itemDefinition: { type: 'piece' } })
    const beurre = product('beurre', { itemDefinition: { type: 'piece' } })
    const lines = [
      line('farine', { kind: 'replacement', memorized: memo('farine', product('old')) }),
      line('sel', { choice: sel, item: item({ id: 'sel', name: 'Sel', quantity: 1, unit: 'pincée' }) }),
      line('lait', { choice: lait, item: item({ id: 'lait', name: 'Lait', quantity: 1 }) }),
      line('beurre', { choice: beurre, item: item({ id: 'beurre', name: 'Beurre', quantity: 1 }) }),
      line('licorne', { kind: 'not_found', choice: null }),
      line('ecarte', { choice: null }),
      line('remplace-rate', { kind: 'replacement', choice: lait, item: item({ id: 'rr', name: 'Lait bio', quantity: 1 }) }),
    ]
    const cart = planCart(lines)
    const summary = summarize(lines, cart, {
      results: [
        { id: 'farine', status: 'added' },
        { id: 'sel', status: 'added' },
        { id: 'lait', status: 'unavailable' },
      ],
      interrupted: 'session',
      cart: null,
    })
    expect(summary.added.map((c) => c.product.id)).toEqual(['farine', 'sel'])
    expect(summary.notAdded).toEqual([
      { name: 'licorne', reason: 'not_found' },
      { name: 'ecarte', reason: 'skipped' },
      { name: 'Lait', reason: 'unavailable' },
      { name: 'Lait bio', reason: 'unavailable' },
      { name: 'Beurre', reason: 'not_sent' },
    ])
    expect(summary.replacements).toEqual([{ name: 'farine', product: 'farine' }])
    expect(summary.adjusted.map((c) => [c.product.id, c.quantity.flag, c.quantity.rounded])).toEqual([
      ['farine', null, true],
      ['sel', 'unit_mismatch', false],
    ])
  })
})

describe('créneaux et montants', () => {
  // Dimanche 29 novembre 2026, 8 h – 10 h à Paris (UTC+1).
  const sunday29 = { id: 's1', from: Date.UTC(2026, 10, 29, 7), to: Date.UTC(2026, 10, 29, 9), orderUntil: Date.UTC(2026, 10, 28, 20) }
  const nextSunday = { ...sunday29, id: 's2', from: sunday29.from + 7 * 86_400_000, to: sunday29.to + 7 * 86_400_000 }
  const monday = { ...sunday29, id: 's3', from: sunday29.from + 86_400_000 }

  it('retrouve le créneau habituel au même jour et à la même heure', () => {
    expect(slotHabit(sunday29)).toBe(slotHabit(nextSunday))
    expect(habitualSlot([monday, nextSunday], slotHabit(sunday29))?.id).toBe('s2')
    expect(habitualSlot([monday], slotHabit(sunday29))).toBeNull()
    expect(habitualSlot([sunday29], null)).toBeNull()
  })

  it('formate créneaux, heure limite et montants en français', () => {
    expect(slotLabel(sunday29)).toBe('dim. 29 nov. · 08:00 – 10:00')
    expect(deadlineLabel(sunday29.orderUntil)).toBe('samedi 28 novembre à 21:00')
    expect(euros(1234)).toBe('12,34 €')
  })
})

describe('chooseCandidate', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => product(id))

  it('met le produit choisi en tête et le produit remplacé en première alternative', () => {
    expect(chooseCandidate({ candidates: [a, b, c, d], choice: a }, 'c')).toEqual({ candidates: [c, a, b, d], choice: c })
  })

  it('choisir à nouveau garde l’ordre précédent', () => {
    const once = chooseCandidate({ candidates: [a, b, c, d], choice: a }, 'c')
    expect(chooseCandidate(once, 'a')).toEqual({ candidates: [a, c, b, d], choice: a })
  })

  it('reprend un article écarté sans déplacer les autres', () => {
    expect(chooseCandidate({ candidates: [a, b, c], choice: null }, 'b')).toEqual({ candidates: [b, a, c], choice: b })
  })

  it('choisir le produit déjà retenu ne change rien', () => {
    expect(chooseCandidate({ candidates: [a, b], choice: a }, 'a')).toEqual({ candidates: [a, b], choice: a })
  })

  it('ignore un identifiant inconnu', () => {
    const line = { candidates: [a, b], choice: a }
    expect(chooseCandidate(line, 'zzz')).toBe(line)
  })
})

describe('isBio', () => {
  it.each([
    [{ bio: true, name: 'Citron' }, true],
    [{ bio: false, name: 'Citron BIO' }, false],
    [{ name: 'Le Citron jaune BIO' }, true],
    [{ name: 'Biscuits' }, false],
  ])('%o → %s', (overrides, expected) => {
    expect(isBio(product('p', overrides))).toBe(expected)
  })
})

describe('productFacts', () => {
  const kilo = product('farine', {
    name: 'Farine T55',
    itemPrice: 249,
    weightPrice: { weight: 1, unitPrice: 249, unit: 'kg' },
    itemDefinition: { type: 'pieceWeight', weight: { value: 1, unit: 'kg' } },
  })

  it('donne prix, prix au kilo, conditionnement et total pour la quantité envoyée', () => {
    expect(productFacts(kilo, { quantity: 1.5, unit: 'kg' })).toEqual({
      price: euros(249),
      unitPrice: `${euros(249)}/kg`,
      packaging: '1 kg',
      quantity: { quantity: 2, flag: null, rounded: true },
      total: euros(498),
      lowStock: null,
      promo: null,
      freshness: null,
    })
  })

  it('unités réglées à la main : remplacent le calcul', () => {
    expect(productFacts(kilo, { quantity: 1.5, unit: 'kg' }, 5)).toMatchObject({
      quantity: { quantity: 5, flag: null, rounded: false },
      total: euros(249 * 5),
    })
  })

  it('promo : prix d’avant, réduction arrondie et fin', () => {
    const promo = productFacts({ ...kilo, promo: { originalPrice: 349, until: Date.UTC(2026, 11, 2, 22, 59) } }, { quantity: 1, unit: 'kg' })
    expect(promo.promo).toEqual({ was: euros(349), percent: 29, until: '2 déc.' })
    expect(productFacts({ ...kilo, promo: { originalPrice: 349, until: null } }, { quantity: 1, unit: 'kg' }).promo?.until).toBeNull()
    expect(productFacts({ ...kilo, itemPrice: undefined, promo: { originalPrice: 349, until: null } }, { quantity: 1, unit: 'kg' }).promo).toBeNull()
  })

  it('péremption : date à Paris, à défaut fraîcheur garantie', () => {
    const at = (overrides: Partial<MmProduct>) => productFacts({ ...kilo, ...overrides }, { quantity: 1, unit: 'kg' }).freshness
    expect(at({ consumptionDate: 1796767199000, freshnessDays: 3 })).toBe('à consommer jusqu’au 8 déc.')
    expect(at({ consumptionDate: null, freshnessDays: 3 })).toBe('fraîcheur garantie 3 j')
    expect(at({})).toBeNull()
  })

  it('ramène un prix au gramme ou au centilitre au kilo ou au litre', () => {
    const grams = product('g', { itemPrice: 100, weightPrice: { weight: 250, unitPrice: 2, unit: 'g' } })
    expect(productFacts(grams, { quantity: 1, unit: null }).unitPrice).toBe(`${euros(2000)}/kg`)
    const cl = product('cl', { itemPrice: 100, weightPrice: { weight: 50, unitPrice: 1, unit: 'cl' } })
    expect(productFacts(cl, { quantity: 1, unit: null }).unitPrice).toBe(`${euros(100)}/l`)
  })

  it('sans prix au poids ni prix : rien d’inventé', () => {
    const bare = product('bare', { itemPrice: undefined, itemDefinition: { type: 'piece' } })
    expect(productFacts(bare, { quantity: null, unit: null })).toMatchObject({
      price: null,
      unitPrice: null,
      packaging: null,
      total: null,
      quantity: { quantity: 1, flag: 'no_quantity' },
    })
  })

  it('signale un stock qui ne couvre pas la quantité envoyée', () => {
    expect(productFacts({ ...kilo, availableQuantity: 1 }, { quantity: 3, unit: 'kg' }).lowStock).toBe(1)
    expect(productFacts({ ...kilo, availableQuantity: 3 }, { quantity: 3, unit: 'kg' }).lowStock).toBeNull()
  })
})

describe('isRelevant', () => {
  it.each([
    ['Licorne', 'La Terrine de canard à l’ancienne', false],
    ['Lait', 'Le Lait demi-écrémé UHT', true],
    ['Tomates cerises', 'La Tomate cerise rouge', true],
    ['Œufs', 'Les oeufs frais x6', true],
    ['Pommes de terre', 'Les Pommes de terre à chair ferme', true],
    ['Farine', 'Le Chocolat au lait', false],
    ['Lait', 'Le Lait-de-coco', true],
    ['œ', 'Terrine', true],
  ])('%s → « %s » : %s', (query, name, expected) => {
    expect(isRelevant(query, name)).toBe(expected)
  })

  it('findCandidates écarte les résultats sans rapport : article introuvable', async () => {
    const d = deps({})
    d.search = vi.fn(async () => [{ slug: 'terrine-slug', name: 'La Terrine de canard' }])
    expect(await findCandidates('Licorne', [], d)).toEqual({ ranked: [], pickFailed: false })
    expect(d.products).not.toHaveBeenCalled()
  })
})

describe('planCart avec unités réglées', () => {
  const farine = product('farine', { itemDefinition: { type: 'pieceWeight', weight: { value: 1, unit: 'kg' } } })
  const line = (id: string, quantity: number, units?: number) => ({
    item: { id, quantity, unit: 'kg' } as ShoppingItem,
    choice: farine,
    units,
  })

  it('les unités réglées remplacent le calcul, les autres articles du même produit s’y ajoutent', () => {
    const [cart] = planCart([line('a', 0.3, 4), line('b', 1.5)] as PreparedLine[])
    expect(cart.quantity).toEqual({ quantity: 6, flag: null, rounded: true })
    expect(cart.itemIds).toEqual(['a', 'b'])
  })

  it('tous réglés : somme exacte, sans arrondi signalé', () => {
    const [cart] = planCart([line('a', 0.3, 4), line('b', 1.5, 1)] as PreparedLine[])
    expect(cart.quantity).toEqual({ quantity: 5, flag: null, rounded: false })
  })
})
