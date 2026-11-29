import { forgetAllDetails, detailsFor } from '@/lib/debugMode'
import { AppError, RecipeInUseError, errorMessage, functionError, rpcError, toAppError } from './errors'

describe('toAppError', () => {
  it('traduit les codes connus', () => {
    expect(toAppError({ code: '23514' }).message).toBe('Certaines valeurs sont invalides.')
    expect(toAppError({ code: 'P0002' }).code).toBe('P0002')
    expect(toAppError({ code: '42501', message: 'permission denied' }).message).toMatch(/accès/)
  })
  it('détecte les erreurs réseau', () => {
    expect(toAppError({ message: 'TypeError: Failed to fetch' }).code).toBe('network')
  })
  it('utilise le message par défaut sinon', () => {
    expect(toAppError({ code: 'XX000', message: 'boom' }, 'Oups').message).toBe('Oups')
    expect(toAppError(null).message).toBe('Une erreur est survenue.')
  })
  it('renvoie telle quelle une AppError', () => {
    const error = new RecipeInUseError()
    expect(toAppError(error)).toBe(error)
    expect(error).toBeInstanceOf(AppError)
    expect(error.message).toContain('planning')
    expect(new RecipeInUseError('recipe').message).toBe('Cette recette est utilisée dans une autre recette : elle ne peut pas être supprimée.')
  })
})

describe('errorMessage', () => {
  it('donne le message d’une AppError ou un message générique', () => {
    expect(errorMessage(new AppError('Précis'))).toBe('Précis')
    expect(errorMessage(new Error('technique'))).toBe('Une erreur est survenue.')
    expect(errorMessage('x')).toBe('Une erreur est survenue.')
  })
})

describe('functionError', () => {
  const failed = (status: number, body: unknown = {}) => ({ context: new Response(JSON.stringify(body), { status }) })

  it('reprend le message de la fonction, avec le code préfixé', async () => {
    expect(await functionError(failed(502, { error: 'Pas assez d’idées trouvées : réessaie.' }), 'Échec.', 'ideas')).toMatchObject({
      message: 'Pas assez d’idées trouvées : réessaie.',
      code: 'ideas-502',
    })
  })

  it('traduit les réponses sans message', async () => {
    expect(await functionError({}, 'Échec.', 'ideas')).toMatchObject({ code: 'network', message: 'Connexion impossible. Vérifie ta connexion internet.' })
    expect(await functionError(failed(401), 'Échec.', 'ideas')).toMatchObject({ code: 'ideas-401', message: 'Ta session a expiré. Reconnecte-toi.' })
    expect(await functionError(failed(413, null), 'Échec.', 'import')).toMatchObject({ code: 'import-413' })
    expect(await functionError(failed(504, null), 'Échec.', 'ideas')).toMatchObject({ message: 'Le service d’analyse ne répond pas. Réessaie dans un instant.' })
    expect(await functionError(failed(400, null), 'Échec.', 'ideas')).toMatchObject({ message: 'Échec.', code: 'ideas-400' })
  })
})

describe('rpcError', () => {
  it('garde le message écrit dans nos fonctions SQL (22023, P0001, P0002), pas celui de Postgres', () => {
    expect(rpcError({ code: '22023', message: 'L’étape suivante est commencée : impossible de la regrouper' }).message).toBe('L’étape suivante est commencée : impossible de la regrouper')
    expect(rpcError({ code: 'P0001', message: 'Titre requis' }, 'Oups').message).toBe('Titre requis')
    expect(rpcError({ code: 'P0002', message: 'Étape introuvable' }).message).toBe('Étape introuvable')
    expect(rpcError({ code: '22023', message: 'cannot get array length of a scalar' }).message).toBe('Certaines valeurs sont invalides.')
    expect(rpcError({ code: 'P0001', message: 'boom' }, 'Oups').message).toBe('Oups')
    expect(rpcError({ code: '42501', message: 'Connexion requise' }).message).toMatch(/accès/)
  })
})

describe('détail technique (mode debug)', () => {
  const response = (status: number, body: unknown, url = 'http://127.0.0.1:54321/functions/v1/suggest-meals') => {
    const res = new Response(JSON.stringify(body), { status })
    Object.defineProperty(res, 'url', { value: url })
    return res
  }
  const httpError = (res: Response) => ({ name: 'FunctionsHttpError', message: 'Edge Function returned a non-2xx status code', context: res })

  beforeEach(() => forgetAllDetails())

  it('garde statut, code, message, fonction et détail renvoyés par la fonction', async () => {
    const body = { error: 'Le service d’analyse est mal configuré.', code: 'MISCONFIGURED', detail: 'Anthropic 401 : authentication_error' }
    const error = await functionError(httpError(response(500, body)), 'Échec.', 'ideas')
    const expected = { status: 500, code: 'MISCONFIGURED', message: body.error, fn: 'suggest-meals', detail: 'Anthropic 401 : authentication_error' }
    expect(error.debugDetails).toEqual(expected)
    expect(detailsFor(error.message)).toEqual(expected)
  })

  it('sans corps lisible : message brut du client, pas de code ni de détail', async () => {
    const error = await functionError(httpError(response(502, null, 'http://h/functions/v1/plan-week?x=1')), 'Échec.', 'plan')
    expect(error.debugDetails).toEqual({ status: 502, code: undefined, message: 'FunctionsHttpError : Edge Function returned a non-2xx status code', fn: 'plan-week', detail: undefined })
    const noUrl = await functionError({ context: new Response('{}', { status: 400 }) }, 'Échec.', 'plan')
    expect(noUrl.debugDetails).toMatchObject({ status: 400, fn: undefined, message: undefined })
  })

  it('réseau : la cause de l’échec', async () => {
    const error = await functionError({ name: 'FunctionsFetchError', message: 'Failed to send a request', context: new TypeError('Failed to fetch') }, 'Échec.', 'ideas')
    expect(error.debugDetails).toEqual({ message: 'TypeError : Failed to fetch' })
    expect((await functionError({ name: 'FunctionsRelayError', message: 'Relay Error' }, 'Échec.', 'ideas')).debugDetails).toEqual({ message: 'FunctionsRelayError : Relay Error' })
    expect((await functionError({ message: 'x' }, 'Échec.', 'ideas')).debugDetails).toEqual({ message: 'Error : x' })
    expect((await functionError({}, 'Échec.', 'ideas')).debugDetails).toEqual({ message: undefined })
  })

  it('erreurs Postgres : code, message, détail et indice', () => {
    expect(toAppError({ code: '42501', message: 'permission denied for table recipes', details: null, hint: 'Vérifie la policy' }).debugDetails).toEqual({
      code: '42501',
      message: 'permission denied for table recipes',
      detail: 'Vérifie la policy',
    })
    expect(toAppError({ message: 'TypeError: Failed to fetch' }).debugDetails).toEqual({ code: undefined, message: 'TypeError: Failed to fetch', detail: undefined })
    expect(toAppError({ code: 'XX000', message: 'boom', details: 'ligne 3', hint: 'essaie' }, 'Oups').debugDetails?.detail).toBe('ligne 3 – essaie')
    expect(rpcError({ code: 'P0001', message: 'Titre requis', details: 'champ title' }).debugDetails).toEqual({ code: 'P0001', message: 'Titre requis', detail: 'champ title' })
    expect(toAppError(null).debugDetails).toBeUndefined()
  })

  it('une erreur sans détail efface celui d’une erreur précédente au même message', () => {
    toAppError({ code: 'XX000', message: 'boom' }, 'Oups')
    expect(detailsFor('Oups')).toMatchObject({ code: 'XX000' })
    void new AppError('Oups')
    expect(detailsFor('Oups')).toBeUndefined()
  })

  it('erreur inattendue : son texte brut sous le message générique', () => {
    errorMessage(new RangeError('trop loin'))
    expect(detailsFor('Une erreur est survenue.')).toEqual({ message: 'RangeError : trop loin' })
    errorMessage('texte')
    expect(detailsFor('Une erreur est survenue.')).toEqual({ message: 'texte' })
  })
})
