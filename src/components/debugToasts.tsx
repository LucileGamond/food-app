import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { ErrorDebug } from '@/components/ErrorDebug'
import { detailsFor, isDebugMode } from '@/lib/debugMode'

const installed = new WeakSet<object>()

/**
 * Toasts d'erreur : en mode debug, un message dont le détail est connu garde le chevron et reste affiché jusqu'à sa
 * fermeture (le temps de le lire). Branché une fois, au démarrage, sur `toast.error` de sonner.
 */
export function installDebugToasts(target: typeof toast = toast): void {
  if (installed.has(target)) return
  installed.add(target)
  const original = target.error
  target.error = ((message, data) => {
    const details = isDebugMode() ? detailsFor(message) : undefined
    if (!details) return original(message, data)
    const before = typeof data?.description === 'function' ? data.description() : data?.description
    const description: ReactNode = (
      <>
        {before}
        <ErrorDebug details={details} />
      </>
    )
    return original(message, { ...data, duration: Infinity, description })
  }) as typeof toast.error
}
