import { callTool, errorBody, HttpError, misconfigured, safeDetail } from './anthropic.ts'

const KEY = 'sk-ant-secret-123'
const CALL = { system: 's', tool: { name: 't', description: 'd', input_schema: {} }, message: 'm', maxTokens: 10, failure: 'La lecture a échoué', missing: 'rien' }
const apiError = (status: number, type: string, message: string) => new Response(JSON.stringify({ type: 'error', error: { type, message } }), { status })

async function failure(reply: Response | Error): Promise<HttpError> {
  const doFetch = vi.fn<typeof fetch>(async () => {
    if (!(reply instanceof Response)) throw reply
    return reply
  })
  return callTool(CALL, { apiKey: KEY, fetch: doFetch }).then(
    () => {
      throw new Error('aurait dû échouer')
    },
    (error: HttpError) => error,
  )
}

describe('code et détail des erreurs du modèle (mode debug)', () => {
  it.each([
    [apiError(401, 'authentication_error', 'invalid x-api-key'), 500, 'MISCONFIGURED', 'Anthropic 401 : authentication_error : invalid x-api-key'],
    [new Response('', { status: 403 }), 500, 'MISCONFIGURED', 'Anthropic 403'],
    [apiError(529, 'overloaded_error', 'Overloaded'), 503, 'OVERLOADED', 'Anthropic 529 : overloaded_error : Overloaded'],
    [new Response('', { status: 429 }), 503, 'OVERLOADED', 'Anthropic 429'],
    [apiError(400, 'invalid_request_error', 'web_search tool not enabled'), 503, 'WEB_SEARCH_DISABLED', 'Anthropic 400 : invalid_request_error : web_search tool not enabled'],
    [apiError(404, 'not_found_error', 'model: inconnu'), 502, 'UPSTREAM', 'Anthropic 404 : not_found_error : model: inconnu'],
    [new TypeError('réseau'), 503, 'UNREACHABLE', 'Anthropic injoignable – TypeError : réseau'],
    [Object.assign(new Error('Signal timed out.'), { name: 'TimeoutError' }), 503, 'UNREACHABLE', 'Anthropic injoignable – TimeoutError : Signal timed out.'],
  ])('%#', async (reply, status, code, detail) => {
    const error = await failure(reply)
    expect(error).toMatchObject({ status, code, detail })
    expect(JSON.stringify(errorBody(error))).not.toContain(KEY)
  })

  it('erreur jetée autre qu’une Error', async () => {
    const doFetch = vi.fn<typeof fetch>(() => Promise.reject('coupé'))
    await expect(callTool(CALL, { apiKey: KEY, fetch: doFetch })).rejects.toMatchObject({ code: 'UNREACHABLE', detail: 'Anthropic injoignable – coupé' })
  })

  it('réponse sans l’outil : ni code ni détail', async () => {
    const error = await failure(new Response(JSON.stringify({ content: [] })))
    expect(errorBody(error)).toEqual({ error: 'La lecture a échoué (rien).' })
  })
})

describe('misconfigured, errorBody, safeDetail', () => {
  it('clé absente par défaut', () => {
    expect(errorBody(misconfigured())).toEqual({ error: 'Le service d’analyse est mal configuré.', code: 'MISCONFIGURED', detail: 'ANTHROPIC_API_KEY absente' })
    expect(misconfigured('Anthropic 401')).toMatchObject({ status: 500, detail: 'Anthropic 401' })
  })

  it('réduit les adresses à leur hôte (jetons d’un lien privé) et coupe à 300 caractères', () => {
    expect(safeDetail('GET https://calendar.google.com/calendar/ical/x%40y/private-abc123/basic.ics a échoué')).toBe('GET https://calendar.google.com/… a échoué')
    expect(safeDetail('http://h.fr?token=1')).toBe('https://h.fr/…')
    expect(safeDetail('x'.repeat(400))).toHaveLength(300)
    expect(new HttpError('m', 400, { detail: 'voir https://a.b/c?k=s' }).detail).toBe('voir https://a.b/…')
    expect(new HttpError('m', 400).detail).toBeUndefined()
  })
})
