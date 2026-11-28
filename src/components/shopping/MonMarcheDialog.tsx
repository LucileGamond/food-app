import { ChevronDown, ExternalLink, Loader2, ShoppingCart } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { AppError, errorMessage } from '@/api'
import { AiIcon } from '@/components/AiIcon'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { useApi } from '@/app/ApiContext'
import { useOnOpen } from '@/hooks/useOnOpen'
import { formatAmount, productKey, type ShoppingItem } from '@/lib/shopping'
import { cn } from '@/lib/utils'
import type { CartLine } from '@/lib/monmarcheMatch'
import {
  deadlineLabel,
  euros,
  fillLines,
  findCandidates,
  habitualSlot,
  memoryRows,
  needsReview,
  planCart,
  prepareLines,
  slotHabit,
  slotLabel,
  summarize,
  type FillResult,
  type MmCredentials,
  type MmSlot,
  type NotAddedReason,
  type PreparedLine,
  type Summary,
} from '@/lib/monmarcheSend'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Articles non cochés de la liste, figés à l'ouverture (règle : l'envoi part de l'état de la liste au lancement). */
  items: ShoppingItem[]
}

/** Page du panier sur le site : c'est là que Lucile valide et paie. */
export const MON_MARCHE_CART_URL = 'https://www.mon-marche.fr/panier'

const HABIT_KEY = 'monmarche:slotHabit'

function readHabit(): string | null {
  try {
    return localStorage.getItem(HABIT_KEY)
  } catch {
    return null
  }
}

function saveHabit(slot: MmSlot) {
  try {
    localStorage.setItem(HABIT_KEY, slotHabit(slot))
  } catch {
    // Préférence de confort : sans stockage, aucun créneau n'est mis en avant la prochaine fois.
  }
}

type Step =
  | { kind: 'login' }
  | { kind: 'slots'; slots: MmSlot[]; usualIds: string[] }
  | { kind: 'preparing'; done: number }
  | { kind: 'review'; slot: MmSlot; lines: PreparedLine[]; pickFailed: boolean }
  | { kind: 'sending'; slot: MmSlot }
  | { kind: 'done'; slot: MmSlot; summary: Summary; result: FillResult }

const REASONS: Record<NotAddedReason, string> = {
  not_found: 'introuvable',
  skipped: 'écarté',
  unavailable: 'indisponible sur ce créneau',
  failed: 'refusé par Mon Marché',
  not_sent: 'pas envoyé (envoi interrompu)',
}

/** Préremplit le panier Mon Marché : connexion, créneau, revue des produits à décider, envoi, récap. */
export function MonMarcheDialog({ open, onOpenChange, items }: Props) {
  const api = useApi()
  const [credentials, setCredentials] = useState<MmCredentials>({
    email: '',
    password: '',
  })
  const [step, setStep] = useState<Step>({ kind: 'login' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [frozen, setFrozen] = useState<ShoppingItem[]>([])
  const [usualIds, setUsualIds] = useState<string[]>([])

  useOnOpen(open, () => {
    setCredentials({ email: '', password: '' })
    setStep({ kind: 'login' })
    setError(null)
    setBusy(false)
    setFrozen(items)
  })

  function close(next: boolean) {
    if (!next) setCredentials({ email: '', password: '' })
    onOpenChange(next)
  }

  const searchDeps = {
    search: api.monmarche.search,
    products: api.monmarche.products,
    pick: api.monmarche.pick,
  }

  async function signIn(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const [slots, usual] = await Promise.all([api.monmarche.slots(credentials), api.monmarche.usual(credentials)])
      const ids = usual.map((p) => p.id)
      setUsualIds(ids)
      setStep({ kind: 'slots', slots, usualIds: ids })
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function chooseSlot(slot: MmSlot) {
    setError(null)
    setStep({ kind: 'preparing', done: 0 })
    try {
      const memorized = await api.monmarche.memorized([...new Set(frozen.map((i) => productKey(i.name)))])
      const prepared = await prepareLines(frozen, memorized, usualIds, searchDeps, (done) => setStep({ kind: 'preparing', done }))
      setStep({ kind: 'review', slot, ...prepared })
    } catch (e) {
      setError(errorMessage(e))
      setStep({ kind: 'login' })
    }
  }

  async function send(slot: MmSlot, lines: PreparedLine[]) {
    setError(null)
    setStep({ kind: 'sending', slot })
    const cart = planCart(lines)
    try {
      const result = await api.monmarche.fill(credentials, slot.id, fillLines(cart))
      saveHabit(slot)
      await api.monmarche.memorize(memoryRows(lines)).catch(() => setError('Les choix de produits n’ont pas pu être mémorisés.'))
      setStep({
        kind: 'done',
        slot,
        summary: summarize(lines, cart, result),
        result,
      })
    } catch (e) {
      setError(errorMessage(e))
      const code = e instanceof AppError ? e.code : undefined
      if (code === 'monmarche-409') {
        // Créneau pris entre l'affichage et l'envoi : rien n'a été ajouté, retour aux créneaux.
        const slots = await api.monmarche.slots(credentials).catch(() => [] as MmSlot[])
        setStep({ kind: 'slots', slots, usualIds })
      } else if (code === 'monmarche-422') {
        setCredentials((c) => ({ ...c, password: '' }))
        setStep({ kind: 'login' })
      } else {
        setStep({ kind: 'review', slot, lines, pickFailed: false })
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Remplir mon panier Mon Marché</DialogTitle>
          <DialogDescription>
            {frozen.length} article{frozen.length > 1 ? 's' : ''} non coché
            {frozen.length > 1 ? 's' : ''}. Aucune commande ni paiement : tu valides sur Mon Marché.
          </DialogDescription>
        </DialogHeader>

        {error && (
          <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            {error}
          </p>
        )}

        {step.kind === 'login' && (
          <form onSubmit={(e) => void signIn(e)} className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="mm-email">E-mail Mon Marché</Label>
              <Input
                id="mm-email"
                type="email"
                autoComplete="username"
                required
                value={credentials.email}
                onChange={(e) => setCredentials((c) => ({ ...c, email: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="mm-password">Mot de passe Mon Marché</Label>
              <Input
                id="mm-password"
                type="password"
                autoComplete="current-password"
                required
                value={credentials.password}
                onChange={(e) => setCredentials((c) => ({ ...c, password: e.target.value }))}
              />
            </div>
            <p className="text-sm text-muted-foreground">Demandé à chaque envoi, jamais enregistré.</p>
            <DialogFooter>
              <Button type="submit" disabled={busy}>
                {busy && <Loader2 className="animate-spin" aria-hidden />} Voir les créneaux
              </Button>
            </DialogFooter>
          </form>
        )}

        {step.kind === 'slots' && <SlotStep slots={step.slots} onChoose={(slot) => void chooseSlot(slot)} onClose={() => close(false)} />}

        {step.kind === 'preparing' && (
          <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Recherche des produits… {step.done} / {frozen.length}
          </p>
        )}

        {step.kind === 'review' && (
          <ReviewStep
            lines={step.lines}
            pickFailed={step.pickFailed}
            usualIds={usualIds}
            searchDeps={searchDeps}
            onChange={(lines) => setStep({ ...step, lines })}
            onSend={() => void send(step.slot, step.lines)}
          />
        )}

        {step.kind === 'sending' && (
          <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Ajout au panier, article par article…
          </p>
        )}

        {step.kind === 'done' && <DoneStep slot={step.slot} summary={step.summary} result={step.result} onClose={() => close(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function SlotStep({ slots, onChoose, onClose }: { slots: MmSlot[]; onChoose: (slot: MmSlot) => void; onClose: () => void }) {
  if (slots.length === 0) {
    return (
      <>
        <p className="text-sm">Aucun créneau libre pour le moment : rien n’a été envoyé.</p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Fermer
          </Button>
        </DialogFooter>
      </>
    )
  }
  const habit = habitualSlot(slots, readHabit())
  const ordered = habit ? [habit, ...slots.filter((s) => s !== habit)] : slots
  return (
    <section aria-labelledby="mm-slots-title" className="space-y-2">
      <h3 id="mm-slots-title" className="text-sm font-medium">
        Choisis le créneau de livraison
      </h3>
      <ul className="space-y-2">
        {ordered.map((slot) => (
          <li key={slot.id}>
            <Button
              variant={slot === habit ? 'default' : 'outline'}
              className="h-auto w-full justify-between py-2"
              onClick={() => onChoose(slot)}
            >
              <span>{slotLabel(slot)}</span>
              {slot === habit && <span className="text-xs">Comme la dernière fois</span>}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}

const KIND_LABELS: Record<PreparedLine['kind'], string> = {
  new: 'Nouveau',
  replacement: 'Remplaçant',
  not_found: 'Introuvable',
  memorized: 'Habituel',
}

function productOption(line: PreparedLine) {
  return line.candidates.map((p) => (
    <option key={p.id} value={p.id}>
      {p.name}
      {p.origin ? ` (${p.origin})` : ''}
    </option>
  ))
}

interface ReviewProps {
  lines: PreparedLine[]
  pickFailed: boolean
  usualIds: string[]
  searchDeps: Parameters<typeof findCandidates>[2]
  onChange: (lines: PreparedLine[]) => void
  onSend: () => void
}

function ReviewStep({ lines, pickFailed, usualIds, searchDeps, onChange, onSend }: ReviewProps) {
  const [loading, setLoading] = useState<string | null>(null)
  const [showKnown, setShowKnown] = useState(false)
  const toReview = lines.filter(needsReview)
  const known = lines.filter((l) => !needsReview(l))
  const sendable = lines.filter((l) => l.choice).length

  const update = (id: string, patch: Partial<PreparedLine>) => onChange(lines.map((l) => (l.item.id === id ? { ...l, ...patch } : l)))

  function select(line: PreparedLine, productId: string) {
    const choice = line.candidates.find((p) => p.id === productId) ?? null
    update(line.item.id, {
      choice,
      remember: line.kind === 'memorized' ? choice !== null : line.remember,
    })
  }

  async function change(line: PreparedLine) {
    setLoading(line.item.id)
    try {
      const { ranked } = await findCandidates(line.item.name, usualIds, searchDeps)
      const others = ranked.filter((p) => p.id !== line.choice?.id)
      update(line.item.id, {
        candidates: line.choice ? [line.choice, ...others] : others,
      })
    } finally {
      setLoading(null)
    }
  }

  return (
    <div className="space-y-4">
      {pickFailed && (
        <p className="flex items-start gap-2 rounded-lg bg-muted px-3 py-2 text-sm">
          <AiIcon className="mt-0.5 size-4 shrink-0" /> Le départage automatique n’a pas pu se faire : vérifie les propositions.
        </p>
      )}

      {toReview.length === 0 ? (
        <p className="text-sm">Tous les produits sont déjà connus et disponibles.</p>
      ) : (
        <ul className="space-y-3" aria-label="Produits à vérifier">
          {toReview.map((line) => (
            <li key={line.item.id} className="rounded-xl border p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">
                  {line.item.name} <span className="font-normal text-muted-foreground">{formatAmount(line.item)}</span>
                </span>
                <Badge variant={line.kind === 'not_found' ? 'outline' : 'secondary'}>{KIND_LABELS[line.kind]}</Badge>
              </div>
              {line.kind === 'replacement' && line.memorized && (
                <p className="mt-1 text-xs text-muted-foreground">« {line.memorized.mm_label} » est indisponible sur ce créneau.</p>
              )}
              {line.kind === 'not_found' ? (
                <p className="mt-1 text-sm text-muted-foreground">Aucun produit trouvé : pas envoyé.</p>
              ) : (
                <div className="mt-2 space-y-2">
                  <Label htmlFor={`mm-choice-${line.item.id}`} className="sr-only">
                    Produit pour {line.item.name}
                  </Label>
                  <NativeSelect
                    id={`mm-choice-${line.item.id}`}
                    className="w-full"
                    value={line.choice?.id ?? ''}
                    onChange={(e) => select(line, e.target.value)}
                  >
                    {productOption(line)}
                    <option value="">Ne pas envoyer</option>
                  </NativeSelect>
                  {line.choice && (
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={line.remember}
                        onCheckedChange={(checked) => update(line.item.id, { remember: checked === true })}
                      />
                      Toujours prendre ce produit
                    </label>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {known.length > 0 && (
        <section className="rounded-xl border p-3">
          <button
            type="button"
            className="flex w-full items-center justify-between text-sm font-medium"
            aria-expanded={showKnown}
            aria-controls="mm-known"
            onClick={() => setShowKnown((v) => !v)}
          >
            {known.length} produit{known.length > 1 ? 's' : ''} habituel{known.length > 1 ? 's' : ''}
            <ChevronDown className={cn('size-4 transition-transform', showKnown && 'rotate-180')} aria-hidden />
          </button>
          {showKnown && (
            <ul id="mm-known" className="mt-2 space-y-2">
              {known.map((line) => (
                <li key={line.item.id} className="space-y-1">
                  <Label htmlFor={`mm-choice-${line.item.id}`}>{line.item.name}</Label>
                  <div className="flex gap-2">
                    <NativeSelect
                      id={`mm-choice-${line.item.id}`}
                      className="w-full min-w-0"
                      value={line.choice?.id ?? ''}
                      onChange={(e) => select(line, e.target.value)}
                    >
                      {productOption(line)}
                      <option value="">Ne pas envoyer</option>
                    </NativeSelect>
                    {line.candidates.length < 2 && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-9"
                        disabled={loading === line.item.id}
                        onClick={() => void change(line)}
                        aria-label={`Changer le produit de ${line.item.name}`}
                      >
                        {loading === line.item.id && <Loader2 className="animate-spin" aria-hidden />} Changer
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <DialogFooter>
        <Button onClick={onSend} disabled={sendable === 0}>
          <ShoppingCart aria-hidden /> {sendable === 0 ? 'Rien à envoyer' : `Envoyer ${sendable} article${sendable > 1 ? 's' : ''}`}
        </Button>
      </DialogFooter>
    </div>
  )
}

function CartLineText({ line }: { line: CartLine }) {
  return (
    <>
      {line.quantity.quantity} × {line.product.name}
    </>
  )
}

function DoneStep({ slot, summary, result, onClose }: { slot: MmSlot; summary: Summary; result: FillResult; onClose: () => void }) {
  return (
    <div className="space-y-4 text-sm">
      <p role="status" className="font-medium">
        {summary.added.length} produit{summary.added.length > 1 ? 's' : ''} ajouté{summary.added.length > 1 ? 's' : ''} au panier.
      </p>
      <p>
        Créneau : {slotLabel(slot)}. Valable jusqu’à {deadlineLabel(slot.orderUntil)}, non garanti tant que la commande n’est pas validée.
      </p>
      {result.cart?.net !== null && result.cart?.net !== undefined && <p>Total estimé : {euros(result.cart.net)}</p>}

      {summary.notAdded.length > 0 && (
        <section aria-labelledby="mm-not-added">
          <h3 id="mm-not-added" className="font-medium">
            Non ajoutés
          </h3>
          <ul className="list-disc pl-5">
            {summary.notAdded.map((n, i) => (
              <li key={i}>
                {n.name} : {REASONS[n.reason]}
              </li>
            ))}
          </ul>
        </section>
      )}

      {summary.replacements.length > 0 && (
        <section aria-labelledby="mm-replaced">
          <h3 id="mm-replaced" className="font-medium">
            Remplacements
          </h3>
          <ul className="list-disc pl-5">
            {summary.replacements.map((r) => (
              <li key={r.name}>
                {r.name} → {r.product}
              </li>
            ))}
          </ul>
        </section>
      )}

      {summary.adjusted.length > 0 && (
        <section aria-labelledby="mm-adjusted">
          <h3 id="mm-adjusted" className="font-medium">
            Quantités ajustées
          </h3>
          <ul className="list-disc pl-5">
            {summary.adjusted.map((line) => (
              <li key={line.product.id}>
                <CartLineText line={line} /> {line.quantity.flag ? '(quantité inconnue : 1 par défaut)' : '(arrondi au conditionnement)'}
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="text-muted-foreground">Aucune commande ni paiement n’a été fait : valide ton panier sur Mon Marché.</p>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Fermer
        </Button>
        <a href={MON_MARCHE_CART_URL} target="_blank" rel="noreferrer" className={buttonVariants()}>
          Ouvrir mon panier sur Mon Marché <ExternalLink className="size-4" aria-hidden />
        </a>
      </DialogFooter>
    </div>
  )
}
