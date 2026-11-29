import { API_URL } from '../_shared/anthropic.ts'
import { createHandler, type Deps } from './handler.ts'
import { buildPickMessage, MAX_CANDIDATES, parsePickInput, sanitizePick } from './pick.ts'

const PASSWORD = 'mot-de-passe-secret'
const EMAIL = 'lucile@example.test'
const CANDIDATES = [
  { id: 'p1', name: 'Tomates rondes', packaging: '1 kg' },
  { id: 'p2', name: 'Tomates cerises', packaging: '250 g' },
]
const BODY = { action: 'pick', item: 'tomate', candidates: CANDIDATES }

const reply = (input: unknown, model = 'claude-haiku-5-5') =>
  new Response(JSON.stringify({ model, content: [{ type: 'tool_use', name: 'choisir_produit', input }], usage: { input_tokens: 150, output_tokens: 20 } }), {
    status: 200,
  })

function setup(overrides: Partial<Deps> = {}, signedIn: string | null = 'user-1') {
  const log = vi.fn()
  const recordUsage = vi.fn(async () => {})
  const createClient = vi.fn()
  const fetchModel = vi.fn(async () => reply({ id: 'p1' }))
  const deps: Deps = {
    fetch: vi.fn() as never,
    isSignedIn: vi.fn(async () => signedIn),
    constructorKey: { current: 'key_x' },
    log,
    createClient: createClient as never,
    apiKey: 'sk-test',
    fetchModel: fetchModel as never,
    recordUsage,
    checkBudget: vi.fn(async () => null),
    ...overrides,
  }
  return { handler: createHandler(deps), deps, log, recordUsage, createClient, fetchModel }
}

const post = (body: unknown) =>
  new Request('http://localhost/monmarche', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify(body) })

async function call(handler: (r: Request) => Promise<Response>, body: unknown) {
  const response = await handler(post(body))
  return { status: response.status, body: await response.json() }
}

describe('parsePickInput', () => {
  it('nettoie l’article et les candidats, conditionnement facultatif', () => {
    expect(
      parsePickInput({ item: '  tomate ', candidates: [{ id: ' p1 ', name: ' Tomates  rondes ', packaging: ' 1 kg ' }, { id: 'p2', name: 'Tomates cerises' }] }),
    ).toEqual({
      item: 'tomate',
      candidates: [
        { id: 'p1', name: 'Tomates rondes', packaging: '1 kg' },
        { id: 'p2', name: 'Tomates cerises', packaging: null },
      ],
    })
  })

  it('accepte jusqu’à MAX_CANDIDATES produits', () => {
    const candidates = Array.from({ length: MAX_CANDIDATES }, (_, i) => ({ id: `p${i}`, name: `Produit ${i}` }))
    expect(parsePickInput({ item: 'x', candidates }).candidates).toHaveLength(MAX_CANDIDATES)
  })

  it.each([
    [{ candidates: CANDIDATES }, 'Article manquant.', 400],
    [{ item: '   ', candidates: CANDIDATES }, 'Article manquant.', 400],
    [{ item: 'tomate' }, 'Au moins deux produits à départager.', 400],
    [{ item: 'tomate', candidates: [CANDIDATES[0]] }, 'Au moins deux produits à départager.', 400],
    [{ item: 'tomate', candidates: Array.from({ length: MAX_CANDIDATES + 1 }, (_, i) => ({ id: `p${i}`, name: 'P' })) }, '10 produits au plus.', 413],
    [{ item: 'tomate', candidates: [CANDIDATES[0], null] }, 'Produit invalide.', 400],
    [{ item: 'tomate', candidates: [CANDIDATES[0], { id: 'p2' }] }, 'Produit invalide.', 400],
    [{ item: 'tomate', candidates: [CANDIDATES[0], { name: 'Sans id' }] }, 'Produit invalide.', 400],
    [{ item: 'tomate', candidates: [CANDIDATES[0], CANDIDATES[0]] }, 'Produits en double.', 400],
  ])('refuse %j', (raw, message, status) => {
    expect(() => parsePickInput(raw)).toThrow(expect.objectContaining({ message, status }))
  })
})

describe('buildPickMessage', () => {
  it('donne l’article puis une ligne par produit', () => {
    expect(buildPickMessage({ item: 'tomate', candidates: [CANDIDATES[0], { id: 'p3', name: 'Tomate cœur de bœuf', packaging: null }] })).toBe(
      'Article : tomate\n\nid | nom | conditionnement\np1 | Tomates rondes | 1 kg\np3 | Tomate cœur de bœuf | ',
    )
  })
})

describe('sanitizePick', () => {
  it.each([
    [{ id: 'p2' }, 'p2'],
    [{ id: ' p2 ' }, 'p2'],
    [{ id: null }, null],
    [{ id: 'inconnu' }, null],
    [{ id: 3 }, null],
    [{}, null],
    [null, null],
  ])('%j → %j', (output, expected) => {
    expect(sanitizePick(output, CANDIDATES)).toBe(expected)
  })
})

describe('action pick', () => {
  it('renvoie le candidat choisi par Haiku et enregistre la consommation', async () => {
    const { handler, fetchModel, recordUsage, createClient, log } = setup()
    expect(await call(handler, BODY)).toEqual({ status: 200, body: { id: 'p1' } })
    const [url, init] = fetchModel.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(API_URL)
    const sent = JSON.parse(String(init.body))
    expect(sent.model).toBe('claude-haiku-5-5')
    expect(sent.tool_choice).toEqual({ type: 'tool', name: 'choisir_produit' })
    expect(sent.max_tokens).toBeLessThanOrEqual(200)
    expect(sent.messages[0].content).toContain('p2 | Tomates cerises | 250 g')
    expect(recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: 'user-1', mode: 'pick', ok: true, model: 'claude-haiku-5-5', requests: 1, input_tokens: 150, output_tokens: 20 }),
    )
    expect(createClient).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith('départage : réussi', expect.objectContaining({ candidates: 2, picked: true }))
  })

  it('renvoie aucun candidat quand le modèle n’en retient pas', async () => {
    const { handler, log } = setup({ fetchModel: vi.fn(async () => reply({ id: null })) as never })
    expect(await call(handler, BODY)).toEqual({ status: 200, body: { id: null } })
    expect(log).toHaveBeenCalledWith('départage : réussi', expect.objectContaining({ picked: false }))
  })

  it('n’accepte pas un identifiant inventé par le modèle', async () => {
    const { handler } = setup({ fetchModel: vi.fn(async () => reply({ id: 'p9' })) as never })
    expect(await call(handler, BODY)).toEqual({ status: 200, body: { id: null } })
  })

  it('budget atteint : erreur typée 402, modèle non appelé, rien d’enregistré', async () => {
    const message = 'Le budget IA du mois (5,00 €) est atteint. Augmente-le dans Réglages, ou attends le mois prochain.'
    const { handler, fetchModel, recordUsage, log } = setup({ checkBudget: vi.fn(async () => message) })
    expect(await call(handler, BODY)).toEqual({ status: 402, body: { error: message, code: 'budget' } })
    expect(fetchModel).not.toHaveBeenCalled()
    expect(recordUsage).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith('départage : budget atteint')
  })

  it('sans budget réglé ni enregistreur, l’appel passe', async () => {
    const { handler } = setup({ checkBudget: undefined, recordUsage: undefined })
    expect(await call(handler, BODY)).toEqual({ status: 200, body: { id: 'p1' } })
  })

  it('utilise fetch quand aucun fetch du modèle n’est donné', async () => {
    const doFetch = vi.fn(async () => reply({ id: 'p2' }))
    const { handler } = setup({ fetch: doFetch as never, fetchModel: undefined })
    expect(await call(handler, BODY)).toEqual({ status: 200, body: { id: 'p2' } })
    expect(doFetch).toHaveBeenCalledOnce()
  })

  it('clé du modèle absente : 500 lisible, modèle non appelé', async () => {
    const { handler, fetchModel } = setup({ apiKey: undefined })
    expect(await call(handler, BODY)).toEqual({ status: 500, body: { error: 'Le service d’analyse est mal configuré.', code: 'model', detail: 'ANTHROPIC_API_KEY absente' } })
    expect(fetchModel).not.toHaveBeenCalled()
  })

  it('service surchargé : 503, budget vérifié, rien d’enregistré (aucune réponse facturée)', async () => {
    const { handler, recordUsage } = setup({ fetchModel: vi.fn(async () => new Response('', { status: 529 })) as never })
    const { status, body } = await call(handler, BODY)
    expect(status).toBe(503)
    expect(body).toMatchObject({ code: 'model', error: expect.stringContaining('surchargé') })
    expect(recordUsage).not.toHaveBeenCalled()
  })

  it('réponse sans outil : 502, consommation enregistrée en échec', async () => {
    const noTool = new Response(JSON.stringify({ content: [{ type: 'text', text: 'Je ne sais pas' }], usage: { input_tokens: 100, output_tokens: 5 } }))
    const { handler, recordUsage } = setup({ fetchModel: vi.fn(async () => noTool) as never })
    expect(await call(handler, BODY)).toEqual({ status: 502, body: { error: 'Le départage des produits a échoué (réponse sans choix).', code: 'model' } })
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ mode: 'pick', ok: false, requests: 1 }))
  })

  it('erreur inattendue : 500 générique', async () => {
    const { handler, log } = setup({ fetchModel: vi.fn(async () => new Response('pas du json', { status: 200 })) as never })
    expect(await call(handler, BODY)).toEqual({ status: 500, body: { error: 'Le départage des produits a échoué.', code: 'model' } })
    expect(log).toHaveBeenCalledWith('départage : erreur', { error: 'SyntaxError' })
  })

  it('personne non connectée : 401, budget non vérifié', async () => {
    const { handler, deps } = setup({}, null)
    expect((await call(handler, BODY)).status).toBe(401)
    expect(deps.checkBudget).not.toHaveBeenCalled()
  })

  it('jeton sans identifiant de personne : consommation sans user_id', async () => {
    const { handler, recordUsage } = setup({ isSignedIn: vi.fn(async () => true) as never })
    await call(handler, BODY)
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ user_id: null }))
  })

  it('ignore les identifiants Mon Marché : ni envoyés au modèle, ni journalisés, ni enregistrés', async () => {
    const { handler, fetchModel, recordUsage, log, createClient } = setup()
    expect(await call(handler, { ...BODY, email: EMAIL, password: PASSWORD, token: 'jeton-mm' })).toEqual({ status: 200, body: { id: 'p1' } })
    const traces = JSON.stringify([fetchModel.mock.calls, recordUsage.mock.calls, log.mock.calls])
    expect(traces).not.toMatch(new RegExp(`${PASSWORD}|${EMAIL}|jeton-mm`))
    expect(createClient).not.toHaveBeenCalled()
  })

  it('requête invalide : 400 sans appel au modèle ni au budget', async () => {
    const { handler, fetchModel, deps } = setup()
    expect(await call(handler, { action: 'pick', item: 'tomate', candidates: [] })).toEqual({ status: 400, body: { error: 'Au moins deux produits à départager.' } })
    expect(fetchModel).not.toHaveBeenCalled()
    expect(deps.checkBudget).not.toHaveBeenCalled()
  })
})
