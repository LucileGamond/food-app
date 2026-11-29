import { createHandler, type Deps } from './handler.ts'
import { PDF, toolReply } from './testHelpers.ts'
import { groupPieces, missingParts, needleIn, pieceTitle, timesIn, MAX_PDF_BASE64, parseInput, readPattern, sanitizeGauge, sanitizePattern, sanitizeSection, systemPrompt, TOOL, type PhaseStep } from './pattern.ts'

const reply = (input: unknown) => toolReply('enregistrer_patron', input, { input_tokens: 5000, output_tokens: 800 })

const DECREASE = { kind: 'repeat', rows: null, every: 6, times: 4, actions: [{ text: '1 diminution de chaque côté', rank: null }], text: '', pattern: 'tous les 6 rangs' }

const PATTERN = {
  title: 'Pull Bergamote',
  sizes: ['S', 'M', 'L'],
  size_found: true,
  steps: [
    { title: 'Dos – côtes', instructions: 'Monter 64 m. et tricoter 6 cm en côtes 1/1.', total_rows: 18, stitches: 64, sections: [] },
    {
      title: 'Dos – emmanchures',
      instructions: 'Tricoter 4 rangs, puis diminuer 1 m. de chaque côté tous les 6 rangs 4 fois.',
      total_rows: 30,
      stitches: 56,
      times: 1,
      sections: [{ kind: 'rows', rows: 4, every: null, times: null, actions: [], text: '', pattern: '4 rangs' }, DECREASE],
    },
    { title: 'Manches', instructions: 'Tricoter 2 manches identiques.', total_rows: 90, stitches: 50, times: 2, sections: [] },
  ],
}

describe('entrée', () => {
  it('exige un PDF et une taille', () => {
    expect(parseInput({ pdf: PDF, size: ' M ' })).toEqual({ pdf: PDF, size: 'M' })
    expect(() => parseInput({ size: 'M' })).toThrow('PDF manquant.')
    // Taille facultative
    expect(parseInput({ pdf: PDF, size: '' })).toEqual({ pdf: PDF, size: '' })
    expect(parseInput({ pdf: PDF })).toEqual({ pdf: PDF, size: '' })
    expect(() => parseInput({ pdf: 'iVBORw0KGgo=', size: 'M' })).toThrow('Ce fichier n’est pas un PDF.')
    expect(() => parseInput({ pdf: 'J'.repeat(MAX_PDF_BASE64 + 1), size: 'M' })).toThrow('PDF trop lourd')
    expect(() => parseInput(null)).toThrow('PDF manquant.')
  })
})

describe('résultat du modèle', () => {
  it('garde les étapes, rangs, mailles et sections valides, dans l’ordre', () => {
    const pattern = sanitizePattern(
      {
        ...PATTERN,
        steps: [
          ...PATTERN.steps,
          { title: '  ', instructions: 'sans titre' },
          {
            title: 'Finitions',
            instructions: 'Coudre.',
            total_rows: -3,
            stitches: 'beaucoup',
            times: 12,
            sections: [{ kind: 'repeat', every: 0, text: 'x' }, { kind: 'repeat', every: 2, actions: [{ text: ' ' }] }, { kind: 'rows', rows: null }, { kind: 'autre' }, 'n’importe quoi'],
          },
        ],
      },
      'M',
    )
    expect(pattern.title).toBe('Pull Bergamote')
    expect(pattern.sizes).toEqual(['S', 'M', 'L'])
    expect(pattern.steps).toEqual([
      // Nombre de fois absent : 1 ; hors bornes (12) : 1
      { title: 'Dos – côtes', instructions: 'Monter 64 m. et tricoter 6 cm en côtes 1/1.', totalRows: 18, stitches: 64, times: 1, sections: [] },
      {
        title: 'Dos – emmanchures',
        instructions: 'Tricoter 4 rangs, puis diminuer 1 m. de chaque côté tous les 6 rangs 4 fois.',
        totalRows: 30,
        stitches: 56,
        times: 1,
        sections: [{ kind: 'rows', rows: 4, every: null, times: null, actions: [], text: '', pattern: '4 rangs' }, DECREASE],
      },
      { title: 'Manches', instructions: 'Tricoter 2 manches identiques.', totalRows: 90, stitches: 50, times: 2, sections: [] },
      { title: 'Finitions', instructions: 'Coudre.', totalRows: null, stitches: null, times: 1, sections: [] },
    ])
  })

  it('garde une mesure en centimètres, à régler en rangs', () => {
    const pattern = sanitizePattern(
      {
        ...PATTERN,
        steps: [
          {
            title: 'Manches',
            instructions: 'Tricoter 5 cm, puis augmenter tous les 5 cm.',
            sections: [
              { kind: 'rows', rows: null, text: 'jersey', pattern: '5 cm' },
              { kind: 'repeat', every: null, text: '1 augmentation', pattern: 'tous les 5 cm' },
              { kind: 'repeat', every: null, text: 'sans intervalle' },
            ],
          },
        ],
      },
      'M',
    )
    expect(pattern.steps[0]!.sections).toEqual([
      { kind: 'rows', rows: null, every: null, times: null, actions: [], text: 'jersey', pattern: '5 cm' },
      { kind: 'repeat', rows: null, every: null, times: null, actions: [{ text: '1 augmentation', rank: null }], text: '', pattern: 'tous les 5 cm' },
    ])
  })

  it('garde plusieurs actions dans une répétition, chacune sur son rang, avec son effet sur les mailles', () => {
    const pattern = sanitizePattern(
      {
        ...PATTERN,
        steps: [
          {
            title: 'Raglan',
            sections: [
              {
                kind: 'repeat',
                every: 4,
                times: 5,
                actions: [
                  { text: '1 diminution', rank: 1, stitches: -1 },
                  { text: '1 augmentation', rank: null, stitches: 1.5 },
                  { text: 'marqueur', rank: 9, stitches: 0 },
                  { text: '', stitches: -999 },
                ],
              },
            ],
          },
        ],
      },
      'M',
    )
    // Effet sur les mailles gardé s'il est entier et raisonnable (0 compris), sinon laissé inconnu
    expect(pattern.steps[0]!.sections[0]!.actions).toEqual([
      { text: '1 diminution', rank: 1, stitches: -1 },
      { text: '1 augmentation', rank: null },
      { text: 'marqueur', rank: null, stitches: 0 },
    ])
  })

  it('garde le début d’une consigne « en même temps » (rang ou hauteur), et rien pour une section à la suite', () => {
    const neck = { kind: 'repeat', rows: null, every: 2, times: 2, actions: [{ text: 'rabattre 2 m de chaque côté', rank: null, stitches: -4 }], text: '', pattern: null }
    expect(sanitizeSection({ ...neck, at: { row: null, pattern: '15 cm' } })).toMatchObject({ every: 2, at: { row: null, pattern: '15 cm' } })
    expect(sanitizeSection({ ...neck, at: { row: 1, pattern: null } })).toMatchObject({ at: { row: 1, pattern: null } })
    for (const at of [null, undefined, { row: null, pattern: '' }, { row: 0, pattern: null }, 'au rang 4']) {
      expect(sanitizeSection({ ...neck, at })).not.toHaveProperty('at')
    }
    expect(systemPrompt('M')).toContain('EN MÊME TEMPS')
    // Une étape par partie du patron, ses phases en sous-étapes
    expect(systemPrompt('M')).toContain('une étape par paragraphe d’instructions')
    expect(systemPrompt('M')).toContain('tous les paragraphes sous un même titre ont exactement le même piece')
    expect(JSON.stringify(TOOL.input_schema)).toContain('Avant les étapes : les titres de toutes les parties')
  })

  it('garde le texte du patron tel quel et la position de la taille choisie', () => {
    const text = 'Monter 60 (64-68) m. et tricoter 6 (6-7) cm en côtes 1/1.'
    const steps = [{ title: 'Dos', instructions: text, total_rows: 18, stitches: 64, sections: [] }]
    const read = sanitizePattern({ ...PATTERN, steps, size_number: 2 }, 'M')
    expect(read.steps[0]!.instructions).toBe(text)
    expect(read.sizeIndex).toBe(1)
    // Sans position donnée : retrouvée dans la liste ; taille absente ou position hors liste : rien
    expect(sanitizePattern({ ...PATTERN, steps }, ' l ').sizeIndex).toBe(2)
    expect(sanitizePattern({ ...PATTERN, steps, size_number: 9 }, 'XL').sizeIndex).toBeNull()
    expect(sanitizePattern({ ...PATTERN, steps, instructions: undefined }, 'M').steps[0]!.instructions.length).toBe(text.length)
    expect(sanitizePattern({ ...PATTERN, steps: [{ ...steps[0], instructions: 'x'.repeat(30_000) }] }, 'M').steps[0]!.instructions).toHaveLength(20_000)
    expect(systemPrompt('M')).toContain('mot pour mot')
  })

  it('sans taille choisie : la première taille du patron', () => {
    expect(sanitizePattern({ ...PATTERN, size_found: false }, '').sizeIndex).toBe(0)
    expect(sanitizePattern({ ...PATTERN, size_number: 3 }, '').sizeIndex).toBe(2)
    expect(sanitizePattern({ ...PATTERN, sizes: [] }, '').sizeIndex).toBeNull()
    expect(systemPrompt('')).toContain('Prends la première taille du patron')
    expect(systemPrompt('M')).not.toContain('Prends la première taille du patron')
  })

  it('repère les diagrammes : page, lignes de la grille, étape et sens de lecture', () => {
    const charts = [
      { page: 4, title: 'Torsade', last_row: 24, odd_only: false, flat: true, step: 2 },
      // Rangs endroit seuls, numérotés 1 à 23 : 12 lignes
      { page: 5, title: 'Jacquard', last_row: 23, odd_only: true, flat: null, step: null },
      // En rond, l'option rangs endroit seuls n'a pas de sens ; étape hors patron ignorée
      { page: 6, title: '  Bordure ', last_row: null, odd_only: true, flat: false, step: 9 },
      { page: 0, title: 'Sans page', last_row: 8, odd_only: false, flat: null, step: null },
      'n’importe quoi',
    ]
    expect(sanitizePattern({ ...PATTERN, charts }, 'M').charts).toEqual([
      { page: 4, title: 'Torsade', rows: 24, step: 1, flat: true, oddOnly: false },
      { page: 5, title: 'Jacquard', rows: 12, step: null, flat: null, oddOnly: true },
      { page: 6, title: 'Bordure', rows: null, step: null, flat: false, oddOnly: false },
    ])
    expect(sanitizePattern(PATTERN, 'M').charts).toEqual([])
    expect(systemPrompt('M')).toContain('diagrammes')
  })

  it('relève le tableau des mesures, aligné sur les tailles', () => {
    const chart = {
      kind: 'finished',
      ease_cm: 8,
      rows: [
        { label: 'Tour de poitrine', measure: 'chest', values_cm: [92, 101.25, 110, 999] },
        { label: 'Longueur totale', measure: 'length', values_cm: [58, 'x'] },
        { label: '', measure: 'chest', values_cm: [1] },
        { label: 'Vide', measure: 'hip', values_cm: [] },
      ],
    }
    expect(sanitizePattern({ ...PATTERN, size_chart: chart }, 'M').sizeChart).toEqual({
      kind: 'finished',
      easeCm: 8,
      rows: [
        { label: 'Tour de poitrine', measure: 'chest', values: [92, 101.3, 110] },
        { label: 'Longueur totale', measure: 'other', values: [58, null, null] },
      ],
    })
    expect(sanitizePattern({ ...PATTERN, size_chart: null }, 'M').sizeChart).toBeNull()
    expect(sanitizePattern({ ...PATTERN, size_chart: { kind: 'autre', rows: chart.rows } }, 'M').sizeChart).toBeNull()
    expect(systemPrompt('M')).toContain('size_chart')
  })

  it('signale une taille introuvable avec les tailles du patron', () => {
    expect(() => sanitizePattern({ ...PATTERN, size_found: false, steps: [] }, 'XXL')).toThrow('Taille « XXL » introuvable. Tailles du patron : S, M, L.')
    expect(() => sanitizePattern({ size_found: false }, 'XXL')).toThrow('Taille « XXL » introuvable dans ce patron.')
  })

  it('refuse un PDF sans étapes et donne un titre par défaut', () => {
    expect(() => sanitizePattern({ ...PATTERN, steps: [] }, 'M')).toThrow('Aucune étape de tricot trouvée dans ce PDF.')
    expect(() => sanitizePattern(null, 'M')).toThrow('Aucune étape')
    expect(sanitizePattern({ ...PATTERN, title: '' }, 'M').title).toBe('Patron sans titre')
  })

  it('envoie le PDF et la taille au modèle', async () => {
    const fetchModel = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => reply(PATTERN))
    const { pattern, usage } = await readPattern({ pdf: PDF, size: 'M' }, { apiKey: 'cle', fetch: fetchModel })
    expect(pattern.steps).toHaveLength(3)
    expect(usage).toEqual({ input_tokens: 5000, output_tokens: 800 })
    const body = JSON.parse(String(fetchModel.mock.calls[0]![1]!.body))
    expect(body.messages[0].content[0]).toEqual({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: PDF } })
    expect(body.system).toContain('Taille choisie : « M »')
    expect(body.tool_choice).toEqual({ type: 'tool', name: 'enregistrer_patron' })
    expect(systemPrompt('4 ans')).toContain('recopie mot pour mot')
    expect(systemPrompt('4 ans')).toContain('une seule étape, avec times à 2')
  })
})

describe('regroupement par morceau', () => {
  const rows = (n: number | null, text: string) => ({ kind: 'rows' as const, rows: n, every: null, times: null, actions: [], text, pattern: n === null ? '30 cm' : null })
  const phase = (piece: string, title: string, patch: Partial<PhaseStep> = {}): PhaseStep => ({ piece, title, instructions: `Texte ${title}.`, totalRows: null, stitches: null, times: 1, sections: [], ...patch })

  it('les phases qui se suivent dans un morceau deviennent ses sous-étapes ; les diagrammes suivent', () => {
    const { steps, charts } = groupPieces(
      [
        phase('Dos et devant', 'Dos – côtes', { totalRows: 18, sections: [rows(18, 'côtes')] }),
        phase('dos et devant ', 'Dos – jersey', { totalRows: 100, stitches: 98, sections: [rows(100, 'jersey')] }),
        phase('Manche', 'Manches – côtes', { times: 2, sections: [rows(24, 'côtes')] }),
        phase('Manche', 'Manches – augmentations', { times: 2, sections: [] }),
        phase('Col', 'Bordure'),
      ],
      [
        { page: 3, title: 'Torsade', rows: 8, step: 1, flat: false, oddOnly: false },
        { page: 4, title: 'Bordure', rows: 4, step: 4, flat: null, oddOnly: false },
        { page: 5, title: 'Libre', rows: 4, step: null, flat: null, oddOnly: false },
      ],
    )
    expect(steps.map((s) => [s.title, s.totalRows, s.stitches, s.times, s.sections.length])).toEqual([
      ['Dos et devant', 118, 98, 1, 2],
      ['Manche', null, null, 2, 2],
      ['Bordure', null, null, 1, 0],
    ])
    expect(steps[0]!.instructions).toBe('Texte Dos – côtes.\n\nTexte Dos – jersey.')
    // Phase sans déroulé : une sous-étape à son nom, rangs à régler
    expect(steps[1]!.sections[1]).toEqual({ ...rows(null, 'Manches – augmentations'), pattern: null, source: 'Texte Manches – augmentations.' })
    // Le texte de chaque phase est porté par sa première sous-étape
    expect(steps[0]!.sections.map((s) => s.source)).toEqual(['Texte Dos – côtes.', 'Texte Dos – jersey.'])
    expect(charts.map((c) => c.step)).toEqual([0, 2, null])
  })

  it('« en même temps » dans une phase : son rang devient celui du morceau, ou à régler si les rangs d’avant sont inconnus', () => {
    const neck = { ...rows(4, 'encolure'), at: { row: 10, pattern: null } }
    const known = groupPieces([phase('Empiècement', 'Raglan – mise en place', { totalRows: 2 }), phase('Empiècement', 'Raglan – diminutions', { sections: [rows(40, 'raglan'), neck] })], [])
    expect(known.steps[0]!.sections[2]!.at).toEqual({ row: 12, pattern: null })
    const unknown = groupPieces([phase('Empiècement', 'Raglan – mise en place'), phase('Empiècement', 'Raglan – diminutions', { sections: [rows(40, 'raglan'), neck] })], [])
    expect(unknown.steps[0]!.sections[2]!.at).toEqual({ row: null, pattern: 'rang 10 de « Raglan – diminutions »' })
    // Première phase : rien ne change
    expect(groupPieces([phase('Corps', 'A', { sections: [neck] }), phase('Corps', 'B')], []).steps[0]!.sections[0]).toEqual({ ...neck, source: 'Texte A.' })
  })

  it('parties annoncées sans étape lue : signalées pour relire', () => {
    const read = [phase('DOS & DEVANT', 'a'), phase('dos & devant', 'b'), phase('Manches', 'c')]
    expect(missingParts(['DOS & DEVANT', 'MANCHES', 'COL', ' ', 4], read)).toEqual(['Col'])
    expect(missingParts(undefined, read)).toEqual([])
    const pattern = sanitizePattern({ ...PATTERN, titles: ['Dos', 'Manches'], steps: [{ title: 'Dos – côtes', piece: 'Dos', instructions: 'a', total_rows: 10, stitches: 60, sections: [] }] }, '')
    expect(pattern.missingParts).toEqual(['Manches'])
  })

  it('aiguilles du patron et de chaque sous-étape, bornées', () => {
    const pattern = sanitizePattern({ ...PATTERN, needles: [3.5, 3, 3.5, 0, 'x'], steps: [{ title: 'Dos', instructions: 'a', total_rows: 10, stitches: 60, sections: [{ kind: 'rows', rows: 10, text: 'côtes', needle: 3 }, { kind: 'rows', rows: 4, text: 'jersey', needle: 99 }] }] }, '')
    expect(pattern.needles).toEqual([3, 3.5])
    expect(pattern.steps[0]!.sections.map((s) => s.needle)).toEqual([3, undefined])
    expect(systemPrompt('M')).toContain('Relève les aiguilles du patron (mm) dans needles')
  })

  it('aiguille citée dans le paragraphe : parmi celles du patron, la dernière l’emporte', () => {
    expect(needleIn('Avec le fil Alpaca et l’aiguille circulaire 3, monter 180 m.', [3, 3.5])).toBe(3)
    expect(needleIn('Changer pour l’aiguille circulaire 3,5. Tricoter en jersey.', [3, 3.5])).toBe(3.5)
    expect(needleIn('Using 4 mm circular needles, cast on 60 sts.', [3.75, 4])).toBe(4)
    expect(needleIn('Change to needles 4 mm.', [3.75, 4])).toBe(4)
    // Taille absente du patron, ou rien de dit : rien
    expect(needleIn('Avec l’aiguille 5, monter 60 m.', [3, 3.5])).toBeNull()
    expect(needleIn('Monter 60 m.', [3, 3.5])).toBeNull()
    // À l'import : donnée à la sous-étape dont le paragraphe la cite
    const pattern = sanitizePattern({ ...PATTERN, needles: [3, 3.5], steps: [{ title: 'Dos – côtes', piece: 'Dos', instructions: 'Aiguille 3 : côtes.', total_rows: 10, stitches: 60, sections: [] }, { title: 'Dos – jersey', piece: 'Dos', instructions: 'Changer pour l’aiguille 3,5.', total_rows: 20, stitches: 60, sections: [] }] }, '')
    expect(pattern.steps[0]!.sections.map((x) => x.needle)).toEqual([3, 3.5])
  })

  it('nombre de fois déduit du titre ou du texte quand le modèle l’oublie', () => {
    expect(timesIn('MANCHES (x2)')).toBe(2)
    expect(timesIn('Mettre la manche de côté. Monter et tricoter la 2ème manche de la même façon.')).toBe(2)
    expect(timesIn('SLEEVES (make 2)')).toBe(2)
    expect(timesIn('Make two socks.')).toBe(2)
    expect(timesIn('Work second sleeve to match.')).toBe(2)
    expect(timesIn('Both sleeves are worked in the round.')).toBe(2)
    expect(timesIn('Tricoter 2 manches identiques.')).toBe(2)
    // Rien ne le dit : rien ; des côtes 2/2 ou « 2 x 2 » ne comptent pas
    expect(timesIn('Côtes 2/2 sur 6 cm, puis 2 x 2 rangs.')).toBeNull()
    expect(timesIn('Dos : monter 98 m.')).toBeNull()
    // À la lecture : ×1 du modèle corrigé, ×2 donné gardé
    const pattern = sanitizePattern({ ...PATTERN, steps: [{ title: 'Manche', instructions: 'Monter et tricoter la 2ème manche de la même façon.', total_rows: 10, stitches: 60, times: 1, sections: [] }, { title: 'Dos', instructions: 'Monter 98 m.', total_rows: 10, stitches: 98, sections: [] }] }, '')
    expect(pattern.steps.map((s) => s.times)).toEqual([2, 1])
  })

  it('titre de partie en majuscules : remis en casse normale', () => {
    expect(['DOS & DEVANT', 'Manche', 'É-PAULES', 'M1'].map(pieceTitle)).toEqual(['Dos & devant', 'Manche', 'É-paules', 'M1'])
  })

  it('sans morceau indiqué : rien n’est regroupé', () => {
    expect(groupPieces([phase('', 'A'), phase('', 'B')], []).steps.map((s) => s.title)).toEqual(['A', 'B'])
  })

  it('lecture du modèle : les étapes d’un même piece sont regroupées', () => {
    const pattern = sanitizePattern({ ...PATTERN, steps: [{ title: 'Manche – côtes', piece: 'Manche', instructions: 'a', total_rows: 10, stitches: 60, times: 2, sections: [] }, { title: 'Manche – jersey', piece: 'Manche', instructions: 'b', total_rows: 90, stitches: 80, times: 2, sections: [] }] }, '')
    expect(pattern.steps).toEqual([
      {
        title: 'Manche',
        instructions: 'a\n\nb',
        totalRows: 100,
        stitches: 80,
        times: 2,
        sections: [
          { kind: 'rows', rows: 10, every: null, times: null, actions: [], text: 'Manche – côtes', pattern: null, source: 'a' },
          { kind: 'rows', rows: 90, every: null, times: null, actions: [], text: 'Manche – jersey', pattern: null, source: 'b' },
        ],
      },
    ])
  })
})

describe('handler', () => {
  function setup(overrides: Partial<Deps> = {}) {
    const deps: Deps = {
      apiKey: 'cle',
      fetchModel: vi.fn(async () => reply(PATTERN)),
      log: vi.fn(),
      isSignedIn: vi.fn(async (auth: string | null) => auth === 'Bearer jeton'),
      ...overrides,
    }
    return { deps, handle: createHandler(deps) }
  }
  const post = (body: unknown, auth = 'Bearer jeton') =>
    new Request('https://fn.local/knit-pattern', { method: 'POST', headers: { authorization: auth }, body: typeof body === 'string' ? body : JSON.stringify(body) })

  it('lit le patron pour une personne connectée', async () => {
    const { handle, deps } = setup()
    const response = await handle(post({ pdf: PDF, size: 'M' }))
    expect(response.status).toBe(200)
    expect((await response.json()).steps).toHaveLength(3)
    expect(deps.log).toHaveBeenCalledWith('patron lu', expect.objectContaining({ steps: 3 }))
  })

  it('refuse les requêtes invalides ou anonymes', async () => {
    const { handle } = setup()
    expect((await handle(post({ pdf: PDF, size: 'M' }, 'Bearer anon'))).status).toBe(401)
    expect((await handle(post('pas du json'))).status).toBe(400)
    expect((await handle(post({ size: 'M' }))).status).toBe(400)
    expect((await handle(new Request('https://fn.local/knit-pattern', { method: 'GET' }))).status).toBe(405)
    expect((await handle(new Request('https://fn.local/knit-pattern', { method: 'OPTIONS' }))).status).toBe(200)
  })

  it('renvoie un message lisible si la clé manque, la taille est introuvable ou tout échoue', async () => {
    const missing = await setup({ apiKey: undefined }).handle(post({ pdf: PDF, size: 'M' }))
    expect(missing.status).toBe(500)
    expect(await missing.json()).toEqual({ error: 'Le service d’analyse est mal configuré.', code: 'MISCONFIGURED', detail: 'ANTHROPIC_API_KEY absente' })

    const notFound = await setup({ fetchModel: vi.fn(async () => reply({ ...PATTERN, size_found: false, steps: [] })) }).handle(post({ pdf: PDF, size: 'XXL' }))
    expect(notFound.status).toBe(422)

    const crash = setup({ fetchModel: vi.fn(async () => new Response('{"content": 42}', { status: 200 })) })
    const crashed = await crash.handle(post({ pdf: PDF, size: 'M' }))
    expect(crashed.status).toBe(500)
    expect(await crashed.json()).toEqual({ error: 'La lecture a échoué.', code: 'INTERNAL', detail: 'TypeError: body.content?.find is not a function' })
  })
})

describe('échantillon du patron', () => {
  it('ramène l’échantillon lu, arrondi au dixième, ou null', () => {
    expect(sanitizeGauge({ stitches: 22, rows: 30.04 })).toEqual({ stitches: 22, rows: 30 })
    expect(sanitizeGauge({ stitches: 22, rows: null })).toEqual({ stitches: 22, rows: null })
    expect(sanitizeGauge({ stitches: 0, rows: 500 })).toBeNull()
    expect(sanitizeGauge(null)).toBeNull()
    const steps = [{ title: 'Dos', instructions: '', total_rows: 10, stitches: 64, sections: [] }]
    expect(sanitizePattern({ title: 'Pull', sizes: ['M'], size_found: true, steps, gauge: { stitches: 22, rows: 30 } }, 'M').gauge).toEqual({ stitches: 22, rows: 30 })
    expect(sanitizePattern({ title: 'Pull', sizes: ['M'], size_found: true, steps }, 'M').gauge).toBeNull()
  })
})
