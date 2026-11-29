import { BASE_URL, createMonMarcheClient, DEFAULT_CONSTRUCTOR_KEY, discoverConstructorKey, MonMarcheError, SEARCH_URL, UNAVAILABLE_CODE } from './client.ts'

type Route = (url: URL, init: RequestInit) => Response | Promise<Response> | undefined

const PASSWORD = 'mot-de-passe-secret'
const TOKEN = 'jeton-secret'
const NOW = Date.UTC(2026, 10, 28, 12)

const ok = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, ...init })
const status = (code: number, body: unknown = {}) => new Response(JSON.stringify(body), { status: code })

/** Fetch simulé : la première route qui répond gagne ; appel non prévu → erreur du test. */
function fakeFetch(...routes: Route[]) {
  return vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input))
    for (const route of routes) {
      const response = await route(url, init)
      if (response) return response
    }
    throw new Error(`appel non prévu : ${init.method ?? 'GET'} ${url}`)
  })
}

const on = (method: string, path: string, reply: (init: RequestInit, url: URL) => Response): Route => (url, init) =>
  (init.method ?? 'GET') === method && url.href.startsWith(path.startsWith('http') ? path : `${BASE_URL}${path}`) ? reply(init, url) : undefined

const signinOk = on('POST', '/api/auth/signin', () => {
  const headers = new Headers()
  headers.append('set-cookie', `session=${TOKEN}-cookie; Max-Age=5184000; HttpOnly`)
  headers.append('set-cookie', 'autre=1; Path=/')
  return ok({ id: 'u1', email: 'lucile@example.test', firstName: 'L', accessToken: TOKEN }, { headers })
})

const ADDRESS = {
  formattedAddress: '1 rue de test',
  location: { lat: 48.8, lng: 2.3 },
  addressComponents: { postalCode: '75011', countryCode: 'FR' },
  note: 'code 1234',
}
const slot = (id: string, from: number, extra: Record<string, unknown> = {}) => ({
  id,
  from,
  to: from + 2 * 3_600_000,
  orderUntil: from - 11 * 3_600_000,
  isFull: false,
  isExpired: false,
  isExcluded: false,
  deliveryMode: 'home',
  ...extra,
})
const DAY = 24 * 3_600_000
const SLOTS = [
  slot('s-late', NOW + 2 * DAY),
  slot('s-early', NOW + DAY),
  slot('s-full', NOW + DAY, { isFull: true }),
  slot('s-expired', NOW + DAY, { isExpired: true }),
  slot('s-excluded', NOW + DAY, { isExcluded: true }),
  slot('s-too-late', NOW + DAY, { orderUntil: NOW - 1 }),
  { id: 's-broken' },
]
const addressesOk = on('GET', '/api/account/addresses', () => ok({ items: [ADDRESS] }))
const slotsOk = on('POST', '/api/addresses/deliverySlots2', () => ok({ deliveryZones: [{ id: 'z1', name: 'Paris', deliverySlots: SLOTS }, null] }))

const DETAIL = {
  id: 'WcfOfldPeT',
  sku: 'SKU1',
  slug: 'pommes-de-terre',
  name: 'Pommes de terre',
  origin: 'France',
  enabled: true,
  availableQuantity: 12,
  shortage: null,
  itemPrice: 359,
  weightPrice: { weight: 750, unitPrice: 479, unit: 'kg' },
  pricing: { sellPrices: { perWeightUnit: { net: 479 } } },
  itemDefinition: { type: 'pieceWeight' },
  granularity: 1,
  packSize: 1,
  consumptionDate: 1796767199000,
  freshnessWarranty: 3,
  promo: { active: true, itemOriginalPrice: 449, conditions: { endDate: 1796252399999 } },
}

function client(fetchImpl: ReturnType<typeof fakeFetch>, key = { current: DEFAULT_CONSTRUCTOR_KEY }) {
  return createMonMarcheClient({ fetch: fetchImpl as unknown as typeof fetch, constructorKey: key, now: () => NOW })
}

async function signedIn(...routes: Route[]) {
  const doFetch = fakeFetch(signinOk, ...routes)
  const c = client(doFetch)
  await c.signin('lucile@example.test', PASSWORD)
  return { c, doFetch }
}

function headersOf(init: RequestInit): Record<string, string> {
  return init.headers as Record<string, string>
}

describe('signin', () => {
  it('envoie le mot de passe dans le corps du POST seulement et garde jeton et cookie pour la suite', async () => {
    const { c, doFetch } = await signedIn(on('GET', '/api/cart', () => ok({ products: [] })))
    expect(c.signedIn).toBe(true)
    const [url, init] = doFetch.mock.calls[0]
    expect(String(url)).toBe(`${BASE_URL}/api/auth/signin`)
    expect(String(url)).not.toContain(PASSWORD)
    expect(init!.method).toBe('POST')
    expect(JSON.parse(String(init!.body))).toEqual({ email: 'lucile@example.test', password: PASSWORD })
    await c.viewCart()
    const cartHeaders = headersOf(doFetch.mock.calls[1][1]!)
    expect(cartHeaders.Authorization).toBe(`Bearer ${TOKEN}`)
    expect(cartHeaders.Cookie).toBe(`session=${TOKEN}-cookie; autre=1`)
    expect(doFetch.mock.calls[1][1]!.body).toBeUndefined()
  })

  it('se passe du cookie quand Mon Marché n’en pose pas', async () => {
    const doFetch = fakeFetch(on('POST', '/api/auth/signin', () => ok({ accessToken: TOKEN })), on('GET', '/api/cart', () => ok({})))
    const c = client(doFetch)
    await c.signin('a@b.test', PASSWORD)
    await c.viewCart()
    expect(headersOf(doFetch.mock.calls[1][1]!).Cookie).toBeUndefined()
  })

  it.each([400, 401, 403])('identifiants refusés (%i) → erreur typée, sans rien de la réponse', async (code) => {
    const doFetch = fakeFetch(on('POST', '/api/auth/signin', () => status(code, { message: `refus ${PASSWORD}` })))
    const c = client(doFetch)
    const error = await c.signin('a@b.test', PASSWORD).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(MonMarcheError)
    expect(error).toMatchObject({ code: 'credentials', status: code })
    expect(String((error as Error).message)).not.toContain(PASSWORD)
    expect(c.signedIn).toBe(false)
  })

  it.each([
    ['erreur serveur', () => status(500, { accessToken: TOKEN })],
    ['réponse sans jeton', () => ok({ id: 'u1' })],
    ['réponse illisible', () => new Response('<html>', { status: 200 })],
  ])('%s → erreur « upstream »', async (_label, reply) => {
    const c = client(fakeFetch(on('POST', '/api/auth/signin', reply)))
    await expect(c.signin('a@b.test', PASSWORD)).rejects.toMatchObject({ code: 'upstream' })
    expect(c.signedIn).toBe(false)
  })

  it('réseau coupé → erreur « upstream » qui ne reprend pas l’erreur d’origine', async () => {
    const doFetch = vi.fn(async () => {
      throw new TypeError(`échec avec ${PASSWORD}`)
    })
    const error = await client(doFetch as never).signin('a@b.test', PASSWORD).catch((e: unknown) => e)
    expect(error).toMatchObject({ code: 'upstream', status: null })
    expect((error as Error).message).not.toContain(PASSWORD)
  })

  it('une nouvelle connexion refusée oublie le jeton précédent', async () => {
    let attempt = 0
    const c = client(fakeFetch(on('POST', '/api/auth/signin', () => (attempt++ ? status(401) : ok({ accessToken: TOKEN })))))
    await c.signin('a@b.test', PASSWORD)
    await expect(c.signin('a@b.test', 'faux')).rejects.toMatchObject({ code: 'credentials' })
    expect(c.signedIn).toBe(false)
    await expect(c.viewCart()).rejects.toMatchObject({ code: 'session' })
  })
})

describe('appels connectés', () => {
  it('sans connexion → « session », sans appel réseau', async () => {
    const doFetch = fakeFetch()
    const c = client(doFetch)
    await expect(c.viewCart()).rejects.toMatchObject({ code: 'session' })
    await expect(c.myUsualProducts()).rejects.toMatchObject({ code: 'session' })
    await expect(c.addToCart('p1', 1)).rejects.toMatchObject({ code: 'session' })
    expect(doFetch).not.toHaveBeenCalled()
  })

  it.each([401, 403])('jeton refusé (%i) → « session »', async (code) => {
    const { c } = await signedIn(on('GET', '/api/cart', () => status(code)))
    await expect(c.viewCart()).rejects.toMatchObject({ code: 'session', status: code })
  })

  it('autre erreur → « upstream » avec le statut', async () => {
    const { c } = await signedIn(on('GET', '/api/account/top-products', () => status(500)))
    await expect(c.myUsualProducts()).rejects.toMatchObject({ code: 'upstream', status: 500 })
  })

  it('produits habituels au format du détail, lignes incomplètes ignorées', async () => {
    const { c } = await signedIn(on('GET', '/api/account/top-products', () => ok({ items: [DETAIL, { id: 'x' }, 'bruit'] })))
    expect(await c.myUsualProducts()).toEqual([expect.objectContaining({ id: 'WcfOfldPeT', origin: 'France', slug: 'pommes-de-terre' })])
  })
})

describe('searchProducts', () => {
  const results = {
    response: {
      results: [
        { value: 'Tomate ronde', data: { id: 'tomate-ronde', price: 4.99 } },
        {
          value: 'Citron BIO',
          data: {
            id: 'citron-bio',
            is_bio: true,
            is_label_rouge: true,
            is_antigaspi: true,
            fournisseur: 'Biofrais (FL)',
            image_url: 'https://res.cloudinary.com/citron.jpg',
          },
        },
        { value: 'Photo http', data: { id: 'photo-http', image_url: 'http://exemple.test/a.jpg' } },
        { value: 'Sans slug', data: {} },
        { data: { id: 'sans-nom' } },
      ],
    },
  }

  it('cherche sur Constructor.io sans connexion, garde labels, fournisseur et photo https, pas le prix', async () => {
    const doFetch = fakeFetch(on('GET', `${SEARCH_URL}/search/`, () => ok(results)))
    const found = await client(doFetch).searchProducts('tomate cerise', 5)
    const plain = { bio: false, labelRouge: false, antiGaspi: false, producer: null, image: null }
    expect(found).toEqual([
      { slug: 'tomate-ronde', name: 'Tomate ronde', ...plain },
      {
        slug: 'citron-bio',
        name: 'Citron BIO',
        bio: true,
        labelRouge: true,
        antiGaspi: true,
        producer: 'Biofrais (FL)',
        image: 'https://res.cloudinary.com/citron.jpg',
      },
      { slug: 'photo-http', name: 'Photo http', ...plain },
    ])
    const [url, init] = doFetch.mock.calls[0]
    const parsed = new URL(String(url))
    expect(parsed.pathname).toBe('/search/tomate%20cerise')
    expect(parsed.searchParams.get('key')).toBe(DEFAULT_CONSTRUCTOR_KEY)
    expect(parsed.searchParams.get('num_results_per_page')).toBe('5')
    expect(parsed.searchParams.get('_dt')).toBe(String(NOW))
    expect(headersOf(init!).Authorization).toBeUndefined()
  })

  it('réponse sans résultats → liste vide', async () => {
    expect(await client(fakeFetch(on('GET', `${SEARCH_URL}/search/`, () => ok({})))).searchProducts('rien')).toEqual([])
  })

  it('clé refusée → retrouve la clé sur le site, réessaie et la garde pour la suite', async () => {
    const key = { current: 'key_PerimeePerimee' }
    const doFetch = fakeFetch(
      (url) => (url.origin === SEARCH_URL ? (url.searchParams.get('key') === 'key_NouvelleCle1234' ? ok(results) : status(401)) : undefined),
      on('GET', `${BASE_URL}/`, () => new Response('<script>window.cfg={"cio":"key_NouvelleCle1234"}</script>')),
    )
    const c = client(doFetch, key)
    expect(await c.searchProducts('tomate')).toHaveLength(3)
    expect(key.current).toBe('key_NouvelleCle1234')
    await c.searchProducts('tomate')
    expect(doFetch.mock.calls.filter(([url]) => String(url).startsWith(`${BASE_URL}/`))).toHaveLength(1)
  })

  it.each([
    ['aucune clé trouvée', () => new Response('<html></html>')],
    ['la même clé', () => new Response(`<html>${DEFAULT_CONSTRUCTOR_KEY}</html>`)],
  ])('clé refusée et %s → erreur « search_key »', async (_label, home) => {
    const doFetch = fakeFetch(on('GET', `${SEARCH_URL}/search/`, () => status(403)), on('GET', `${BASE_URL}/`, home))
    await expect(client(doFetch).searchProducts('tomate')).rejects.toMatchObject({ code: 'search_key', status: 403 })
  })

  it('clé retrouvée elle aussi refusée → « search_key », clé en cours inchangée', async () => {
    const key = { current: DEFAULT_CONSTRUCTOR_KEY }
    const doFetch = fakeFetch(on('GET', `${SEARCH_URL}/search/`, () => status(401)), on('GET', `${BASE_URL}/`, () => new Response('key_AutreCleAutreCle')))
    await expect(client(doFetch, key).searchProducts('tomate')).rejects.toMatchObject({ code: 'search_key' })
    expect(key.current).toBe(DEFAULT_CONSTRUCTOR_KEY)
  })

  it.each([
    ['erreur serveur', () => status(500)],
    ['réponse illisible', () => new Response('nope')],
  ])('%s → « upstream »', async (_label, reply) => {
    await expect(client(fakeFetch(on('GET', `${SEARCH_URL}/search/`, reply))).searchProducts('x')).rejects.toMatchObject({ code: 'upstream' })
  })

  it('réseau coupé → « upstream »', async () => {
    const doFetch = vi.fn(async () => {
      throw new TypeError('réseau')
    })
    await expect(client(doFetch as never).searchProducts('x')).rejects.toMatchObject({ code: 'upstream' })
  })
})

describe('discoverConstructorKey', () => {
  const page = (html: string): Route => (url) => (url.href === `${BASE_URL}/` ? new Response(html) : undefined)
  const js = (path: string, body: string) => on('GET', `${BASE_URL}${path}`, () => new Response(body))

  it('lit la clé dans un morceau chargé à la demande, cité par un script de la page', async () => {
    const doFetch = fakeFetch(
      (url) => (url.pathname === '/' ? new Response('<script defer src="/_next/static/chunks/main.js"></script><script src="https://cdn.example/x.js"></script>') : undefined),
      js('/_next/static/chunks/main.js', 'self.__BUILD_MANIFEST={"/recherche":["static/chunks/pages/recherche-ab12.js","static/chunks/main.js"]}'),
      js('/_next/static/chunks/pages/recherche-ab12.js', 'new ConstructorIO({apiKey:"key_DansLeMorceau99"})'),
    )
    expect(await discoverConstructorKey(doFetch as never)).toBe('key_DansLeMorceau99')
    expect(doFetch.mock.calls.map(([url]) => String(url))).not.toContain('https://cdn.example/x.js')
    expect(doFetch.mock.calls.filter(([url]) => String(url).endsWith('/main.js'))).toHaveLength(1)
  })

  it('suit les chemins absolus /_next/ et ignore les scripts en erreur ou injoignables', async () => {
    const doFetch = fakeFetch(
      page('<script src="/a.js"></script><script src="/b.js"></script><script src="/c.js"></script>'),
      on('GET', `${BASE_URL}/a.js`, () => status(404)),
      (url) => {
        if (url.pathname === '/b.js') throw new TypeError('réseau')
        return undefined
      },
      js('/c.js', 'import("/_next/static/chunks/d.js")'),
      js('/_next/static/chunks/d.js', '"key_CheminAbsolu123"'),
    )
    expect(await discoverConstructorKey(doFetch as never)).toBe('key_CheminAbsolu123')
  })

  it('page d’accueil injoignable ou en erreur → null', async () => {
    expect(await discoverConstructorKey(fakeFetch(on('GET', `${BASE_URL}/`, () => status(503))) as never)).toBeNull()
    const down = vi.fn(async () => {
      throw new TypeError('réseau')
    })
    expect(await discoverConstructorKey(down as never)).toBeNull()
  })

  it('s’arrête après un nombre borné de scripts', async () => {
    const doFetch = fakeFetch(page('<script src="/_next/static/chunks/c0.js"></script>'), (url) => {
      const n = Number(/c(\d+)\.js$/.exec(url.pathname)?.[1])
      return Number.isNaN(n) ? undefined : new Response(`"static/chunks/c${n + 1}.js"`)
    })
    expect(await discoverConstructorKey(doFetch as never)).toBeNull()
    expect(doFetch.mock.calls.length).toBe(61)
  })

  it('ignore une adresse de script invalide', async () => {
    const doFetch = fakeFetch(page('<script src="http://[mal formée"></script>'))
    expect(await discoverConstructorKey(doFetch as never)).toBeNull()
  })
})

describe('getProduct', () => {
  it('lit prix, origine et disponibilité dans le détail, sans connexion', async () => {
    const doFetch = fakeFetch(on('GET', '/api/articleDetailBySlug/pommes-de-terre', () => ok(DETAIL)))
    expect(await client(doFetch).getProduct('pommes-de-terre')).toEqual({
      id: 'WcfOfldPeT',
      slug: 'pommes-de-terre',
      sku: 'SKU1',
      name: 'Pommes de terre',
      origin: 'France',
      enabled: true,
      availableQuantity: 12,
      shortage: null,
      itemPrice: 359,
      weightPrice: { weight: 750, unitPrice: 479, unit: 'kg' },
      itemDefinition: { type: 'pieceWeight' },
      granularity: 1,
      packSize: 1,
      promo: { originalPrice: 449, until: 1796252399999 },
      consumptionDate: 1796767199000,
      freshnessDays: 3,
    })
    expect(headersOf(doFetch.mock.calls[0][1]!).Authorization).toBeUndefined()
  })

  it.each([
    ['inactive', { active: false, itemOriginalPrice: 449 }],
    ['sans prix d’avant', { active: true }],
    ['prix d’avant pas plus cher', { active: true, itemOriginalPrice: 359 }],
  ])('promo %s : ignorée', async (_label, promo) => {
    const doFetch = fakeFetch(on('GET', '/api/articleDetailBySlug/', () => ok({ ...DETAIL, promo })))
    expect((await client(doFetch).getProduct('pommes-de-terre')).promo).toBeNull()
  })

  it('produit indisponible et champs absents : valeurs nulles, slug demandé gardé', async () => {
    const raw = { id: 'p2', name: 'Lait', enabled: false, shortage: 'Arrivage épuisé.', availableQuantity: 'beaucoup', weightPrice: {} }
    const product = await client(fakeFetch(on('GET', '/api/articleDetailBySlug/', () => ok(raw)))).getProduct('lait demi')
    expect(product).toMatchObject({
      id: 'p2',
      slug: 'lait demi',
      sku: null,
      origin: null,
      enabled: false,
      availableQuantity: null,
      shortage: 'Arrivage épuisé.',
      itemPrice: null,
      weightPrice: { weight: null, unitPrice: null, unit: null },
      itemDefinition: null,
      granularity: null,
      packSize: null,
      promo: null,
      consumptionDate: null,
      freshnessDays: null,
    })
  })

  it('encode le slug dans l’adresse', async () => {
    const doFetch = fakeFetch(on('GET', '/api/articleDetailBySlug/', () => ok(DETAIL)))
    await client(doFetch).getProduct('a/b c')
    expect(String(doFetch.mock.calls[0][0])).toBe(`${BASE_URL}/api/articleDetailBySlug/a%2Fb%20c`)
  })

  it.each([
    [404, 'not_found'],
    [500, 'upstream'],
  ])('statut %i → « %s »', async (code, expected) => {
    await expect(client(fakeFetch(on('GET', '/api/articleDetailBySlug/', () => status(code)))).getProduct('x')).rejects.toMatchObject({ code: expected })
  })

  it('détail sans id → « upstream »', async () => {
    await expect(client(fakeFetch(on('GET', '/api/articleDetailBySlug/', () => ok({ name: 'x' })))).getProduct('x')).rejects.toMatchObject({ code: 'upstream' })
  })
})

describe('créneaux', () => {
  it('liste les créneaux libres de la première adresse, triés, sans les pleins, expirés, exclus ou hors délai', async () => {
    const { c, doFetch } = await signedIn(addressesOk, slotsOk)
    expect(await c.listDeliverySlots()).toEqual([
      { id: 's-early', from: NOW + DAY, to: NOW + DAY + 2 * 3_600_000, orderUntil: NOW + DAY - 11 * 3_600_000 },
      { id: 's-late', from: NOW + 2 * DAY, to: NOW + 2 * DAY + 2 * 3_600_000, orderUntil: NOW + 2 * DAY - 11 * 3_600_000 },
    ])
    const slotsCall = doFetch.mock.calls.find(([url]) => String(url).endsWith('/deliverySlots2'))!
    expect(JSON.parse(String(slotsCall[1]!.body))).toEqual({ postalCode: '75011', countryCode: 'FR', location: ADDRESS.location })
  })

  it('aucune adresse sur le compte → « slot »', async () => {
    const { c } = await signedIn(on('GET', '/api/account/addresses', () => ok({ items: [] })))
    await expect(c.listDeliverySlots()).rejects.toMatchObject({ code: 'slot' })
  })

  it('pose le créneau avec l’adresse et la zone sans sa liste de créneaux', async () => {
    let sent: Record<string, unknown> = {}
    const { c } = await signedIn(
      addressesOk,
      slotsOk,
      on('PATCH', '/api/cart/delivery2', (init) => {
        sent = JSON.parse(String(init.body))
        return ok({ id: 'cart' })
      }),
    )
    await c.setDeliverySlot('s-early')
    expect(sent).toEqual({
      timeSlot: SLOTS[1],
      delivery: {
        note: 'code 1234',
        address: { formattedAddress: ADDRESS.formattedAddress, location: ADDRESS.location, addressComponents: ADDRESS.addressComponents },
        deliveryZone: { id: 'z1', name: 'Paris' },
      },
      reasonForChange: 'new address',
    })
  })

  it('réutilise la liste déjà lue et met une note vide si l’adresse n’en a pas', async () => {
    const noNote = { ...ADDRESS, note: undefined }
    let sent: { delivery?: { note?: string } } = {}
    const { c, doFetch } = await signedIn(
      on('GET', '/api/account/addresses', () => ok({ items: [noNote] })),
      slotsOk,
      on('PATCH', '/api/cart/delivery2', (init) => {
        sent = JSON.parse(String(init.body))
        return ok({})
      }),
    )
    await c.listDeliverySlots()
    await c.setDeliverySlot('s-late')
    expect(doFetch.mock.calls.filter(([url]) => String(url).endsWith('/deliverySlots2'))).toHaveLength(1)
    expect(sent.delivery?.note).toBe('')
  })

  it.each(['s-full', 'inconnu'])('créneau %s (plus libre) → « slot », sans pose', async (id) => {
    const { c, doFetch } = await signedIn(addressesOk, slotsOk)
    await expect(c.setDeliverySlot(id)).rejects.toMatchObject({ code: 'slot' })
    expect(doFetch.mock.calls.some(([url]) => String(url).endsWith('/delivery2'))).toBe(false)
  })

  it.each([
    [409, 'slot'],
    [400, 'slot'],
    [401, 'session'],
    [503, 'upstream'],
  ])('pose refusée (%i) → « %s »', async (code, expected) => {
    const { c } = await signedIn(addressesOk, slotsOk, on('PATCH', '/api/cart/delivery2', () => status(code)))
    await expect(c.setDeliverySlot('s-early')).rejects.toMatchObject({ code: expected })
  })

  it('pose impossible faute de réseau → « upstream »', async () => {
    const { c } = await signedIn(addressesOk, slotsOk, (url) => {
      if (url.pathname.endsWith('/delivery2')) throw new TypeError('réseau')
      return undefined
    })
    await expect(c.setDeliverySlot('s-early')).rejects.toMatchObject({ code: 'upstream', status: null })
  })
})

describe('panier', () => {
  it('lit les lignes, les montants et le créneau du panier', async () => {
    const { c } = await signedIn(
      on('GET', '/api/cart', () =>
        ok({
          id: 'cart',
          delivery: { timeSlot: { from: 1, to: 2, orderUntil: 0 }, timeSlotValidity: 'valid', timeSlotStatus: 'valid' },
          products: [
            { id: 'p1', name: 'Lait', quotation2: { count: { quantity: 2 }, totals: { net: 258 } } },
            { id: 'p2', quotation: { count: 3 } },
            { name: 'sans id' },
          ],
          price: { quotation: { net: 1200, shipping: 599, preparationFee: 0 } },
          minOrderAmountReached: false,
        }),
      ),
    )
    expect(await c.viewCart()).toEqual({
      products: [
        { id: 'p1', name: 'Lait', quantity: 2, net: 258 },
        { id: 'p2', name: '', quantity: 3, net: null },
      ],
      net: 1200,
      shipping: 599,
      minOrderAmountReached: false,
      slot: { from: 1, to: 2, orderUntil: 0, validity: 'valid' },
    })
  })

  it('panier vide sans créneau', async () => {
    const { c } = await signedIn(on('GET', '/api/cart', () => ok({})))
    expect(await c.viewCart()).toEqual({ products: [], net: null, shipping: null, minOrderAmountReached: null, slot: null })
  })

  it('ajoute un seul produit par appel', async () => {
    const { c, doFetch } = await signedIn(on('PATCH', '/api/cart/products', () => ok({ id: 'cart' })))
    expect(await c.addToCart('WcfOfldPeT', 2)).toEqual({ id: 'WcfOfldPeT', status: 'added' })
    expect(JSON.parse(String(doFetch.mock.calls[1][1]!.body))).toEqual({ products: [{ id: 'WcfOfldPeT', quantity: 2 }] })
  })

  it.each([
    ['produit indisponible pour le créneau', () => status(404, { code: UNAVAILABLE_CODE, message: 'Le produit n’est plus disponible' }), 'unavailable'],
    ['autre refus', () => status(400, { code: 'E_AUTRE' }), 'failed'],
    ['réponse illisible', () => new Response('oops', { status: 500 }), 'failed'],
  ])('%s → statut « %s » de la ligne', async (_label, reply, expected) => {
    const { c } = await signedIn(on('PATCH', '/api/cart/products', reply))
    expect(await c.addToCart('p1', 1)).toEqual({ id: 'p1', status: expected })
  })

  it('ajout avec session expirée → « session »', async () => {
    const { c } = await signedIn(on('PATCH', '/api/cart/products', () => status(401)))
    await expect(c.addToCart('p1', 1)).rejects.toMatchObject({ code: 'session' })
  })

  it('addEach : un appel par ligne, résultat par ligne', async () => {
    const { c, doFetch } = await signedIn(
      on('PATCH', '/api/cart/products', (init) => {
        const [product] = JSON.parse(String(init.body)).products
        return product.id === 'indispo' ? status(404, { code: UNAVAILABLE_CODE }) : ok({})
      }),
    )
    const outcome = await c.addEach([
      { id: 'a', quantity: 1 },
      { id: 'indispo', quantity: 1 },
      { id: 'b', quantity: 3 },
    ])
    expect(outcome).toEqual({
      results: [
        { id: 'a', status: 'added' },
        { id: 'indispo', status: 'unavailable' },
        { id: 'b', status: 'added' },
      ],
      interrupted: null,
    })
    expect(doFetch.mock.calls.filter(([url]) => String(url).endsWith('/api/cart/products'))).toHaveLength(3)
  })

  it('addEach : session expirée en route → lignes suivantes « non envoyées »', async () => {
    let calls = 0
    const { c } = await signedIn(on('PATCH', '/api/cart/products', () => (calls++ === 1 ? status(401) : ok({}))))
    expect(await c.addEach(['a', 'b', 'c'].map((id) => ({ id, quantity: 1 })))).toEqual({
      results: [
        { id: 'a', status: 'added' },
        { id: 'b', status: 'not_sent' },
        { id: 'c', status: 'not_sent' },
      ],
      interrupted: 'session',
    })
    expect(calls).toBe(2)
  })

  it('addEach : réseau coupé → arrêt « upstream »', async () => {
    const { c } = await signedIn((url) => {
      if (url.pathname === '/api/cart/products') throw new TypeError('réseau')
      return undefined
    })
    expect(await c.addEach([{ id: 'a', quantity: 1 }])).toEqual({ results: [{ id: 'a', status: 'not_sent' }], interrupted: 'upstream' })
  })

  it('addEach : erreur inattendue → remontée', async () => {
    const { c } = await signedIn()
    vi.spyOn(c, 'addToCart').mockRejectedValue(new RangeError('bug'))
    await expect(c.addEach([{ id: 'a', quantity: 1 }])).rejects.toBeInstanceOf(RangeError)
  })

  it('aucun appel de commande ni de paiement n’existe dans le client', () => {
    const methods = Object.keys(createMonMarcheClient({ fetch: fakeFetch() as never }))
    expect(methods.filter((name) => /order|pay|checkout|commande/i.test(name))).toEqual([])
  })
})
