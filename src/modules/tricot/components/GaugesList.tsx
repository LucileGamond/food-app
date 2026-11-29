import { Loader2 } from 'lucide-react'
import { AddIcon, CloseIcon, DeleteIcon, EditIcon } from './KnitIcons'
import { useEffect, useState, type FormEvent } from 'react'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { ItemAction } from './ItemAction'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { gaugeOf, withGauge, withoutGauge, MAX_GAUGES, parseGauge, formatGauge, type ProjectGauge } from '../lib/gauges'
import { formatNeedle, parseNeedle } from '../lib/needles'
import { HelpTip } from './HelpTip'
import { Note } from './Note'
import { decimal } from '@/lib/text'
import { ErrorDebug } from '@/components/ErrorDebug'

interface Props {
  /** Les échantillons du projet : la seule source pour tous les calculs. */
  gauges: ProjectGauge[]
  /** Aiguilles du patron, proposées dans le choix (on peut en saisir une autre). */
  needles: number[]
  onSave: (gauges: ProjectGauge[]) => Promise<boolean>
  /** Aiguille dont on veut noter l'échantillon tout de suite (venue d'une sous-étape à convertir). */
  openFor?: number | null
  onOpened?: () => void
}

const text = (value: number | null) => (value === null ? '' : decimal(value))

/** « Aiguille 3,5 mm », « Toutes aiguilles » pour celui qui vaut par défaut. */
const gaugeName = (needle: number | null): string => (needle === null ? 'Toutes aiguilles' : `Aiguille ${formatNeedle(needle)}`)

/** Saisie d'un échantillon : son aiguille (du patron ou une autre), ses mailles et ses rangs pour 10 cm. */
function GaugeForm({ gauge, taken, needles, onSave, onCancel }: { gauge: ProjectGauge | null; taken: (number | null)[]; needles: number[]; onSave: (g: ProjectGauge) => Promise<boolean>; onCancel: () => void }) {
  // Les aiguilles déjà notées ne sont plus proposées (une seule ligne par aiguille).
  const free = needles.filter((n) => n === gauge?.needle || !taken.includes(n))
  const freeDefault = gauge?.needle === null || !taken.includes(null)
  // Une aiguille hors patron se tape : « autre » ouvre le champ.
  const other = gauge?.needle != null && !free.includes(gauge.needle)
  const [choice, setChoice] = useState(other ? 'autre' : gauge && gauge.needle !== null ? String(gauge.needle) : freeDefault ? '' : free.length ? String(free[0]) : 'autre')
  const [typed, setTyped] = useState(other ? text(gauge.needle) : '')
  const [values, setValues] = useState({ stitches: text(gauge?.stitches ?? null), rows: text(gauge?.rows ?? null) })
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    let needle: number | null = null
    if (choice === 'autre') {
      needle = parseNeedle(typed)
      if (needle === null) return setError('Une taille d’aiguille en mm, entre 0,5 et 30 (ex. 4,5).')
      if (needle !== gauge?.needle && taken.includes(needle)) return setError('Tu as déjà un échantillon pour cette aiguille : modifie-le.')
    } else if (choice !== '') needle = Number(choice)
    const stitches = parseGauge(values.stitches)
    const rows = parseGauge(values.rows)
    if (stitches === undefined || rows === undefined) return setError('Mailles et rangs : un nombre entre 1 et 100 pour 10 cm.')
    if (stitches === null && rows === null) return setError('Note au moins les mailles ou les rangs.')
    setError(null)
    setSaving(true)
    const ok = await onSave({ needle, stitches, rows, checked: (needle === gauge?.needle && gauge?.checked) ?? false })
    setSaving(false)
    if (!ok) setError('L’échantillon n’a pas pu être enregistré. Réessaie.')
  }

  return (
    <form onSubmit={(e) => void submit(e)} noValidate aria-label="Échantillon" className="space-y-3 rounded-xl border bg-background p-3">
      <div className="grid gap-1.5">
        <Label htmlFor="gauge-needle">Aiguille</Label>
        <NativeSelect id="gauge-needle" className="h-10" value={choice} onChange={(e) => setChoice(e.target.value)}>
          {freeDefault && <option value="">Toutes aiguilles</option>}
          {free.map((n) => (
            <option key={n} value={String(n)}>
              {formatNeedle(n)}
            </option>
          ))}
          <option value="autre">Une autre aiguille…</option>
        </NativeSelect>
      </div>
      {choice === 'autre' && (
        <div className="grid gap-1.5">
          <Label htmlFor="gauge-needle-other">Taille de l’aiguille (mm)</Label>
          <Input id="gauge-needle-other" className="h-10 max-w-32" inputMode="decimal" placeholder="4,5" value={typed} onChange={(e) => setTyped(e.target.value)} aria-invalid={!!error} />
          <p className="text-xs text-muted-foreground">Celle que tu utilises vraiment, même si le patron en conseille une autre.</p>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        {(['stitches', 'rows'] as const).map((key) => (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={`gauge-${key}`}>{key === 'stitches' ? 'Mailles' : 'Rangs'}</Label>
            <Input
              id={`gauge-${key}`}
              className="h-10"
              inputMode="decimal"
              value={values[key]}
              onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
              aria-invalid={!!error}
            />
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">Compte tes mailles et tes rangs sur 10 cm, dans l’échantillon que tu as tricoté avec cette aiguille.</p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
          <ErrorDebug message={error} />
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="ghost" className="h-10" onClick={onCancel} disabled={saving}>
          <CloseIcon /> Annuler
        </Button>
        <Button type="submit" className="h-10" disabled={saving}>
          {saving && <Loader2 className="animate-spin" aria-hidden />}
          Enregistrer
        </Button>
      </div>
    </form>
  )
}

/**
 * Les échantillons du projet, en une seule liste : autant qu'on veut, un par aiguille, plus celui qui vaut pour toutes.
 * C'est lui qui sert aux calculs de l'étape et de ses sous-étapes, d'après l'aiguille qu'elles utilisent.
 */
export function GaugesList({ gauges, needles, onSave, openFor, onOpened }: Props) {
  // null : rien d'ouvert ; 'new' : un nouvel échantillon ; un nombre ou null dans l'objet : celui qu'on modifie.
  const [editing, setEditing] = useState<{ gauge: ProjectGauge | null } | null>(null)
  const [removing, setRemoving] = useState<ProjectGauge | null>(null)
  const taken = gauges.map((g) => g.needle)

  useEffect(() => {
    if (openFor === undefined) return
    setEditing({ gauge: gaugeOf(gauges, openFor) ?? { needle: openFor, stitches: null, rows: null, checked: false } })
    onOpened?.()
    // Une seule ouverture, à l'arrivée depuis une sous-étape.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openFor])

  async function save(gauge: ProjectGauge): Promise<boolean> {
    // Changer l'aiguille d'un échantillon le déplace : l'ancienne ligne ne reste pas.
    const before = editing?.gauge ?? null
    const list = before && before.needle !== gauge.needle ? withoutGauge(gauges, before.needle) : gauges
    const ok = await onSave(withGauge(list, gauge))
    if (ok) setEditing(null)
    return ok
  }

  return (
    <section aria-labelledby="knit-gauges" className="space-y-2">
      <div className="flex items-center gap-1">
        <h3 id="knit-gauges" className="text-sm font-medium">
          Mes échantillons
        </h3>
        <HelpTip label="mes échantillons">
          Un échantillon par aiguille, celles du patron comme les autres : c’est celui de l’aiguille d’une sous-étape qui sert à convertir ses centimètres en rangs et à estimer ses mailles. « Toutes aiguilles » sert quand une aiguille n’a pas le sien.
        </HelpTip>
      </div>
      {gauges.length === 0 ? (
        <p className="text-sm text-muted-foreground">Aucun échantillon : note-le pour que les centimètres du patron deviennent des rangs.</p>
      ) : (
        <ul className="divide-y">
          {gauges.map((gauge) => (
            <li key={String(gauge.needle)} className="flex items-center gap-2 py-1 first:pt-0 last:pb-0">
              <p className="min-w-0 flex-1 text-sm">
                <span className="block knit-name">{gaugeName(gauge.needle)}</span>
                <span className="text-muted-foreground">{formatGauge(gauge) ?? 'rien de noté'}</span>
              </p>
              <ItemAction label={`Modifier l’échantillon : ${gaugeName(gauge.needle)}`} onClick={() => setEditing({ gauge })}>
                <EditIcon />
              </ItemAction>
              <ItemAction label={`Supprimer l’échantillon : ${gaugeName(gauge.needle)}`} onClick={() => setRemoving(gauge)}>
                <DeleteIcon />
              </ItemAction>
            </li>
          ))}
        </ul>
      )}

      {editing ? (
        <GaugeForm gauge={editing.gauge} taken={taken} needles={needles} onSave={save} onCancel={() => setEditing(null)} />
      ) : gauges.length < MAX_GAUGES ? (
        <Button variant="outline" className="h-10" onClick={() => setEditing({ gauge: null })}>
          <AddIcon /> Ajouter un échantillon
        </Button>
      ) : (
        <Note>Tu as autant d’échantillons que possible ({MAX_GAUGES}).</Note>
      )}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title="Supprimer cet échantillon ?"
        description={removing ? `« ${gaugeName(removing.needle)} » ne servira plus aux calculs des étapes.` : undefined}
        confirmLabel="Supprimer"
        onConfirm={async () => {
          if (removing) await onSave(withoutGauge(gauges, removing.needle))
        }}
      />
    </section>
  )
}
