// Formulaire d'un patron de la bibliothèque (ajout et modification) : ses formats (PDF, photos, lien), puis ce qui
// aide à le retrouver (étiquettes, taille, besoins, laine envisagée, notes), à remplir à la main ou avec l'IA.

import { Loader2 } from 'lucide-react'
import { CloseIcon, PdfIcon, PhotoIcon } from './KnitIcons'
import { AiIcon } from '@/components/AiIcon'
import { Link } from 'react-router-dom'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { errorMessage } from '@/api'
import { useApi } from '@/app/ApiContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useSignedUrls } from '@/hooks/useSignedUrls'
import { ACCEPTED_IMAGE_TYPES, compressImage } from '@/lib/image'
import { usePatternFiles } from '../hooks/usePatternFiles'
import {
  EMPTY_PATTERN_DRAFT,
  fileCount,
  findDuplicates,
  infoAdditions,
  libraryTags,
  linkAdditions,
  MAX_PATTERN_PHOTOS,
  parsePatternDraft,
  patternFormChanged,
  titleFromFile,
  toPatternDraft,
  type KnitPattern,
  type PatternDraft,
  type PatternLink,
} from '../lib/library'
import type { NavState } from '@/lib/navState'
import { MAX_PDF_BYTES, PDF_TOO_LARGE } from '../lib/pattern'
import { PatternLinkField } from './PatternLinkField'
import { Note } from './Note'
import { PatternThumbs } from './PatternThumbs'
import { TagsField } from './TagsField'
import { decimal } from '@/lib/text'
import { ErrorDebug } from '@/components/ErrorDebug'

interface Props {
  /** Patron modifié ; null pour en ajouter un. */
  existing: KnitPattern | null
  /** Lien partagé depuis le téléphone : prérempli, puis lu tout de suite. */
  initialLink?: NonNullable<NavState['patternLink']> | null
  onSaved: (id: string) => void
  /** Patrons de la bibliothèque : étiquettes proposées, doublons signalés. */
  library?: KnitPattern[]
  /** La saisie diffère de celle du départ (la page prévient avant de la quitter). */
  onChangedChange?: (changed: boolean) => void
}


export function PatternForm({ existing, initialLink = null, onSaved, library = [], onChangedChange }: Props) {
  const api = useApi()
  const [draft, setDraft] = useState<PatternDraft>(() =>
    existing
      ? toPatternDraft(existing)
      : {
          ...EMPTY_PATTERN_DRAFT,
          url: initialLink?.url ?? '',
          title: initialLink?.title ?? '',
          yarnIdea: initialLink?.yarnIdea ?? '',
          metersNeeded: initialLink?.metersNeeded ? String(initialLink.metersNeeded) : '',
          needleMm: initialLink?.needleMm ? decimal(initialLink.needleMm) : '',
        },
  )
  const { files, photos, choosePdf, removePdf, addPhotos, removePhoto, movePhoto } = usePatternFiles(existing)
  const savedUrls = useSignedUrls(
    api.knitting.progressPhotoUrls,
    files.photos.filter((p): p is string => typeof p === 'string'),
  )
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [readingLink, setReadingLink] = useState(false)
  const [readingInfo, setReadingInfo] = useState(false)
  const [infoMessage, setInfoMessage] = useState<{ text: string; error: boolean } | null>(null)

  const [initial] = useState(draft)
  const changed = !saving && patternFormChanged(initial, draft, existing, files)
  useEffect(() => onChangedChange?.(changed), [changed, onChangedChange])

  const latest = useRef({ title: draft.title, files })
  const latestDraft = useRef(draft)
  useEffect(() => {
    latest.current = { title: draft.title, files }
    latestDraft.current = draft
  }, [draft, files])

  const change = (patch: Partial<PatternDraft>) => setDraft((d) => ({ ...d, ...patch }))
  /** Nom proposé d'après le premier fichier choisi, s'il n'y en a pas encore. */
  const suggestTitle = (name: string) => setDraft((d) => (d.title.trim() ? d : { ...d, title: titleFromFile(name) }))
  const count = fileCount(files)

  async function onPhotos(list: FileList | null) {
    const chosen = [...(list ?? [])]
    if (chosen.length === 0) return
    if (count.photos + chosen.length > MAX_PATTERN_PHOTOS) return setError(`${MAX_PATTERN_PHOTOS} photos au plus.`)
    setError(null)
    setPreparing(true)
    try {
      addPhotos(await Promise.all(chosen.map((file) => compressImage(file))))
      suggestTitle(chosen[0]!.name)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setPreparing(false)
    }
  }

  /** Ajoute au patron ce que le lien a donné, sans rien remplacer ; renvoie ce qu'il faut en dire. */
  async function applyLink(link: PatternLink): Promise<string> {
    let image: Blob | null = null
    let imageFailed = false
    if (link.image) {
      try {
        image = await compressImage(link.image)
      } catch {
        imageFailed = true
      }
    }
    // Saisie du moment (un PDF a pu être choisi pendant la lecture), pas celle du clic sur « Récupérer ».
    // Patron Ravelry : son nom propre plutôt que le titre de la page (« Ravelry: … »).
    const added = linkAdditions({ ...link, title: link.info?.title ?? link.title, image }, latest.current, { imageFailed })
    const title = added.title
    if (title) setDraft((d) => (d.title.trim() ? d : { ...d, title }))
    if (added.pdf) choosePdf(added.pdf)
    if (added.image) addPhotos([added.image])
    if (!link.info) return added.message
    // Patron Ravelry : ses infos complètent les champs vides, comme « Remplir avec l'IA » (gratuit).
    const fromRavelry = infoAdditions({ ...link.info, title: null }, latestDraft.current)
    setDraft((d) => ({ ...d, ...fromRavelry.patch }))
    return `${added.message} Ravelry — ${fromRavelry.message}`
  }

  /** « Remplir avec l'IA » : complète les champs vides d'après le PDF ou les photos. */
  async function readInfo() {
    setReadingInfo(true)
    setInfoMessage(null)
    try {
      const info = await api.knitting.readPatternInfo(files)
      // Saisie du moment : on a pu taper pendant la lecture.
      const added = infoAdditions(info, latestDraft.current)
      setDraft((d) => ({ ...d, ...added.patch }))
      setInfoMessage({ text: added.message, error: false })
    } catch (e) {
      setInfoMessage({ text: errorMessage(e), error: true })
    } finally {
      setReadingInfo(false)
    }
  }

  function onPdf(file: File | undefined) {
    if (!file) return
    if (file.size > MAX_PDF_BYTES) return setError(PDF_TOO_LARGE)
    setError(null)
    choosePdf(file)
    suggestTitle(file.name)
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (files.newPdf && files.newPdf.size > MAX_PDF_BYTES) return setError(PDF_TOO_LARGE)
    const parsed = parsePatternDraft(draft, files)
    if ('error' in parsed) return setError(parsed.error)
    setError(null)
    setSaving(true)
    try {
      onSaved(await api.knitting.savePattern(parsed.fields, files, existing))
    } catch (e) {
      setError(errorMessage(e))
      setSaving(false)
    }
  }

  const pdfName = files.newPdf?.name ?? (files.pdfPath ? 'PDF du patron' : null)
  const duplicates = findDuplicates(library, { title: draft.title, url: draft.url.trim() || null }, existing?.id ?? null)

  return (
    <form onSubmit={(e) => void submit(e)} className="max-w-lg space-y-4" noValidate>
      <div className="grid gap-1.5">
        <Label htmlFor="pattern-title">Nom du patron</Label>
        <Input id="pattern-title" className="h-10" maxLength={200} value={draft.title} onChange={(e) => change({ title: e.target.value })} placeholder="Pull Bergamote" />
      </div>

      <fieldset className="space-y-3 rounded-2xl border p-4">
        <legend className="px-1 text-sm font-medium">Le patron</legend>
        <p className="-mt-1 text-xs text-muted-foreground">Un PDF, des photos (magazine, livre) ou un lien : au moins l’un des trois.</p>

        <div className="grid gap-1.5">
          <Label htmlFor="pattern-pdf">PDF</Label>
          {pdfName ? (
            <p className="flex items-center gap-2 text-sm">
              <PdfIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{pdfName}</span>
              <Button type="button" variant="ghost" size="icon-touch" aria-label="Retirer le PDF" onClick={removePdf}>
                <CloseIcon />
              </Button>
            </p>
          ) : (
            <Input
              id="pattern-pdf"
              type="file"
              accept="application/pdf,.pdf"
              className="h-10"
              onChange={(e) => {
                onPdf(e.target.files?.[0])
                // Vidé : choisir de nouveau le même fichier (trop lourd, puis réduit) relance le choix.
                e.target.value = ''
              }}
            />
          )}
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="pattern-photos">Photos</Label>
          {count.photos > 0 && (
            <PatternThumbs
              label="Photos du patron"
              thumbs={photos.map((p) => ({ key: p.key, url: p.preview ?? savedUrls[p.photo as string] }))}
              onRemove={removePhoto}
              onMove={movePhoto}
            />
          )}
          {count.photos < MAX_PATTERN_PHOTOS && (
            <label
              htmlFor="pattern-photos"
              className="flex h-10 cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed text-sm text-muted-foreground hover:bg-muted/50 focus-within:ring-3 focus-within:ring-ring/50"
            >
              {preparing ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <PhotoIcon className="size-4" aria-hidden />}
              {count.photos > 0 ? 'Ajouter des photos' : 'Choisir des photos'}
              <input id="pattern-photos" type="file" multiple accept={ACCEPTED_IMAGE_TYPES.join(',')} className="sr-only" onChange={(e) => void onPhotos(e.target.files)} />
            </label>
          )}
        </div>

        <PatternLinkField value={draft.url} onChange={(url) => change({ url })} onRead={applyLink} readOnMount={!!initialLink} onReadingChange={setReadingLink} />
      </fieldset>

      <div className="space-y-1.5">
        <Button type="button" variant="outline" className="h-10" disabled={readingInfo || (!count.pdf && count.photos === 0)} onClick={() => void readInfo()}>
          {readingInfo ? <Loader2 className="animate-spin" aria-hidden /> : <AiIcon />} Remplir avec l’IA
        </Button>
        <p aria-live="polite" className={infoMessage?.error ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
          {readingInfo
            ? 'Lecture du patron…'
            : (infoMessage?.text ?? (count.pdf || count.photos > 0 ? 'Lit le patron pour remplir les champs vides ci-dessous (quelques centimes au plus).' : 'Ajoute d’abord le PDF ou des photos du patron.'))}
        </p>
      </div>

      <TagsField tags={draft.tags} onChange={(tags) => change({ tags })} suggestions={libraryTags(library)} />
      <div className="grid gap-1.5">
        <Label htmlFor="pattern-size">Taille visée</Label>
        <Input id="pattern-size" className="h-10" maxLength={40} value={draft.size} onChange={(e) => change({ size: e.target.value })} placeholder="M, 4 ans…" />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="pattern-meters">Métrage nécessaire (m)</Label>
          <Input id="pattern-meters" inputMode="numeric" className="h-10" value={draft.metersNeeded} onChange={(e) => change({ metersNeeded: e.target.value })} placeholder="600" />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="pattern-needle">Aiguilles (mm)</Label>
          <Input id="pattern-needle" inputMode="decimal" className="h-10" value={draft.needleMm} onChange={(e) => change({ needleMm: e.target.value })} placeholder="4" />
        </div>
      </div>
      <p className="-mt-2 text-xs text-muted-foreground">Facultatif : sert à retrouver ce patron depuis une laine de ton stock.</p>
      <div className="grid gap-1.5">
        <Label htmlFor="pattern-yarn">Laine envisagée</Label>
        <Input id="pattern-yarn" className="h-10" maxLength={200} value={draft.yarnIdea} onChange={(e) => change({ yarnIdea: e.target.value })} placeholder="Restes de mérinos bleu" />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="pattern-notes">Notes</Label>
        <Textarea id="pattern-notes" maxLength={2000} value={draft.notes} onChange={(e) => change({ notes: e.target.value })} />
      </div>
      {duplicates.length > 0 && (
        <Note kind="todo" role="status">
          Déjà dans la bibliothèque :{' '}
          {duplicates.map((d, i) => (
            <span key={d.id}>
              {i > 0 && ', '}
              <Link to={`/tricot/patrons/${d.id}`} className="font-medium underline underline-offset-2">
                {d.title}
              </Link>
            </span>
          ))}
          . Tu peux l’enregistrer quand même.
        </Note>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
          <ErrorDebug message={error} />
        </p>
      )}
      <Button type="submit" className="h-10" disabled={saving || preparing || readingLink || readingInfo}>
        {saving && <Loader2 className="animate-spin" aria-hidden />}
        Enregistrer
      </Button>
    </form>
  )
}
