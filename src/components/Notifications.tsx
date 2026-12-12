import { BellRing, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { errorMessage } from '@/api'
import type { PushSend } from '@/api/push'
import { Button } from '@/components/ui/button'
import { useApi } from '@/app/ApiContext'
import { useSettings } from '@/app/SettingsContext'
import type { NotificationsState } from '@/hooks/useNotifications'
import { activeTopics, describeTopics, NOTIFICATION_TOPICS } from '@/lib/settings'

const PROMPT_KEY = 'food:notifications-prompt'

function readDismissed(): boolean {
  try {
    return localStorage.getItem(PROMPT_KEY) === 'dismissed'
  } catch {
    return false
  }
}

/** Sujets reçus d'après les réglages (ceux des réglages par défaut tant qu'ils ne sont pas chargés). */
function useTopics() {
  const { ready, settings } = useSettings()
  return ready ? activeTopics(settings) : NOTIFICATION_TOPICS.filter((t) => t.key === 'courses')
}

/** Proposition d'activer les notifications, affichée une fois dans l'application installée. */
export function NotificationsPrompt({ notifications }: { notifications: NotificationsState }) {
  const [dismissed, setDismissed] = useState(readDismissed)
  const { status, busy, enable } = notifications
  const topics = useTopics()
  // Rien à proposer : aucune notification choisie dans les réglages.
  if (status !== 'off' || dismissed || topics.length === 0) return null

  function dismiss() {
    setDismissed(true)
    try {
      localStorage.setItem(PROMPT_KEY, 'dismissed')
    } catch {
      // Stockage indisponible : la proposition reviendra au prochain lancement.
    }
  }

  return (
    <div role="region" aria-label="Activer les notifications" className="mb-6 flex flex-wrap items-center gap-3 rounded-2xl border border-brand/25 bg-brand/5 p-4">
      <BellRing className="size-5 shrink-0 text-brand" aria-hidden />
      <p className="min-w-0 flex-1 text-sm">
        <span className="font-medium">Activer les notifications ?</span>{' '}
        <span className="text-muted-foreground">Tu seras prévenu(e) : {describeTopics(topics)}.</span>
      </p>
      <div className="flex gap-2">
        <Button variant="ghost" className="h-9" onClick={dismiss}>
          Plus tard
        </Button>
        <Button className="h-9" onClick={() => void enable()} disabled={busy}>
          {busy && <Loader2 className="animate-spin" aria-hidden />}
          Activer
        </Button>
      </div>
    </div>
  )
}

const SEND_KINDS: Record<string, string> = { shopping: 'Courses', hydration: 'Eau', plants: 'Plantes', agenda: 'Agenda', repas: 'Repas', test: 'Test' }

const sendTime = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

/** « envoyée », ou pourquoi elle ne l'a pas été. */
function describeSend(send: PushSend): string {
  if (send.result === 'sent') return 'envoyée'
  if (send.result === 'gone') return 'abonnement expiré, appareil retiré'
  return send.detail ? `échec (${send.detail})` : 'échec'
}

/** Délai avant de relire le journal après une demande de test : le temps que le serveur envoie. */
const TEST_REFRESH_MS = 5000

/** Vérification des notifications : notification de test et derniers envois vers mes appareils. */
export function PushCheck() {
  const api = useApi()
  const [sends, setSends] = useState<PushSend[]>([])
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => {
    let active = true
    api.push
      .listRecentSends()
      .then((list) => {
        if (active) setSends(list)
      })
      .catch(() => undefined) // Journal illisible : la liste reste vide, le test reste possible.
    return () => {
      active = false
    }
  }, [api, refresh])

  useEffect(() => () => clearTimeout(timer.current), [])

  async function sendTest() {
    setBusy(true)
    try {
      if (await api.push.sendTest()) {
        toast.success('Notification de test demandée : elle arrive dans quelques secondes')
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setRefresh((n) => n + 1), TEST_REFRESH_MS)
      } else toast.error('Ce serveur n’est pas configuré pour envoyer des notifications.')
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mb-2 rounded-xl bg-muted/50 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 font-medium">Derniers envois vers tes appareils</p>
        <Button variant="outline" className="h-9" onClick={() => void sendTest()} disabled={busy}>
          {busy && <Loader2 className="animate-spin" aria-hidden />}
          Envoyer une notification de test
        </Button>
      </div>
      {sends.length === 0 ? (
        <p className="mt-2 text-muted-foreground">Aucun envoi pour l’instant.</p>
      ) : (
        <ul className="mt-2 space-y-1 text-muted-foreground">
          {sends.map((send) => (
            <li key={send.id}>
              {sendTime.format(new Date(send.sentAt))} · {SEND_KINDS[send.kind] ?? send.kind} · {describeSend(send)}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
