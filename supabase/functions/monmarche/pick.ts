// Départage par le modèle : quand le tri déterministe (origine > habituel > prix) laisse plusieurs produits Mon Marché à
// égalité pour un article de la liste, le modèle choisit celui qui correspond le mieux au nom de l'article, ou aucun.
// Il ne reçoit que le nom de l'article et les candidats : jamais d'identifiants ni de jeton Mon Marché.

import { callTool, HttpError, type ModelOptions } from '../_shared/anthropic.ts'
import { asRecord, str } from '../_shared/sanitize.ts'

export const MAX_CANDIDATES = 10

export interface Candidate {
  id: string
  name: string
  /** Conditionnement lisible (« 1 kg », « les 6 »…), s'il est connu. */
  packaging: string | null
}

export interface PickInput {
  item: string
  candidates: Candidate[]
}

const TOOL_NAME = 'choisir_produit'

const TOOL = {
  name: TOOL_NAME,
  description: 'Enregistre le produit choisi pour l’article de la liste de courses, ou aucun.',
  input_schema: {
    type: 'object',
    properties: {
      id: {
        type: ['string', 'null'],
        description: 'Identifiant du produit choisi, exactement comme reçu ; null si aucun ne correspond à l’article.',
      },
    },
    required: ['id'],
  },
}

const SYSTEM = [
  'Tu aides à remplir un panier de courses en ligne français.',
  'On te donne un article de la liste de courses et des produits du magasin jugés équivalents sur l’origine, l’habitude et le prix.',
  'Choisis le produit dont le nom correspond le mieux à l’article : même aliment, forme la plus courante, sans préparation ajoutée.',
  'Si aucun produit n’est cet aliment, réponds null.',
  `Réponds uniquement en appelant l’outil ${TOOL_NAME}.`,
].join('\n')

export function parsePickInput(raw: Record<string, unknown>): PickInput {
  const item = str(raw.item, 120)
  if (!item) throw new HttpError('Article manquant.', 400)
  const list = Array.isArray(raw.candidates) ? raw.candidates : []
  if (list.length < 2) throw new HttpError('Au moins deux produits à départager.', 400)
  if (list.length > MAX_CANDIDATES) throw new HttpError(`${MAX_CANDIDATES} produits au plus.`, 413)
  const candidates = list.map((value) => {
    const candidate = asRecord(value)
    const id = str(candidate.id, 100)
    const name = str(candidate.name, 200)
    if (!id || !name) throw new HttpError('Produit invalide.', 400)
    return { id, name, packaging: str(candidate.packaging, 60) || null }
  })
  if (new Set(candidates.map((c) => c.id)).size !== candidates.length) throw new HttpError('Produits en double.', 400)
  return { item, candidates }
}

/** Message envoyé au modèle : l'article, puis une ligne par produit (« id | nom | conditionnement »). */
export function buildPickMessage({ item, candidates }: PickInput): string {
  const rows = candidates.map((c) => [c.id, c.name, c.packaging ?? ''].join(' | '))
  return `Article : ${item}\n\nid | nom | conditionnement\n${rows.join('\n')}`
}

/** Identifiant choisi s'il fait partie des candidats ; sinon aucun. */
export function sanitizePick(output: unknown, candidates: readonly Candidate[]): string | null {
  const id = str(asRecord(output).id, 100)
  return candidates.some((c) => c.id === id) ? id : null
}

export async function pickCandidate(input: PickInput, options: ModelOptions): Promise<string | null> {
  const { input: output } = await callTool(
    {
      system: SYSTEM,
      tool: TOOL,
      message: buildPickMessage(input),
      maxTokens: 200,
      failure: 'Le départage des produits a échoué',
      missing: 'réponse sans choix',
      timeoutMs: 20_000,
    },
    options,
  )
  return sanitizePick(output, input.candidates)
}
