import { rememberDetails, type ErrorDetails } from '@/lib/debugMode'

/** Erreur affichable telle quelle à l'utilisateur ; `debugDetails` : l’erreur technique, montrée en mode debug. */
export class AppError extends Error {
  readonly code: string | undefined
  readonly debugDetails: ErrorDetails | undefined

  constructor(message: string, code?: string, details?: ErrorDetails) {
    super(message)
    this.name = 'AppError'
    this.code = code
    this.debugDetails = details
    rememberDetails(message, details)
  }
}

/** Une recette sauvegardée ne peut pas être supprimée tant qu'un repas l'utilise. */
export class RecipeInUseError extends AppError {
  constructor(usedBy: 'planning' | 'recipe' = 'planning') {
    super(
      usedBy === 'recipe'
        ? 'Cette recette est utilisée dans une autre recette : elle ne peut pas être supprimée.'
        : 'Cette recette est utilisée dans le planning : elle ne peut pas être supprimée.',
      '23503',
    )
    this.name = 'RecipeInUseError'
  }
}

/** Le lien est déjà celui d'une autre recette sauvegardée. */
export class DuplicateRecipeUrlError extends AppError {
  readonly existing: { id: string; title: string }

  constructor(existing: { id: string; title: string }) {
    super(`Cette recette est déjà enregistrée : « ${existing.title} ».`, '23505')
    this.name = 'DuplicateRecipeUrlError'
    this.existing = existing
  }
}

interface PostgrestLikeError {
  code?: string
  message?: string
  details?: string | null
  hint?: string | null
}

function postgrestDetails(error: PostgrestLikeError | null | undefined): ErrorDetails | undefined {
  if (!error) return undefined
  const detail = [error.details, error.hint].filter(Boolean).join(' – ')
  return { code: error.code || undefined, message: error.message || undefined, detail: detail || undefined }
}

const MESSAGES: Record<string, string> = {
  '23503': 'Donnée liée introuvable ou encore utilisée.',
  '23514': 'Certaines valeurs sont invalides.',
  '22023': 'Certaines valeurs sont invalides.',
  P0002: 'Élément introuvable : il a peut-être été supprimé entre-temps.',
  '42501': "Tu n'as pas accès à cette donnée. Reconnecte-toi.",
  PGRST301: 'Ta session a expiré. Reconnecte-toi.',
}

/** Convertit une erreur Supabase en message clair. */
export function toAppError(error: PostgrestLikeError | null | undefined, fallback = 'Une erreur est survenue.'): AppError {
  if (error instanceof AppError) return error
  const code = error?.code
  const details = postgrestDetails(error)
  if (code && MESSAGES[code]) return new AppError(MESSAGES[code], code, details)
  if (error?.message && /fetch|network/i.test(error.message)) {
    return new AppError('Connexion impossible. Vérifie ta connexion internet.', 'network', details)
  }
  return new AppError(fallback, code, details)
}

/** Codes levés par nos fonctions SQL avec un message écrit pour l'utilisateur (raise exception '…'). */
const OWN_MESSAGE_CODES = new Set(['22023', 'P0001', 'P0002'])

/**
 * Erreur d'une fonction SQL dont les refus sont expliqués (« L’étape suivante est commencée… ») : leur message est gardé.
 * Ceux de Postgres lui-même (en anglais, en minuscule) restent traduits comme par `toAppError`.
 */
export function rpcError(error: PostgrestLikeError | null | undefined, fallback?: string): AppError {
  const message = error?.message
  if (error?.code && OWN_MESSAGE_CODES.has(error.code) && message && /^\p{Lu}/u.test(message) && message.length <= 300) return new AppError(message, error.code, postgrestDetails(error))
  return toAppError(error, fallback)
}

const UNKNOWN = 'Une erreur est survenue.'

export function errorMessage(error: unknown): string {
  if (error instanceof AppError) return error.message
  // Erreur inattendue (bug, réponse illisible) : son texte brut reste visible en mode debug.
  rememberDetails(UNKNOWN, { message: error instanceof Error ? `${error.name} : ${error.message}` : String(error) })
  return UNKNOWN
}

/**
 * Erreur renvoyée par une Edge Function (import-recipe, suggest-meals) → message affichable. `prefix` préfixe le code
 * (« import-401 »).
 */
export async function functionError(error: { name?: string; message?: string; context?: unknown }, fallback: string, prefix: string): Promise<AppError> {
  const response = error.context instanceof Response ? error.context : null
  if (!response) {
    const cause = error.context instanceof Error ? `${error.context.name} : ${error.context.message}` : rawMessage(error)
    return new AppError('Connexion impossible. Vérifie ta connexion internet.', 'network', { message: cause })
  }
  const body = (await response.json().catch(() => null)) as { error?: unknown; code?: unknown; detail?: unknown } | null
  const details: ErrorDetails = {
    status: response.status,
    code: typeof body?.code === 'string' ? body.code : undefined,
    message: typeof body?.error === 'string' ? body.error : rawMessage(error),
    fn: functionName(response.url),
    detail: typeof body?.detail === 'string' ? body.detail : undefined,
  }
  const appError = (message: string) => new AppError(message, `${prefix}-${response.status}`, details)
  if (response.status === 401) return appError('Ta session a expiré. Reconnecte-toi.')
  if (typeof body?.error === 'string') return appError(body.error)
  // Réponse sans message (passerelle) : taille refusée, ou service momentanément indisponible.
  if (response.status === 413) return appError('Photos trop lourdes : essaie avec une seule page, ou une photo plus petite.')
  if (response.status >= 500) return appError('Le service d’analyse ne répond pas. Réessaie dans un instant.')
  return appError(fallback)
}

function rawMessage(error: { name?: string; message?: string }): string | undefined {
  return error.message ? `${error.name ?? 'Error'} : ${error.message}` : undefined
}

/** « …/functions/v1/plan-week » → « plan-week ». */
function functionName(url: string): string | undefined {
  return /\/functions\/v1\/([^/?#]+)/.exec(url)?.[1]
}
