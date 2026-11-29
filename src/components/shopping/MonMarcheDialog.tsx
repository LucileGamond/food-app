import { ChevronDown, ExternalLink, Loader2, Minus, Plus, ShoppingCart } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { AppError, errorMessage } from '@/api'
import { AiIcon } from '@/components/AiIcon'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useApi } from '@/app/ApiContext'
import { useOnOpen } from '@/hooks/useOnOpen'
import { formatAmount, productKey, type ShoppingItem } from '@/lib/shopping'
import { cn } from '@/lib/utils'
import type { CartLine, MmProduct } from '@/lib/monmarcheMatch'
import {
  ALTERNATIVES_SHOWN,
  chooseCandidate,
  deadlineLabel,
  euros,
  fillLines,
  findCandidates,
  habitualSlot,
  isBio,
  memoryRows,
  needsReview,
  planCart,
  prepareLines,
  productFacts,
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
import { ErrorDebug } from '@/components/ErrorDebug'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Articles non cochés de la liste, figés à l'ouverture (règle : l'envoi part de l'état de la liste au lancement). */
  items: ShoppingItem[]
  /** Articles de la liste effectivement mis au panier : la page les coche. */
  onAdded: (itemIds: string[]) => void
}

/** Page du panier sur le site : c'est là que Lucile valide et paie. */
export const MON_MARCHE_CART_URL = 'https://www.mon-marche.fr'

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
  | { kind: 'resume'; slot: MmSlot; lines: PreparedLine[] }
  | { kind: 'done'; slot: MmSlot; lines: PreparedLine[]; summary: Summary; result: FillResult }

const REASONS: Record<NotAddedReason, string> = {
  not_found: 'introuvable',
  skipped: 'écarté',
  unavailable: 'indisponible sur ce créneau',
  failed: 'refusé par Mon Marché',
  not_sent: 'pas envoyé (envoi interrompu)',
}

/** Préremplit le panier Mon Marché : connexion, créneau, revue des produits à décider, envoi, récap. */
export function MonMarcheDialog({ open, onOpenChange, items, onAdded }: Props) {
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
      const summary = summarize(lines, cart, result)
      const added = summary.added.flatMap((c) => c.itemIds)
      if (added.length > 0) onAdded(added)
      saveHabit(slot)
      await api.monmarche.memorize(memoryRows(lines)).catch(() => setError('Les choix de produits n’ont pas pu être mémorisés.'))
      if (result.interrupted === 'session') {
        // Ce qui est passé reste au panier ; le renvoi fusionne avec le panier, donc rien n'est doublé.
        setCredentials((c) => ({ ...c, password: '' }))
        setError('Session Mon Marché expirée : retape ton mot de passe pour finir l’envoi.')
        setStep({ kind: 'resume', slot, lines })
        return
      }
      setStep({ kind: 'done', slot, lines, summary, result })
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
            <ErrorDebug message={error} />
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

        {step.kind === 'resume' && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void send(step.slot, step.lines)
            }}
            className="space-y-3"
          >
            <div className="space-y-1.5">
              <Label htmlFor="mm-password-resume">Mot de passe Mon Marché</Label>
              <Input
                id="mm-password-resume"
                type="password"
                autoComplete="current-password"
                required
                value={credentials.password}
                onChange={(e) => setCredentials((c) => ({ ...c, password: e.target.value }))}
              />
            </div>
            <DialogFooter>
              <Button type="submit">Reprendre l’envoi</Button>
            </DialogFooter>
          </form>
        )}

        {step.kind === 'done' && (
          <DoneStep
            slot={step.slot}
            summary={step.summary}
            result={step.result}
            onRetry={step.result.interrupted ? () => void send(step.slot, step.lines) : undefined}
            onClose={() => close(false)}
          />
        )}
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

interface ProductCardProps {
  product: MmProduct
  item: ShoppingItem
  muted?: boolean
  units?: number
  /** Rend la quantité réglable avec − et +. */
  onUnits?: (units: number) => void
}

function ProductCard({ product, item, muted, units, onUnits }: ProductCardProps) {
  const facts = productFacts(product, item, units)
  const count = facts.quantity.quantity
  const stock = product.availableQuantity
  const badges = [
    facts.promo && `Promo −${facts.promo.percent} %`,
    isBio(product) && 'Bio',
    product.labelRouge && 'Label rouge',
    product.antiGaspi && 'Anti-gaspi',
  ].filter(
    (b): b is string => Boolean(b),
  )
  const where = [product.origin, product.producer].filter(Boolean).join(' · ')
  const offer = [facts.packaging, facts.price, facts.unitPrice].filter(Boolean).join(' · ')
  return (
    <div className={cn('flex gap-3', muted && 'opacity-60')}>
      {product.image ? (
        <img src={product.image} alt="" loading="lazy" className="size-14 shrink-0 rounded-md bg-muted object-cover" />
      ) : (
        <div className="size-14 shrink-0 rounded-md bg-muted" aria-hidden />
      )}
      <div className="min-w-0 flex-1 space-y-0.5 text-sm">
        <p className="font-medium leading-snug">{product.name}</p>
        {badges.length > 0 && (
          <p className="flex flex-wrap gap-1">
            {badges.map((b) => (
              <Badge key={b} variant="outline">
                {b}
              </Badge>
            ))}
          </p>
        )}
        {where && <p className="text-muted-foreground">{where}</p>}
        {offer && (
          <p className="text-muted-foreground">
            {offer}
            {facts.promo && (
              <>
                {' '}
                <s>{facts.promo.was}</s>
                {facts.promo.until && ` jusqu’au ${facts.promo.until}`}
              </>
            )}
          </p>
        )}
        {facts.freshness && <p className="text-muted-foreground">{facts.freshness[0].toUpperCase() + facts.freshness.slice(1)}</p>}
        {onUnits ? (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={`Une unité de moins pour ${item.name}`}
              disabled={count <= 1}
              onClick={() => onUnits(count - 1)}
            >
              <Minus aria-hidden />
            </Button>
            <span className="min-w-6 text-center font-medium tabular-nums" aria-live="polite" aria-label={`${count} ${count > 1 ? 'unités' : 'unité'} pour ${item.name}`}>
              {count}
            </span>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={`Une unité de plus pour ${item.name}`}
              disabled={stock !== undefined && count >= stock}
              onClick={() => onUnits(count + 1)}
            >
              <Plus aria-hidden />
            </Button>
            {facts.total && <span>= {facts.total}</span>}
            {facts.quantity.flag && <span className="text-muted-foreground">(quantité à vérifier)</span>}
          </div>
        ) : (
          <p>
            Envoyé : {count} ×{facts.total ? ` = ${facts.total}` : ''}
            {facts.quantity.flag && <span className="text-muted-foreground"> (quantité à vérifier)</span>}
          </p>
        )}
        {facts.lowStock !== null && <p className="text-destructive">Plus que {facts.lowStock} en stock</p>}
      </div>
    </div>
  )
}

interface ProductChoiceProps {
  line: PreparedLine
  /** Les alternatives ne sont pas encore cherchées (produit habituel) : les chercher au dépliage. */
  needsSearch: boolean
  loading: boolean
  onSearch: () => Promise<void>
  onChoose: (productId: string) => void
  onSkip: () => void
  onUnits: (units: number) => void
}

function ProductChoice({ line, needsSearch, loading, onSearch, onChoose, onSkip, onUnits }: ProductChoiceProps) {
  const [open, setOpen] = useState(false)
  const [showMore, setShowMore] = useState(false)
  const name = line.item.name
  const shown = line.choice ?? line.candidates[0]
  const others = line.candidates.filter((p) => p.id !== shown?.id)
  const alternatives = others.slice(0, ALTERNATIVES_SHOWN)
  const more = others.slice(ALTERNATIVES_SHOWN)
  const panelId = `mm-alternatives-${line.item.id}`
  const alternativesLabel = needsSearch ? 'Alternatives' : `Alternatives (${others.length})`

  async function toggle() {
    if (!open && needsSearch) await onSearch()
    setOpen((v) => !v)
  }

  function choose(productId: string) {
    onChoose(productId)
    setOpen(false)
    setShowMore(false)
  }

  const option = (p: MmProduct) => (
    <li key={p.id} className="flex items-start gap-2 rounded-lg border p-2">
      <div className="min-w-0 flex-1">
        <ProductCard product={p} item={line.item} />
      </div>
      <Button variant="outline" size="sm" aria-label={`Choisir « ${p.name} » pour ${name}`} onClick={() => choose(p.id)}>
        Choisir
      </Button>
    </li>
  )

  if (!shown) return null
  return (
    <div className="space-y-2">
      <div role="group" aria-label={`Produit pour ${name}`}>
        <ProductCard product={shown} item={line.item} muted={!line.choice} units={line.units} onUnits={line.choice ? onUnits : undefined} />
      </div>
      {!line.choice && <p className="text-sm text-muted-foreground">Pas envoyé.</p>}
      <div className="flex flex-wrap gap-2">
        {(needsSearch || others.length > 0) && (
          <Button
            variant="outline"
            size="sm"
            aria-label={`${alternativesLabel} pour ${name}`}
            aria-expanded={open}
            aria-controls={panelId}
            disabled={loading}
            onClick={() => void toggle()}
          >
            {loading ? (
              <Loader2 className="animate-spin" aria-hidden />
            ) : (
              <ChevronDown className={cn('transition-transform', open && 'rotate-180')} aria-hidden />
            )}
            {alternativesLabel}
          </Button>
        )}
        {line.choice ? (
          <Button variant="ghost" size="sm" aria-label={`Ne pas envoyer ${name}`} onClick={onSkip}>
            Ne pas envoyer
          </Button>
        ) : (
          <Button variant="ghost" size="sm" aria-label={`Envoyer ${name}`} onClick={() => onChoose(shown.id)}>
            Envoyer
          </Button>
        )}
      </div>
      {open && (
        <div id={panelId} className="space-y-2">
          {others.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucune autre proposition disponible.</p>
          ) : (
            <ul className="space-y-2" aria-label={`Alternatives pour ${name}`}>
              {alternatives.map(option)}
            </ul>
          )}
          {more.length > 0 && (
            <>
              <Button variant="ghost" size="sm" aria-expanded={showMore} onClick={() => setShowMore((v) => !v)}>
                <ChevronDown className={cn('transition-transform', showMore && 'rotate-180')} aria-hidden /> Autres produits ({more.length})
              </Button>
              {showMore && (
                <ul className="space-y-2" aria-label={`Autres produits pour ${name}`}>
                  {more.map(option)}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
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

  function choose(line: PreparedLine, productId: string) {
    const next = chooseCandidate(line, productId)
    const changed = next.choice?.id !== line.memorized?.mm_product_id
    const units = next.choice?.id === line.choice?.id ? line.units : undefined
    update(line.item.id, { ...next, units, remember: line.kind === 'memorized' ? changed : line.remember })
  }

  async function search(line: PreparedLine) {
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

  const choice = (line: PreparedLine) => (
    <ProductChoice
      line={line}
      needsSearch={line.kind === 'memorized' && line.candidates.length < 2}
      loading={loading === line.item.id}
      onSearch={() => search(line)}
      onChoose={(id) => choose(line, id)}
      onSkip={() => update(line.item.id, { choice: null, remember: line.kind === 'memorized' ? false : line.remember })}
      onUnits={(units) => update(line.item.id, { units })}
    />
  )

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
                  {choice(line)}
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
            <ul id="mm-known" className="mt-2 space-y-3">
              {known.map((line) => (
                <li key={line.item.id} className="space-y-1">
                  <p className="text-sm font-medium">
                    {line.item.name} <span className="font-normal text-muted-foreground">{formatAmount(line.item)}</span>
                  </p>
                  {choice(line)}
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

interface DoneProps {
  slot: MmSlot
  summary: Summary
  result: FillResult
  /** Envoi coupé en route (hors session expirée) : relancer fusionne avec le panier. */
  onRetry?: () => void
  onClose: () => void
}

function DoneStep({ slot, summary, result, onRetry, onClose }: DoneProps) {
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
        {onRetry && (
          <Button variant="outline" onClick={onRetry}>
            Relancer l’envoi
          </Button>
        )}
        <a href={MON_MARCHE_CART_URL} target="_blank" rel="noreferrer" className={buttonVariants()}>
          Ouvrir mon panier sur Mon Marché <ExternalLink className="size-4" aria-hidden />
        </a>
      </DialogFooter>
    </div>
  )
}
