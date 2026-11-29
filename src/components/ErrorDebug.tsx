import { ChevronRight } from 'lucide-react'
import { useId, useState } from 'react'
import { cn } from '@/lib/utils'
import { detailsFor, useDebugMode, type ErrorDetails } from '@/lib/debugMode'

/**
 * En mode debug, sous un message d'erreur : un chevron qui déplie l'erreur technique retenue pour ce message (ou
 * `details`). Rien sinon. Que des éléments en ligne : il se place aussi dans un `<p>`.
 */
export function ErrorDebug({ message, details }: { message?: unknown; details?: ErrorDetails }) {
  const debug = useDebugMode()
  const [open, setOpen] = useState(false)
  const id = useId()
  const shown = details ?? detailsFor(message)
  if (!debug || !shown) return null
  const rows: [string, string | number | undefined][] = [
    ['HTTP', shown.status],
    ['Code', shown.code],
    ['Fonction', shown.fn],
    ['Message', shown.message],
    ['Détail', shown.detail],
  ]
  return (
    <span className="mt-1 block text-xs">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} className="inline-flex min-h-6 items-center gap-1 underline-offset-2 hover:underline">
        <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} aria-hidden />
        Détail technique
      </button>
      <span id={id} hidden={!open} className="mt-1 block rounded-md bg-muted p-2 font-mono break-words text-foreground">
        {rows
          .filter(([, value]) => value !== undefined && value !== '')
          .map(([label, value]) => (
            <span key={label} className="block">
              <span className="font-semibold">{label} :</span> {value}
            </span>
          ))}
      </span>
    </span>
  )
}
