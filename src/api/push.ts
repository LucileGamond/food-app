import type { AppSupabaseClient } from '@/api/client'
import { toAppError } from './errors'

export interface PushSubscriptionInput {
  endpoint: string
  p256dh: string
  auth: string
  userAgent?: string
}

export type PushSendResult = 'sent' | 'gone' | 'failed'

/** Envoi d'une notification vers un de mes appareils (journal du serveur). */
export interface PushSend {
  id: number
  /** Type de notification : « shopping », « hydration », « plants », « agenda », « repas », « test ». */
  kind: string
  result: PushSendResult
  /** Réponse du service de notification quand l'envoi a échoué. */
  detail: string | null
  sentAt: string
}

/** Appareils abonnés aux notifications (chacun ne voit que les siens). */
export function createPushApi(db: AppSupabaseClient) {
  return {
    async saveSubscription(input: PushSubscriptionInput): Promise<void> {
      const { error } = await db.rpc('save_push_subscription', {
        p_endpoint: input.endpoint,
        p_p256dh: input.p256dh,
        p_auth: input.auth,
        p_user_agent: input.userAgent,
      })
      if (error) throw toAppError(error, "Impossible d'activer les notifications.")
    },

    async isSubscribed(endpoint: string): Promise<boolean> {
      const { data, error } = await db.from('push_subscriptions').select('id').eq('endpoint', endpoint).maybeSingle()
      if (error) throw toAppError(error, 'Impossible de vérifier les notifications.')
      return data !== null
    },

    async deleteSubscription(endpoint: string): Promise<void> {
      const { error } = await db.from('push_subscriptions').delete().eq('endpoint', endpoint)
      if (error) throw toAppError(error, 'Impossible de désactiver les notifications.')
    },

    /** Demande une notification de test sur mes appareils ; faux si le serveur n'est pas configuré pour envoyer. */
    async sendTest(): Promise<boolean> {
      const { data, error } = await db.rpc('send_test_notification')
      if (error) throw toAppError(error, "Impossible d'envoyer la notification de test.")
      return data
    },

    async listRecentSends(limit = 5): Promise<PushSend[]> {
      const { data, error } = await db.from('push_log').select('id, kind, result, detail, created_at').order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit)
      if (error) throw toAppError(error, 'Impossible de lire les derniers envois.')
      return data.map((row) => ({ id: row.id, kind: row.kind, result: row.result as PushSendResult, detail: row.detail, sentAt: row.created_at }))
    },
  }
}

export type PushApi = ReturnType<typeof createPushApi>
