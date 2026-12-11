import { createHandler, MAX_LINES, MAX_SLUGS, mergeWithCart, parseInput, type Deps } from './handler.ts'
import { MonMarcheError, type MonMarcheClient } from './client.ts'

const PASSWORD = 'mot-de-passe-secret'
const CREDS = { email: 'lucile@example.test', password: PASSWORD }
const PRODUCT = { id: 'p1', slug: 'lait', name: 'Lait' }

function fakeClient(overrides: Partial<Record<keyof MonMarcheClient, unknown>> = {}) {
  return {
    signin: vi.fn(async () => {}),
    searchProducts: vi.fn(async () => [{ slug: 'lait', name: 'Lait' }]),
    getProduct: vi.fn(async () => PRODUCT),
    myUsualProducts: vi.fn(async () => [PRODUCT]),
    listDeliverySlots: vi.fn(async () => [{ id: 's1', from: 1, to: 2, orderUntil: 0 }]),
    setDeliverySlot: vi.fn(async () => {}),
    viewCart: vi.fn(async () => ({ products: [], net: null, shipping: null, minOrderAmountReached: null, slot: null })),
    addEach: vi.fn(async (lines: { id: string }[]) => ({ results: lines.map(({ id }) => ({ id, status: 'added' })), interrupted: null })),
    ...overrides,
  } as unknown as MonMarcheClient & Record<string, ReturnType<typeof vi.fn>>
}

function setup(client = fakeClient(), signedIn: string | null = 'user-1') {
  const log = vi.fn()
  const deps: Deps = {
    fetch: vi.fn() as never,
    isSignedIn: vi.fn(async () => signedIn),
    constructorKey: { current: 'key_x' },
    log,
    createClient: () => client,
  }
  return { handler: createHandler(deps), client, log }
}

const post = (body: unknown) =>
  new Request('http://localhost/monmarche', { method: 'POST', headers: { authorization: 'Bearer t' }, body: typeof body === 'string' ? body : JSON.stringify(body) })

async function call(handler: (r: Request) => Promise<Response>, body: unknown) {
  const response = await handler(post(body))
  return { status: response.status, body: await response.json() }
}

describe('parseInput', () => {
  it.each([
    [{ action: 'search', query: '  tomate ' }, { action: 'search', query: 'tomate' }],
    [{ action: 'products', slugs: [' a ', 'b'] }, { action: 'products', slugs: ['a', 'b'] }],
    [{ action: 'slots', ...CREDS, email: ' lucile@example.test ' }, { action: 'slots', ...CREDS }],
    [{ action: 'usual', ...CREDS }, { action: 'usual', ...CREDS }],
    [{ action: 'cart', ...CREDS }, { action: 'cart', ...CREDS }],
    [
      { action: 'fill', ...CREDS, slotId: 's1', lines: [{ id: 'p1', quantity: 2 }] },
      { action: 'fill', ...CREDS, slotId: 's1', lines: [{ id: 'p1', quantity: 2 }] },
    ],
  ])('accepte %j', (body, expected) => {
    expect(parseInput(body)).toEqual(expected)
  })

  it('garde le mot de passe tel quel (espaces compris)', () => {
    expect(parseInput({ action: 'slots', email: 'a@b.test', password: ' a b ' })).toMatchObject({ password: ' a b ' })
  })

  it.each([
    [null, 'Action inconnue.', 400],
    [{ action: 'order' }, 'Action inconnue.', 400],
    [{ action: 'search', query: '  ' }, 'Recherche vide.', 400],
    [{ action: 'search', query: 'x'.repeat(101) }, 'Recherche vide.', 400],
    [{ action: 'products', slugs: [] }, 'Produits invalides.', 400],
    [{ action: 'products' }, 'Produits invalides.', 400],
    [{ action: 'products', slugs: ['a', 3] }, 'Produits invalides.', 400],
    [{ action: 'products', slugs: Array.from({ length: MAX_SLUGS + 1 }, (_, i) => `s${i}`) }, '30 produits au plus.', 413],
    [{ action: 'slots', email: 'a@b.test' }, 'E-mail et mot de passe Mon Marché requis.', 400],
    [{ action: 'slots', password: 'x' }, 'E-mail et mot de passe Mon Marché requis.', 400],
    [{ action: 'slots', email: 'a@b.test', password: 'x'.repeat(201) }, 'E-mail et mot de passe Mon Marché requis.', 400],
    [{ action: 'fill', ...CREDS, lines: [{ id: 'p', quantity: 1 }] }, 'Créneau manquant.', 400],
    [{ action: 'fill', ...CREDS, slotId: 's1', lines: [] }, 'Rien à envoyer.', 400],
    [{ action: 'fill', ...CREDS, slotId: 's1' }, 'Rien à envoyer.', 400],
    [{ action: 'fill', ...CREDS, slotId: 's1', lines: Array.from({ length: MAX_LINES + 1 }, () => ({ id: 'p', quantity: 1 })) }, '150 articles au plus.', 413],
    [{ action: 'fill', ...CREDS, slotId: 's1', lines: [null] }, 'Article invalide.', 400],
    [{ action: 'fill', ...CREDS, slotId: 's1', lines: [{ id: 'p', quantity: 0 }] }, 'Article invalide.', 400],
    [{ action: 'fill', ...CREDS, slotId: 's1', lines: [{ id: 'p', quantity: 1.5 }] }, 'Article invalide.', 400],
    [{ action: 'fill', ...CREDS, slotId: 's1', lines: [{ id: 'p', quantity: 100 }] }, 'Article invalide.', 400],
    [{ action: 'fill', ...CREDS, slotId: 's1', lines: [{ quantity: 1 }] }, 'Article invalide.', 400],
  ])('refuse %j', (body, message, status) => {
    expect(() => parseInput(body)).toThrow(expect.objectContaining({ message, status }))
  })
})

describe('createHandler', () => {
  it('répond au préflight CORS et refuse les autres méthodes', async () => {
    const { handler } = setup()
    expect((await handler(new Request('http://localhost/', { method: 'OPTIONS' }))).status).toBe(200)
    expect((await handler(new Request('http://localhost/?password=x', { method: 'GET' }))).status).toBe(405)
  })

  it('refuse une personne non connectée à food-app, sans toucher à Mon Marché', async () => {
    const { handler, client } = setup(fakeClient(), null)
    expect(await call(handler, { action: 'slots', ...CREDS })).toEqual({ status: 401, body: { error: 'Connexion requise.' } })
    expect(client.signin).not.toHaveBeenCalled()
  })

  it('corps illisible ou invalide → 400 / 413', async () => {
    const { handler } = setup()
    expect(await call(handler, '{pas du json')).toEqual({ status: 400, body: { error: 'Requête invalide.' } })
    expect(await call(handler, { action: 'search' })).toEqual({ status: 400, body: { error: 'Recherche vide.' } })
  })

  it('search et products : sans identifiants Mon Marché', async () => {
    const { handler, client } = setup()
    expect(await call(handler, { action: 'search', query: 'lait' })).toEqual({ status: 200, body: { products: [{ slug: 'lait', name: 'Lait' }] } })
    expect(await call(handler, { action: 'products', slugs: ['lait'] })).toEqual({ status: 200, body: { products: [PRODUCT] } })
    expect(client.signin).not.toHaveBeenCalled()
  })

  it('products : produit introuvable → null, les autres suivent', async () => {
    const getProduct = vi.fn(async (slug: string) => {
      if (slug === 'disparu') throw new MonMarcheError('not_found', 404)
      return PRODUCT
    })
    const { handler } = setup(fakeClient({ getProduct }))
    expect(await call(handler, { action: 'products', slugs: ['disparu', 'lait'] })).toEqual({ status: 200, body: { products: [null, PRODUCT] } })
  })

  it('products : autre erreur → arrêt avec son code', async () => {
    const { handler } = setup(fakeClient({ getProduct: vi.fn().mockRejectedValue(new MonMarcheError('upstream', 500)) }))
    expect(await call(handler, { action: 'products', slugs: ['lait'] })).toEqual({ status: 502, body: { error: 'Mon Marché ne répond pas comme prévu.', code: 'upstream' } })
  })

  it.each([
    ['slots', { slots: [{ id: 's1', from: 1, to: 2, orderUntil: 0 }] }],
    ['usual', { products: [PRODUCT] }],
    ['cart', { cart: { products: [], net: null, shipping: null, minOrderAmountReached: null, slot: null } }],
  ])('%s : se connecte avec les identifiants reçus puis répond', async (action, expected) => {
    const { handler, client } = setup()
    expect(await call(handler, { action, ...CREDS })).toEqual({ status: 200, body: expected })
    expect(client.signin).toHaveBeenCalledWith(CREDS.email, PASSWORD)
  })

  it('fill : connexion, créneau, ajouts un par un, panier ; jamais le jeton ni le mot de passe dans la réponse', async () => {
    const { handler, client } = setup()
    const lines = [
      { id: 'p1', quantity: 1 },
      { id: 'p2', quantity: 2 },
    ]
    const { status, body } = await call(handler, { action: 'fill', ...CREDS, slotId: 's1', lines })
    expect(status).toBe(200)
    expect(body).toEqual({
      results: [
        { id: 'p1', status: 'added' },
        { id: 'p2', status: 'added' },
      ],
      interrupted: null,
      cart: { products: [], net: null, shipping: null, minOrderAmountReached: null, slot: null },
    })
    expect(client.setDeliverySlot).toHaveBeenCalledWith('s1')
    expect(client.addEach).toHaveBeenCalledWith(lines)
    expect(JSON.stringify(body)).not.toContain(PASSWORD)
  })

  it('fill : fusion avec le panier, un produit déjà là en quantité suffisante n’est pas renvoyé', async () => {
    const cart = (products: { id: string; quantity: number | null }[]) => ({ products, net: null, shipping: null, minOrderAmountReached: null, slot: null })
    const viewCart = vi
      .fn()
      .mockResolvedValueOnce(cart([
        { id: 'p1', quantity: 3 },
        { id: 'p2', quantity: 1 },
        { id: 'autre', quantity: 4 },
      ]))
      .mockResolvedValueOnce(cart([]))
    const { handler, client } = setup(fakeClient({ viewCart }))
    const lines = [
      { id: 'p1', quantity: 2 },
      { id: 'p2', quantity: 2 },
      { id: 'p3', quantity: 1 },
    ]
    const { body } = await call(handler, { action: 'fill', ...CREDS, slotId: 's1', lines })
    expect(client.addEach).toHaveBeenCalledWith([
      { id: 'p2', quantity: 2 },
      { id: 'p3', quantity: 1 },
    ])
    expect(body.results).toEqual([
      { id: 'p1', status: 'added' },
      { id: 'p2', status: 'added' },
      { id: 'p3', status: 'added' },
    ])
  })

  it('fill : session expirée en lisant le panier → 422, rien n’est ajouté', async () => {
    const { handler, client } = setup(fakeClient({ viewCart: vi.fn().mockRejectedValue(new MonMarcheError('session', 401)) }))
    expect((await call(handler, { action: 'fill', ...CREDS, slotId: 's1', lines: [{ id: 'p1', quantity: 1 }] })).status).toBe(422)
    expect(client.addEach).not.toHaveBeenCalled()
  })

  it('fill interrompu : résultats partiels, sans relire le panier', async () => {
    const addEach = vi.fn(async () => ({ results: [{ id: 'p1', status: 'not_sent' }], interrupted: 'session' }))
    const { handler, client } = setup(fakeClient({ addEach }))
    expect(await call(handler, { action: 'fill', ...CREDS, slotId: 's1', lines: [{ id: 'p1', quantity: 1 }] })).toEqual({
      status: 200,
      body: { results: [{ id: 'p1', status: 'not_sent' }], interrupted: 'session', cart: null },
    })
    expect(client.viewCart).toHaveBeenCalledTimes(1)
  })

  it('fill : créneau pris → 409, rien n’est ajouté', async () => {
    const { handler, client } = setup(fakeClient({ setDeliverySlot: vi.fn().mockRejectedValue(new MonMarcheError('slot', 409)) }))
    expect(await call(handler, { action: 'fill', ...CREDS, slotId: 's1', lines: [{ id: 'p1', quantity: 1 }] })).toEqual({
      status: 409,
      body: { error: 'Ce créneau n’est plus disponible : choisis-en un autre.', code: 'slot' },
    })
    expect(client.addEach).not.toHaveBeenCalled()
  })

  it.each([
    ['credentials', 422],
    ['session', 422],
    ['search_key', 503],
    ['not_found', 404],
  ] as const)('erreur « %s » → %i avec son code', async (code, status) => {
    const { handler } = setup(fakeClient({ signin: vi.fn().mockRejectedValue(new MonMarcheError(code)) }))
    const result = await call(handler, { action: 'slots', ...CREDS })
    expect(result.status).toBe(status)
    expect(result.body.code).toBe(code)
  })

  it('journal : jamais de corps, d’identifiant ni de message d’erreur', async () => {
    const signin = vi.fn().mockRejectedValueOnce(new MonMarcheError('credentials', 401)).mockRejectedValueOnce(new Error(`boom ${PASSWORD}`))
    const { handler, log } = setup(fakeClient({ signin }))
    await call(handler, { action: 'slots', ...CREDS })
    const unexpected = await call(handler, { action: 'slots', ...CREDS })
    await call(handler, { action: 'search', query: 'lait' })
    expect(unexpected).toEqual({ status: 500, body: { error: 'L’échange avec Mon Marché a échoué.' } })
    expect(log.mock.calls).toEqual([
      ['mon marché : refusé', { action: 'slots', code: 'credentials', status: 401 }],
      ['mon marché : erreur', { action: 'slots', error: 'Error' }],
      ['mon marché : réussi', { action: 'search', ms: expect.any(Number) }],
    ])
    expect(JSON.stringify(log.mock.calls)).not.toMatch(new RegExp(`${PASSWORD}|${CREDS.email}`))
  })

  it('erreur qui n’est pas un objet Error → journalisée par son type seulement', async () => {
    const { handler, log } = setup(fakeClient({ signin: vi.fn().mockRejectedValue('texte') }))
    expect((await call(handler, { action: 'cart', ...CREDS })).status).toBe(500)
    expect(log).toHaveBeenCalledWith('mon marché : erreur', { action: 'cart', error: 'string' })
  })

  it('sans client injecté : crée le vrai client avec le fetch et la clé fournis', async () => {
    const doFetch = vi.fn(async () => new Response(JSON.stringify({ response: { results: [{ value: 'Lait', data: { id: 'lait' } }] } })))
    const handler = createHandler({ fetch: doFetch as never, isSignedIn: async () => 'u', constructorKey: { current: 'key_Configuree12345' } })
    expect(await call(handler, { action: 'search', query: 'lait' })).toEqual({ status: 200, body: { products: [{ slug: 'lait', name: 'Lait', bio: false, labelRouge: false, antiGaspi: false, producer: null, image: null }] } })
    expect(new URL(String((doFetch.mock.calls[0] as unknown[])[0])).searchParams.get('key')).toBe('key_Configuree12345')
  })
})

describe('mergeWithCart', () => {
  const cart = (products: { id: string; quantity: number | null }[]) => ({ products: products.map((p) => ({ ...p, name: '', net: null })), net: null, shipping: null, minOrderAmountReached: null, slot: null })

  it.each([
    ['absent du panier : envoyé', [], { send: [{ id: 'p', quantity: 2 }], kept: [] }],
    ['moins que le besoin : monte au besoin', [{ id: 'p', quantity: 1 }], { send: [{ id: 'p', quantity: 2 }], kept: [] }],
    ['autant que le besoin : gardé tel quel', [{ id: 'p', quantity: 2 }], { send: [], kept: [{ id: 'p', status: 'added' }] }],
    ['plus que le besoin : jamais baissé', [{ id: 'p', quantity: 5 }], { send: [], kept: [{ id: 'p', status: 'added' }] }],
    ['quantité au panier inconnue : envoyé', [{ id: 'p', quantity: null }], { send: [{ id: 'p', quantity: 2 }], kept: [] }],
  ])('%s', (_, products, expected) => {
    expect(mergeWithCart([{ id: 'p', quantity: 2 }], cart(products))).toEqual(expected)
  })
})
