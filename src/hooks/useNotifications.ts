import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { errorMessage, type Api } from '@/api'
import { currentDevicePush, PushPermissionError, pushRegistration, pushWanted, rememberPushConfig, rememberPushWanted, subscribeDevice, unsubscribeDevice, type PushStatus } from '@/lib/push'

export interface NotificationsState {
  status: PushStatus | 'loading'
  busy: boolean
  enable: () => Promise<void>
  disable: () => Promise<void>
  /** À la déconnexion : cet appareil ne reçoit plus les notifications du compte (sans message). */
  forget: () => Promise<void>
}

/** Notifications des listes de courses sur cet appareil. */
export function useNotifications(api: Api): NotificationsState {
  const [status, setStatus] = useState<NotificationsState['status']>('loading')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const registration = await pushRegistration()
        let next: PushStatus
        if (!registration) next = 'unsupported'
        else if (Notification.permission === 'denied') next = 'denied'
        else {
          const device = await currentDevicePush(registration)
          if (device && (await api.push.isSubscribed(device.endpoint))) next = 'on'
          else if (Notification.permission === 'granted' && (device || pushWanted())) {
            // Abonnement perdu (renouvelé par le navigateur, retiré par le serveur, déconnexion) : recréé sans rien demander.
            await api.push.saveSubscription({ ...(device ?? (await subscribeDevice(registration))), userAgent: navigator.userAgent })
            next = 'on'
          } else next = 'off'
        }
        if (next === 'on') {
          void rememberPushConfig()
          rememberPushWanted(true)
        }
        if (active) setStatus(next)
      } catch {
        if (active) setStatus('off')
      }
    })()
    return () => {
      active = false
    }
  }, [api])

  const enable = useCallback(async () => {
    setBusy(true)
    try {
      const registration = await pushRegistration()
      if (!registration) return setStatus('unsupported')
      const device = await subscribeDevice(registration)
      await api.push.saveSubscription({ ...device, userAgent: navigator.userAgent })
      void rememberPushConfig()
      rememberPushWanted(true)
      setStatus('on')
      toast.success('Notifications activées sur cet appareil')
    } catch (error) {
      if (error instanceof PushPermissionError) setStatus('denied')
      else toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }, [api])

  const disable = useCallback(async () => {
    setBusy(true)
    try {
      const registration = await pushRegistration()
      const endpoint = registration ? await unsubscribeDevice(registration) : null
      if (endpoint) await api.push.deleteSubscription(endpoint)
      rememberPushWanted(false)
      setStatus('off')
      toast.success('Notifications désactivées sur cet appareil')
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }, [api])

  const forget = useCallback(async () => {
    try {
      const registration = await pushRegistration()
      const device = registration ? await currentDevicePush(registration) : null
      if (device) await api.push.deleteSubscription(device.endpoint)
    } catch {
      // Hors ligne : l'abonnement sera retiré à l'expiration, rien de bloquant pour se déconnecter.
    }
  }, [api])

  return { status, busy, enable, disable, forget }
}
