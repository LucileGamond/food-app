import { act, screen, waitFor, within } from '@testing-library/react'
import { useEffect, useState, type ComponentProps } from 'react'
import { AppError } from '@/api'
import type { MmProduct } from '@/lib/monmarcheMatch'
import { slotHabit, type MmSlot } from '@/lib/monmarcheSend'
import type { ShoppingItem } from '@/lib/shopping'
import { fakeApi, renderWithApp, type FakeApi } from '@/test/fakes'
import { setupUser } from '@/test/user'
import { MON_MARCHE_CART_URL, MonMarcheDialog } from './MonMarcheDialog'

const item = (overrides: Partial<ShoppingItem>): ShoppingItem => ({
  id: 'x',
  list_id: 'l1',
  name: 'x',
  quantity: null,
  unit: null,
  aisle: 'AUTRE',
  checked: false,
  position: 0,
  ...overrides,
})

const product = (id: string, overrides: Partial<MmProduct> = {}): MmProduct => ({
  id,
  slug: `${id}-slug`,
  name: id,
  origin: 'France',
  enabled: true,
  itemPrice: 300,
  itemDefinition: { type: 'pieceWeight', weight: { value: 1, unit: 'kg' } },
  ...overrides,
})

const FARINE = item({ id: 'farine', name: 'Farine', quantity: 300, unit: 'g' })
const LAIT = item({ id: 'lait', name: 'Lait', quantity: 1 })
const LICORNE = item({ id: 'licorne', name: 'Licorne' })

// Dimanche 29 novembre 2026, 8 h – 10 h, et lundi 30.
const SUNDAY: MmSlot = { id: 'dim', from: Date.UTC(2026, 10, 29, 7), to: Date.UTC(2026, 10, 29, 9), orderUntil: Date.UTC(2026, 10, 28, 20) }
const MONDAY: MmSlot = { id: 'lun', from: SUNDAY.from + 86_400_000, to: SUNDAY.to + 86_400_000, orderUntil: SUNDAY.orderUntil + 86_400_000 }

const sachet = product('sachet-farine', { name: 'Farine T55 1 kg' })
const brique = product('brique', { name: 'Lait entier 1 l', itemDefinition: { type: 'piece' } })
const bouteille = product('bouteille', { name: 'Lait bouteille', itemDefinition: { type: 'piece' }, origin: 'Belgique' })

/** Catalogue : la recherche et le détail renvoient ces produits. */
function withCatalog(api: FakeApi, catalog: Record<string, MmProduct[]>) {
  const bySlug = new Map(
    Object.values(catalog)
      .flat()
      .map((p) => [p.slug!, p]),
  )
  api.monmarche.search.mockImplementation(async (q: string) => (catalog[q] ?? []).map((p) => ({ slug: p.slug!, name: p.name })))
  api.monmarche.products.mockImplementation(async (slugs: string[]) => slugs.map((s) => bySlug.get(s) ?? null))
}

let setLiveItems: (items: ShoppingItem[]) => void = () => {}

/** La page passe la liste à jour à chaque rendu : ici, `setLiveItems` la change pendant que le dialogue est ouvert. */
function Live(props: ComponentProps<typeof MonMarcheDialog>) {
  const [items, setItems] = useState(props.items)
  useEffect(() => {
    setLiveItems = setItems
  }, [])
  return <MonMarcheDialog {...props} items={items} />
}

function setup(items: ShoppingItem[] = [FARINE, LAIT, LICORNE], api = fakeApi()) {
  api.monmarche.slots.mockResolvedValue([SUNDAY, MONDAY])
  withCatalog(api, { Farine: [sachet], Lait: [brique, bouteille] })
  const onOpenChange = vi.fn()
  const onAdded = vi.fn()
  const user = setupUser()
  renderWithApp(<Live open onOpenChange={onOpenChange} items={items} onAdded={onAdded} />, { api })
  return { api, user, onOpenChange, onAdded, dialog: () => screen.getByRole('dialog', { name: 'Remplir mon panier Mon Marché' }) }
}

async function signIn(user: ReturnType<typeof setupUser>, password = 'secret') {
  await user.type(screen.getByLabelText('E-mail Mon Marché'), 'lucile@example.test')
  await user.type(screen.getByLabelText('Mot de passe Mon Marché'), password)
  await user.click(screen.getByRole('button', { name: 'Voir les créneaux' }))
}

async function toReview(user: ReturnType<typeof setupUser>) {
  await signIn(user)
  await user.click(await screen.findByRole('button', { name: /dim\. 29 nov\./ }))
  return screen.findByRole('list', { name: 'Produits à vérifier' })
}

beforeEach(() => localStorage.clear())

describe('MonMarcheDialog', () => {
  it('demande les identifiants à chaque fois, sans rien enregistrer', async () => {
    const { user } = setup()
    expect(screen.getByText('Demandé à chaque envoi, jamais enregistré.')).toBeInTheDocument()
    expect(screen.getByLabelText('Mot de passe Mon Marché')).toHaveAttribute('type', 'password')
    expect(screen.getByLabelText('Mot de passe Mon Marché')).toHaveAttribute('autocomplete', 'current-password')
    expect(screen.getByText(/3 articles non cochés\. Aucune commande ni paiement/)).toBeInTheDocument()
    await signIn(user)
    await screen.findByRole('button', { name: /dim\. 29 nov\./ })
    expect(JSON.stringify({ ...localStorage })).not.toContain('secret')
  })

  it('affiche le refus des identifiants', async () => {
    const { api, user } = setup()
    api.monmarche.slots.mockRejectedValue(new AppError('E-mail ou mot de passe Mon Marché refusé.', 'monmarche-422'))
    await signIn(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('E-mail ou mot de passe Mon Marché refusé.')
    expect(screen.getByRole('button', { name: 'Voir les créneaux' })).toBeEnabled()
  })

  it('n’envoie rien sans créneau libre', async () => {
    const { api, user, onOpenChange } = setup()
    api.monmarche.slots.mockResolvedValue([])
    await signIn(user)
    expect(await screen.findByText('Aucun créneau libre pour le moment : rien n’a été envoyé.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Fermer' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(api.monmarche.fill).not.toHaveBeenCalled()
  })

  it('met en avant le créneau du dernier envoi', async () => {
    localStorage.setItem('monmarche:slotHabit', slotHabit(MONDAY))
    const { user } = setup()
    await signIn(user)
    const buttons = await screen.findAllByRole('button', { name: /nov\./ })
    expect(buttons[0]).toHaveTextContent('lun. 30 nov.')
    expect(buttons[0]).toHaveTextContent('Comme la dernière fois')
  })

  it('ne montre à la revue que les lignes à décider, puis envoie et résume', async () => {
    const { api, user, onAdded } = setup([FARINE, LAIT, LICORNE, item({ id: 'pates', name: 'Pâtes', quantity: 500, unit: 'g' })])
    const pates = product('pates-mm', { name: 'Penne 500 g', itemDefinition: { type: 'pieceWeight', weight: { value: 0.5, unit: 'kg' } } })
    api.monmarche.memorized.mockResolvedValue([
      { product_key: 'pate', mm_product_id: 'pates-mm', mm_slug: 'pates-mm-slug', mm_label: 'Penne 500 g' },
    ])
    withCatalog(api, { Farine: [sachet], Lait: [brique, bouteille], Pâtes: [pates] })
    api.monmarche.usual.mockResolvedValue([bouteille])
    api.monmarche.fill.mockResolvedValue({
      results: [
        { id: 'sachet-farine', status: 'added' },
        { id: 'bouteille', status: 'unavailable' },
        { id: 'pates-mm', status: 'added' },
      ],
      interrupted: null,
      cart: { net: 1234, shipping: 599, minOrderAmountReached: false },
    })
    const review = await toReview(user)

    // Pâtes : mémorisées et disponibles → pas dans la revue, mais modifiables dans « produits habituels ».
    expect(within(review).queryByText('Pâtes')).not.toBeInTheDocument()
    expect(screen.getByText('1 produit habituel')).toBeInTheDocument()
    expect(within(review).getByText('Introuvable')).toBeInTheDocument()
    expect(within(review).getByText('Aucun produit trouvé : pas envoyé.')).toBeInTheDocument()
    // Lait : à origine différente, la brique française passe avant la bouteille habituelle belge.
    expect(screen.getByRole('group', { name: 'Produit pour Lait' })).toHaveTextContent('Lait entier 1 l')
    await user.click(screen.getByRole('button', { name: 'Alternatives (1) pour Lait' }))
    await user.click(screen.getByRole('button', { name: 'Choisir « Lait bouteille » pour Lait' }))
    expect(screen.getByRole('group', { name: 'Produit pour Lait' })).toHaveTextContent('Lait bouteille')
    expect(screen.queryByRole('list', { name: 'Alternatives pour Lait' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Alternatives (1) pour Lait' }))
    expect(screen.getByRole('list', { name: 'Alternatives pour Lait' })).toHaveTextContent('Lait entier 1 l')

    await user.click(screen.getByRole('button', { name: 'Envoyer 3 articles' }))
    expect(await screen.findByText('2 produits ajoutés au panier.')).toBeInTheDocument()
    // Seuls les articles vraiment ajoutés sont cochés : ni le lait indisponible, ni la licorne introuvable.
    expect(onAdded).toHaveBeenCalledWith(['farine', 'pates'])
    expect(screen.queryByRole('button', { name: 'Relancer l’envoi' })).not.toBeInTheDocument()
    expect(api.monmarche.fill).toHaveBeenCalledWith({ email: 'lucile@example.test', password: 'secret' }, 'dim', [
      { id: 'sachet-farine', quantity: 1 },
      { id: 'bouteille', quantity: 1 },
      { id: 'pates-mm', quantity: 1 },
    ])
    expect(api.monmarche.memorize).toHaveBeenCalledWith([
      { product_key: 'farine', mm_product_id: 'sachet-farine', mm_slug: 'sachet-farine-slug', mm_label: 'Farine T55 1 kg' },
      { product_key: 'lait', mm_product_id: 'bouteille', mm_slug: 'bouteille-slug', mm_label: 'Lait bouteille' },
    ])
    expect(screen.getByText(/Valable jusqu’à samedi 28 novembre à 21:00, non garanti/)).toBeInTheDocument()
    expect(screen.getByText('Total estimé : 12,34 €')).toBeInTheDocument()
    const notAdded = screen.getByRole('region', { name: 'Non ajoutés' })
    expect(notAdded).toHaveTextContent('Licorne : introuvable')
    expect(notAdded).toHaveTextContent('Lait : indisponible sur ce créneau')
    expect(screen.getByRole('region', { name: 'Quantités ajustées' })).toHaveTextContent('1 × Farine T55 1 kg (arrondi au conditionnement)')
    expect(screen.getByRole('link', { name: /Ouvrir mon panier sur Mon Marché/ })).toHaveAttribute('href', MON_MARCHE_CART_URL)
    expect(localStorage.getItem('monmarche:slotHabit')).toBe(slotHabit(SUNDAY))
  })

  it('écarte un article, retient ou non un choix, et signale un départage impossible', async () => {
    const { api, user } = setup([FARINE, LAIT])
    const autreLait = product('autre-lait', { name: 'Lait 2', itemDefinition: { type: 'piece' } })
    withCatalog(api, { Farine: [sachet], Lait: [brique, autreLait] })
    api.monmarche.pick.mockRejectedValue(new AppError('Budget IA du mois atteint.', 'monmarche-402'))
    await toReview(user)
    expect(screen.getByText('Le départage automatique n’a pas pu se faire : vérifie les propositions.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Ne pas envoyer Farine' }))
    expect(screen.getAllByRole('checkbox', { name: 'Toujours prendre ce produit' })).toHaveLength(1)
    await user.click(screen.getByRole('checkbox', { name: 'Toujours prendre ce produit' }))
    await user.click(screen.getByRole('button', { name: 'Envoyer 1 article' }))
    await screen.findByText('0 produit ajouté au panier.')
    expect(api.monmarche.memorize).toHaveBeenCalledWith([])
    expect(screen.getByRole('region', { name: 'Non ajoutés' })).toHaveTextContent('Farine : écarté')
  })

  it('désactive l’envoi quand plus rien ne part', async () => {
    const { user } = setup([FARINE])
    await toReview(user)
    await user.click(screen.getByRole('button', { name: 'Ne pas envoyer Farine' }))
    expect(screen.getByRole('button', { name: 'Rien à envoyer' })).toBeDisabled()
  })

  it('change un produit habituel et le mémorise', async () => {
    const { api, user } = setup([FARINE])
    const bio = product('farine-bio', { name: 'Farine bio' })
    api.monmarche.memorized.mockResolvedValue([
      { product_key: 'farine', mm_product_id: 'sachet-farine', mm_slug: 'sachet-farine-slug', mm_label: 'Farine T55 1 kg' },
    ])
    withCatalog(api, { Farine: [sachet, bio] })
    await signIn(user)
    await user.click(await screen.findByRole('button', { name: /dim\. 29 nov\./ }))
    expect(await screen.findByText('Tous les produits sont déjà connus et disponibles.')).toBeInTheDocument()
    await user.click(screen.getByText('1 produit habituel'))
    await user.click(screen.getByRole('button', { name: 'Alternatives pour Farine' }))
    const alternatives = await screen.findByRole('list', { name: 'Alternatives pour Farine' })
    expect(alternatives).toHaveTextContent('Farine bio')
    expect(api.monmarche.search).toHaveBeenCalledWith('Farine')
    await user.click(within(alternatives).getByRole('button', { name: 'Choisir « Farine bio » pour Farine' }))
    expect(screen.getByRole('group', { name: 'Produit pour Farine' })).toHaveTextContent('Farine bio')
    expect(screen.getByRole('button', { name: 'Alternatives (1) pour Farine' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Envoyer 1 article' }))
    await waitFor(() =>
      expect(api.monmarche.memorize).toHaveBeenCalledWith([
        { product_key: 'farine', mm_product_id: 'farine-bio', mm_slug: 'farine-bio-slug', mm_label: 'Farine bio' },
      ]),
    )
  })

  it('montre 3 alternatives au plus, le reste dans « Autres produits », et toutes les infos du produit', async () => {
    const { api, user } = setup([item({ id: 'citron', name: 'Citron', quantity: 3 })])
    const citrons = Array.from({ length: 6 }, (_, i) => product(`c${i}`, { name: `Citron ${i}`, itemPrice: 100 + i, itemDefinition: { type: 'piece' } }))
    citrons[0] = {
      ...citrons[0],
      producer: 'Biofrais',
      bio: true,
      labelRouge: true,
      antiGaspi: true,
      image: 'https://img.test/c0.jpg',
      availableQuantity: 2,
    }
    withCatalog(api, { Citron: citrons })
    api.monmarche.search.mockImplementation(async () =>
      citrons.map((p) => ({ slug: p.slug!, name: p.name, bio: p.bio, labelRouge: p.labelRouge, antiGaspi: p.antiGaspi, producer: p.producer, image: p.image })),
    )
    await toReview(user)

    const shown = screen.getByRole('group', { name: 'Produit pour Citron' })
    expect(shown).toHaveTextContent('Citron 0')
    for (const text of ['Bio', 'Label rouge', 'Anti-gaspi', 'France · Biofrais', '= 3,00 €', 'Plus que 2 en stock']) {
      expect(shown).toHaveTextContent(text)
    }
    expect(shown.querySelector('img')).toHaveAttribute('src', 'https://img.test/c0.jpg')

    await user.click(screen.getByRole('button', { name: 'Alternatives (5) pour Citron' }))
    expect(within(screen.getByRole('list', { name: 'Alternatives pour Citron' })).getAllByRole('listitem')).toHaveLength(3)
    expect(screen.queryByRole('list', { name: 'Autres produits pour Citron' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Autres produits (2)' }))
    const more = screen.getByRole('list', { name: 'Autres produits pour Citron' })
    expect(more).toHaveTextContent('Citron 4')
    await user.click(within(more).getByRole('button', { name: 'Choisir « Citron 5 » pour Citron' }))

    expect(screen.getByRole('group', { name: 'Produit pour Citron' })).toHaveTextContent('Citron 5')
    await user.click(screen.getByRole('button', { name: 'Alternatives (5) pour Citron' }))
    const alternatives = within(screen.getByRole('list', { name: 'Alternatives pour Citron' })).getAllByRole('listitem')
    expect(alternatives.map((li) => li.querySelector('p')?.textContent)).toEqual(['Citron 0', 'Citron 1', 'Citron 2'])
  })

  it('règle la quantité avec − et +, bornée à 1 et au stock ; changer de produit la remet au calcul', async () => {
    const { api, user } = setup([LAIT])
    withCatalog(api, { Lait: [{ ...brique, availableQuantity: 3 }, bouteille] })
    await toReview(user)
    const minus = screen.getByRole('button', { name: 'Une unité de moins pour Lait' })
    const plus = screen.getByRole('button', { name: 'Une unité de plus pour Lait' })
    expect(minus).toBeDisabled()
    await user.click(plus)
    await user.click(plus)
    expect(screen.getByLabelText('3 unités pour Lait')).toBeInTheDocument()
    expect(plus).toBeDisabled()
    await user.click(minus)
    expect(screen.getByRole('group', { name: 'Produit pour Lait' })).toHaveTextContent('= 6,00 €')

    api.monmarche.fill.mockResolvedValue({ results: [{ id: 'brique', status: 'added' }], interrupted: null, cart: null })
    await user.click(screen.getByRole('button', { name: 'Alternatives (1) pour Lait' }))
    await user.click(screen.getByRole('button', { name: 'Choisir « Lait bouteille » pour Lait' }))
    expect(screen.getByLabelText('1 unité pour Lait')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Alternatives (1) pour Lait' }))
    await user.click(screen.getByRole('button', { name: 'Choisir « Lait entier 1 l » pour Lait' }))
    await user.click(screen.getByRole('button', { name: 'Une unité de plus pour Lait' }))
    await user.click(screen.getByRole('button', { name: 'Envoyer 1 article' }))
    await waitFor(() =>
      expect(api.monmarche.fill).toHaveBeenCalledWith(expect.anything(), 'dim', [{ id: 'brique', quantity: 2 }]),
    )
  })

  it('montre la promo et la date de consommation', async () => {
    const { api, user } = setup([LAIT])
    withCatalog(api, {
      Lait: [{ ...brique, itemPrice: 250, promo: { originalPrice: 500, until: Date.UTC(2026, 11, 2, 22) }, consumptionDate: Date.UTC(2026, 11, 8, 21) }],
    })
    await toReview(user)
    const shown = screen.getByRole('group', { name: 'Produit pour Lait' })
    for (const text of ['Promo −50 %', '5,00 €', 'jusqu’au 2 déc.', 'À consommer jusqu’au 8 déc.']) expect(shown).toHaveTextContent(text)
    expect(shown.querySelector('s')).toHaveTextContent('5,00 €')
  })

  it('reprend un article écarté', async () => {
    const { api, user } = setup([FARINE])
    await toReview(user)
    await user.click(screen.getByRole('button', { name: 'Ne pas envoyer Farine' }))
    expect(screen.getByText('Pas envoyé.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rien à envoyer' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Envoyer Farine' }))
    expect(screen.queryByText('Pas envoyé.')).not.toBeInTheDocument()
    api.monmarche.fill.mockResolvedValue({ results: [{ id: 'sachet-farine', status: 'added' }], interrupted: null, cart: null })
    await user.click(screen.getByRole('button', { name: 'Envoyer 1 article' }))
    await screen.findByText('1 produit ajouté au panier.')
  })

  it('dit quand il n’y a aucune autre proposition pour un produit habituel', async () => {
    const { api, user } = setup([FARINE])
    api.monmarche.memorized.mockResolvedValue([
      { product_key: 'farine', mm_product_id: 'sachet-farine', mm_slug: 'sachet-farine-slug', mm_label: 'Farine T55 1 kg' },
    ])
    await signIn(user)
    await user.click(await screen.findByRole('button', { name: /dim\. 29 nov\./ }))
    await user.click(await screen.findByText('1 produit habituel'))
    await user.click(screen.getByRole('button', { name: 'Alternatives pour Farine' }))
    expect(await screen.findByText('Aucune autre proposition disponible.')).toBeInTheDocument()
  })

  it('n’ajoute rien si le créneau a été pris entre-temps : retour aux créneaux', async () => {
    const { api, user } = setup([FARINE])
    api.monmarche.fill.mockRejectedValue(new AppError('Ce créneau n’est plus disponible : choisis-en un autre.', 'monmarche-409'))
    await toReview(user)
    api.monmarche.slots.mockResolvedValue([MONDAY])
    await user.click(screen.getByRole('button', { name: 'Envoyer 1 article' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Ce créneau n’est plus disponible')
    expect(await screen.findByRole('button', { name: /lun\. 30 nov\./ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /dim\. 29 nov\./ })).not.toBeInTheDocument()
  })

  it('redemande le mot de passe si la session Mon Marché a expiré', async () => {
    const { api, user } = setup([FARINE])
    api.monmarche.fill.mockRejectedValue(new AppError('La session Mon Marché a expiré : reconnecte-toi.', 'monmarche-422'))
    await toReview(user)
    await user.click(screen.getByRole('button', { name: 'Envoyer 1 article' }))
    expect(await screen.findByLabelText('Mot de passe Mon Marché')).toHaveValue('')
    expect(screen.getByLabelText('E-mail Mon Marché')).toHaveValue('lucile@example.test')
  })

  it('revient à la revue sur une autre erreur, et signale un choix non mémorisé', async () => {
    const { api, user } = setup([FARINE])
    api.monmarche.fill.mockRejectedValueOnce(new AppError('Mon Marché ne répond pas comme prévu.', 'monmarche-502'))
    await toReview(user)
    await user.click(screen.getByRole('button', { name: 'Envoyer 1 article' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Mon Marché ne répond pas comme prévu.')
    api.monmarche.memorize.mockRejectedValue(new AppError('x'))
    await user.click(screen.getByRole('button', { name: 'Envoyer 1 article' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Les choix de produits n’ont pas pu être mémorisés.')
    expect(screen.getByText(/0 produit ajouté au panier/)).toBeInTheDocument()
  })

  it('session expirée en cours d’envoi : coche ce qui est passé, redemande le mot de passe, puis reprend', async () => {
    const { api, user, onAdded } = setup([FARINE, LAIT])
    api.monmarche.fill
      .mockResolvedValueOnce({
        results: [
          { id: 'sachet-farine', status: 'added' },
          { id: 'brique', status: 'not_sent' },
        ],
        interrupted: 'session',
        cart: null,
      })
      .mockResolvedValueOnce({
        results: [
          { id: 'sachet-farine', status: 'added' },
          { id: 'brique', status: 'added' },
        ],
        interrupted: null,
        cart: null,
      })
    await toReview(user)
    await user.click(screen.getByRole('button', { name: 'Envoyer 2 articles' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Session Mon Marché expirée : retape ton mot de passe pour finir l’envoi.')
    expect(onAdded).toHaveBeenCalledWith(['farine'])
    const password = screen.getByLabelText('Mot de passe Mon Marché')
    expect(password).toHaveValue('')
    await user.type(password, 'nouveau')
    await user.click(screen.getByRole('button', { name: 'Reprendre l’envoi' }))
    expect(await screen.findByText('2 produits ajoutés au panier.')).toBeInTheDocument()
    // Le renvoi reprend toutes les lignes : le serveur fusionne avec le panier, rien n'est doublé.
    expect(api.monmarche.fill).toHaveBeenLastCalledWith({ email: 'lucile@example.test', password: 'nouveau' }, 'dim', [
      { id: 'sachet-farine', quantity: 1 },
      { id: 'brique', quantity: 1 },
    ])
    expect(onAdded).toHaveBeenLastCalledWith(['farine', 'lait'])
  })

  it('envoi coupé par Mon Marché : ce qui est passé est coché, « Relancer l’envoi » renvoie tout', async () => {
    const { api, user, onAdded } = setup([FARINE, LAIT])
    api.monmarche.fill.mockResolvedValue({
      results: [
        { id: 'sachet-farine', status: 'not_sent' },
        { id: 'brique', status: 'not_sent' },
      ],
      interrupted: 'upstream',
      cart: null,
    })
    await toReview(user)
    await user.click(screen.getByRole('button', { name: 'Envoyer 2 articles' }))
    expect(await screen.findByText('0 produit ajouté au panier.')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Non ajoutés' })).toHaveTextContent('Farine : pas envoyé (envoi interrompu)')
    expect(onAdded).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Relancer l’envoi' }))
    await waitFor(() => expect(api.monmarche.fill).toHaveBeenCalledTimes(2))
    expect(api.monmarche.fill.mock.calls[1]).toEqual(api.monmarche.fill.mock.calls[0])
  })

  it('part de la liste figée à l’ouverture : un article ajouté pendant l’envoi ne part pas', async () => {
    const { api, user } = setup([FARINE])
    api.monmarche.fill.mockResolvedValue({ results: [{ id: 'sachet-farine', status: 'added' }], interrupted: null, cart: null })
    await toReview(user)
    act(() => setLiveItems([FARINE, LAIT]))
    expect(screen.getByText(/1 article non coché\./)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Envoyer 1 article' }))
    await screen.findByText('1 produit ajouté au panier.')
    expect(api.monmarche.fill).toHaveBeenCalledWith(expect.anything(), 'dim', [{ id: 'sachet-farine', quantity: 1 }])
  })

  it('revient à la connexion si la recherche échoue', async () => {
    const { api, user } = setup([FARINE])
    api.monmarche.memorized.mockRejectedValue(new AppError('Les produits mémorisés n’ont pas pu être lus.'))
    await signIn(user)
    await user.click(await screen.findByRole('button', { name: /dim\. 29 nov\./ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Les produits mémorisés n’ont pas pu être lus.')
    expect(screen.getByRole('button', { name: 'Voir les créneaux' })).toBeInTheDocument()
  })

  it('oublie les identifiants à la fermeture', async () => {
    const { user, onOpenChange } = setup([FARINE])
    await user.type(screen.getByLabelText('Mot de passe Mon Marché'), 'secret')
    await user.keyboard('{Escape}')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
