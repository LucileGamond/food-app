// Handler commun des fonctions appelées par l'application qui interrogent le modèle (estimate-nutrition, knit-pattern,
// suggest-meals, tidy-shopping) : CORS, POST seulement, personne connectée, corps JSON, clé du modèle, journal et
// messages d'erreur lisibles, consommation enregistrée (llm_usage). Chaque fonction ne donne que la lecture de la requête et
// le traitement.

import { CORS_HEADERS, errorBody, HttpError, json, misconfigured, safeDetail, type ModelOptions } from './anthropic.ts'
import type { SignedInCheck } from './auth.ts'
import type { BudgetCheck } from './budget.ts'
import { trackUsage, type RecordUsage } from './usage.ts'

/** Dépendances injectées (testables sans Deno ni réseau). */
export interface ModelDeps {
  apiKey: string | undefined
  model?: string
  fetchModel: typeof fetch
  log?: (message: string, data?: Record<string, unknown>) => void
  /** Le jeton appartient à une personne connectée (voir _shared/auth.ts) : la clé publique anonyme est refusée. */
  isSignedIn: SignedInCheck
  /** Enregistre la consommation de chaque appel (voir _shared/usage.ts). */
  recordUsage?: RecordUsage
  /** Budget IA du mois (voir _shared/budget.ts) : un message refuse l'appel (402). */
  checkBudget?: BudgetCheck
}

export interface ModelHandlerSpec<Deps extends ModelDeps, Input> {
  /** Lecture et vérification du corps (HttpError 400/413… si invalide). */
  parse: (body: unknown) => Input
  /** Faux pour une requête traitée sans le modèle (ni budget ni clé vérifiés) ; par défaut, toutes l'utilisent. */
  usesModel?: (input: Input) => boolean
  /** Mode enregistré avec la consommation ; par défaut le champ `kind` de l'entrée, s'il existe. */
  mode?: (input: Input) => string | null
  /** Traitement : réponse renvoyée et données du journal (consommation comprise ; la durée est ajoutée par le handler). */
  run: (input: Input, options: ModelOptions, deps: Deps, context: { userId: string | null }) => Promise<{ body: unknown; log: Record<string, unknown> }>
  /** Messages du journal : succès, requête refusée, erreur inattendue. */
  logs: { done: string; refused: string; failed: string }
  /** Message renvoyé pour une erreur inattendue (« Le calcul des calories a échoué. »). */
  failure: string
}

export function createModelHandler<Deps extends ModelDeps, Input>(deps: Deps, spec: ModelHandlerSpec<Deps, Input>) {
  return async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS })
    if (request.method !== 'POST') return json({ error: 'Méthode non autorisée.' }, 405)
    const signedIn = await deps.isSignedIn(request.headers.get('authorization'))
    if (!signedIn) return json({ error: 'Connexion requise.' }, 401)
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return json({ error: 'Requête invalide.' }, 400)
    }
    const started = Date.now()
    const tracked = trackUsage(deps.fetchModel, deps.model)
    let input: Input | undefined
    let ok = false
    try {
      input = spec.parse(body)
      const usesModel = spec.usesModel?.(input) ?? true
      if (usesModel) {
        const overBudget = await deps.checkBudget?.()
        if (overBudget) throw new HttpError(overBudget, 402, { code: 'BUDGET' })
        if (!deps.apiKey) throw misconfigured()
      }
      const userId = typeof signedIn === 'string' ? signedIn : null
      const result = await spec.run(input, { apiKey: deps.apiKey ?? '', model: deps.model, fetch: tracked.fetch }, deps, { userId })
      ok = true
      deps.log?.(spec.logs.done, { ...result.log, ms: Date.now() - started })
      return json(result.body)
    } catch (error) {
      if (error instanceof HttpError) {
        deps.log?.(spec.logs.refused, { status: error.status, message: error.message })
        return json(errorBody(error), error.status)
      }
      deps.log?.(spec.logs.failed, { error: String(error) })
      return json({ error: spec.failure, code: 'INTERNAL', detail: safeDetail(String(error)) }, 500)
    } finally {
      const total = tracked.total()
      if (total) {
        const user_id = typeof signedIn === 'string' ? signedIn : null
        await deps.recordUsage?.({ user_id, mode: modeOf(input, spec.mode), ok, ...total })
      }
    }
  }
}

function modeOf<Input>(input: Input | undefined, mode?: (input: Input) => string | null): string | null {
  if (input === undefined) return null
  if (mode) return mode(input)
  const kind = (input as { kind?: unknown } | null)?.kind
  return typeof kind === 'string' ? kind : null
}
