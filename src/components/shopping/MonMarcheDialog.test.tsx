import { screen, waitFor, within } from '@testing-library/react'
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

function setup(items: ShoppingItem[] = [FARINE, LAIT, LICORNE], api = fakeApi()) {
  api.monmarche.slots.mockResolvedValue([SUNDAY, MONDAY])
  withCatalog(api, { Farine: [sachet], Lait: [brique, bouteille] })
  const onOpenChange = vi.fn()
  const user = setupUser()
  renderWithApp(<MonMarcheDialog open onOpenChange={onOpenChange} items={items} />, { api })
  return { api, user, onOpenChange, dialog: () => screen.getByRole('dialog', { name: 'Remplir mon panier Mon Marché' }) }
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
    const { api, user } = setup([FARINE, LAIT, LICORNE, item({ id: 'pates', name: 'Pâtes', quantity: 500, unit: 'g' })])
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
    expect(screen.getByLabelText('Produit pour Lait')).toHaveValue('brique')
    await user.selectOptions(screen.getByLabelText('Produit pour Lait'), 'bouteille')

    await user.click(screen.getByRole('button', { name: 'Envoyer 3 articles' }))
    expect(await screen.findByText('2 produits ajoutés au panier.')).toBeInTheDocument()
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

    await user.selectOptions(screen.getByLabelText('Produit pour Farine'), '')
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
    await user.selectOptions(screen.getByLabelText('Produit pour Farine'), '')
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
    await user.click(screen.getByRole('button', { name: 'Changer le produit de Farine' }))
    await waitFor(() => expect(screen.getByRole('option', { name: 'Farine bio (France)' })).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Changer le produit de Farine' })).not.toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Farine'), 'farine-bio')
    await user.click(screen.getByRole('button', { name: 'Envoyer 1 article' }))
    await waitFor(() =>
      expect(api.monmarche.memorize).toHaveBeenCalledWith([
        { product_key: 'farine', mm_product_id: 'farine-bio', mm_slug: 'farine-bio-slug', mm_label: 'Farine bio' },
      ]),
    )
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
