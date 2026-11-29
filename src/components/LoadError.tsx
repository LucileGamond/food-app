import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ErrorDebug } from '@/components/ErrorDebug'

/** Chargement en échec : le message et de quoi réessayer. */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm">
      <p>
        {message}
        <ErrorDebug message={message} />
      </p>
      <Button variant="outline" onClick={onRetry}>
        <RefreshCw /> Réessayer
      </Button>
    </div>
  )
}
