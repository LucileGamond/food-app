import type { AppSupabaseClient } from '@/api/client'
import {
  parseFillResult,
  parseProducts,
  parseSearch,
  parseSlots,
  type FillLine,
  type FillResult,
  type MemorizedProduct,
  type MmCredentials,
  type MmSlot,
  type MmSearchHit,
} from '@/lib/monmarcheSend'
import type { MmProduct } from '@/lib/monmarcheMatch'
import { functionError, toAppError } from './errors'

/** Ajout article par article : un panier de 30 lignes peut prendre une minute. */
const FILL_TIMEOUT_MS = 150_000

/**
 * Edge Function monmarche et produits mémorisés du foyer. Les identifiants Mon Marché ne font que passer :
 * envoyés dans le corps de chaque appel qui en a besoin, jamais conservés ici.
 */
export function createMonMarcheApi(db: AppSupabaseClient) {
  async function call<T>(body: Record<string, unknown>, fallback: string, timeout?: number): Promise<T> {
    const { data, error } = await db.functions.invoke<T>('monmarche', {
      body,
      timeout,
    })
    if (error) throw await functionError(error, fallback, 'monmarche')
    return data as T
  }

  return {
    async search(query: string): Promise<MmSearchHit[]> {
      return parseSearch(await call({ action: 'search', query }, 'La recherche Mon Marché a échoué.'))
    },

    /** Détail des produits (prix, origine, disponibilité), dans l'ordre des slugs ; null pour un produit introuvable. */
    async products(slugs: string[]): Promise<(MmProduct | null)[]> {
      return parseProducts(await call({ action: 'products', slugs }, 'Les produits Mon Marché n’ont pas pu être lus.'))
    },

    async slots(credentials: MmCredentials): Promise<MmSlot[]> {
      return parseSlots(await call({ action: 'slots', ...credentials }, 'Les créneaux Mon Marché n’ont pas pu être lus.'))
    },

    async usual(credentials: MmCredentials): Promise<MmProduct[]> {
      return parseProducts(await call({ action: 'usual', ...credentials }, 'Les produits habituels n’ont pas pu être lus.')).filter(
        (p): p is MmProduct => p !== null,
      )
    },

    async fill(credentials: MmCredentials, slotId: string, lines: FillLine[]): Promise<FillResult> {
      const body = { action: 'fill', ...credentials, slotId, lines }
      return parseFillResult(await call(body, 'Le panier Mon Marché n’a pas pu être rempli.', FILL_TIMEOUT_MS))
    },

    /** Départage par l'IA de candidats à égalité ; null si aucun ne correspond à l'article. */
    async pick(item: string, candidates: { id: string; name: string; packaging?: string }[]): Promise<string | null> {
      const data = await call<{ id?: unknown }>({ action: 'pick', item, candidates }, 'Le départage des produits a échoué.')
      return typeof data?.id === 'string' ? data.id : null
    },

    /** Produits retenus par le foyer pour ces clés d'articles. */
    async memorized(keys: string[]): Promise<MemorizedProduct[]> {
      if (keys.length === 0) return []
      const { data, error } = await db
        .from('monmarche_products')
        .select('product_key, mm_product_id, mm_slug, mm_label')
        .in('product_key', keys)
      if (error) throw toAppError(error, 'Les produits mémorisés n’ont pas pu être lus.')
      return data
    },

    /** Mémorise ces choix pour tout le foyer ; un choix remplace le précédent. */
    async memorize(rows: MemorizedProduct[]): Promise<void> {
      if (rows.length === 0) return
      const { error } = await db.from('monmarche_products').upsert(rows, { onConflict: 'product_key' })
      if (error) throw toAppError(error, 'Les choix de produits n’ont pas pu être enregistrés.')
    },
  }
}

export type MonMarcheApi = ReturnType<typeof createMonMarcheApi>
