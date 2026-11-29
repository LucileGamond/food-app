import type { Page } from '@playwright/test'
import { axeFor } from './support/a11y'
import { expect, login, test } from './fixtures'

async function expectNoA11yViolations(page: Page) {
  const results = await (await axeFor(page)).exclude('[data-sonner-toaster]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}

async function addItem(page: Page, name: string, quantity?: string, unit?: string) {
  await page.getByLabel('Nom de l’article').fill(name)
  if (quantity) await page.getByLabel('Quantité').fill(quantity)
  if (unit) await page.getByLabel('Unité').selectOption(unit)
  await page.getByRole('button', { name: "Ajouter l'article" }).click()
}

// Dimanche 29 novembre 2026, 8 h – 10 h (Paris), commande jusqu'à la veille 21 h.
const SLOT = { id: 'dim', from: Date.UTC(2026, 10, 29, 7), to: Date.UTC(2026, 10, 29, 9), orderUntil: Date.UTC(2026, 10, 28, 20) }

const PRODUCTS: Record<string, object> = {
  'farine-t55': {
    id: 'p-farine',
    slug: 'farine-t55',
    name: 'Farine T55 1 kg',
    origin: 'France',
    enabled: true,
    itemPrice: 189,
    weightPrice: { weight: 1, unitPrice: 189, unit: 'kg' },
    itemDefinition: { type: 'pieceWeight', weight: { value: 1, unit: 'kg' } },
  },
  'farine-bio': {
    id: 'p-farine-bio',
    slug: 'farine-bio',
    name: 'Farine T65 BIO 1 kg',
    origin: 'France',
    enabled: true,
    itemPrice: 329,
    weightPrice: { weight: 1, unitPrice: 329, unit: 'kg' },
    itemDefinition: { type: 'pieceWeight', weight: { value: 1, unit: 'kg' } },
  },
  'lait-entier': { id: 'p-lait', slug: 'lait-entier', name: 'Lait entier 1 l', origin: 'France', enabled: true, itemPrice: 129, itemDefinition: { type: 'piece' } },
}

/** Mon Marché simulé : la fonction monmarche répond selon l'action, sans jamais joindre le vrai site. */
async function mockMonMarche(page: Page) {
  const sent: unknown[] = []
  await page.route('**/functions/v1/monmarche', async (route) => {
    const body = route.request().postDataJSON() as { action: string; query?: string; slugs?: string[]; password?: string; lines?: unknown }
    switch (body.action) {
      case 'slots':
        return route.fulfill({ json: { slots: body.password === 'secret' ? [SLOT] : [] } })
      case 'usual':
        return route.fulfill({ json: { products: [] } })
      case 'search':
        return route.fulfill({
          json: { products: body.query === 'Farine'
                ? [
                    { slug: 'farine-t55', name: 'Farine T55' },
                    { slug: 'farine-bio', name: 'Farine T65 BIO', bio: true, producer: 'Moulin test' },
                  ] : body.query === 'Lait' ? [{ slug: 'lait-entier', name: 'Lait' }] : [] },
        })
      case 'products':
        return route.fulfill({ json: { products: (body.slugs ?? []).map((s) => PRODUCTS[s] ?? null) } })
      case 'fill':
        sent.push(body.lines)
        return route.fulfill({
          json: {
            results: [
              { id: 'p-farine', status: 'added' },
              { id: 'p-lait', status: 'unavailable' },
            ],
            interrupted: null,
            cart: { net: 189, shipping: 599, minOrderAmountReached: false },
          },
        })
      default:
        return route.fulfill({ status: 400, json: { error: 'Action inconnue.' } })
    }
  })
  return sent
}

test.beforeEach(async ({ page }) => {
  await login(page)
})

test('remplit le panier Mon Marché depuis une liste : créneau, revue, envoi, récap', async ({ page }) => {
  const sent = await mockMonMarche(page)
  await page.goto('/courses')
  await page.getByRole('button', { name: 'Nouvelle liste' }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Créer' }).click()
  await addItem(page, 'Farine', '300', 'g')
  await addItem(page, 'Lait', '2')
  await addItem(page, 'Licorne')
  await addItem(page, 'Pain')
  await page.getByRole('checkbox', { name: 'Cocher « Pain »' }).click()
  await expect(page.getByRole('region', { name: /Dans le caddie/ })).toContainText('Pain')

  await page.getByRole('button', { name: 'Remplir mon panier Mon Marché' }).click()
  const dialog = page.getByRole('dialog', { name: 'Remplir mon panier Mon Marché' })
  await expect(dialog).toContainText('3 articles non cochés')
  await expect(dialog).toContainText('Demandé à chaque envoi, jamais enregistré.')
  await dialog.getByLabel('E-mail Mon Marché').fill('lucile@example.test')
  await dialog.getByLabel('Mot de passe Mon Marché').fill('secret')
  await expectNoA11yViolations(page)
  await dialog.getByRole('button', { name: 'Voir les créneaux' }).click()

  const slot = dialog.getByRole('button', { name: /dim\. 29 nov\. · 08:00 – 10:00/ })
  await expect(slot).toBeVisible()
  await expectNoA11yViolations(page)
  await slot.click()

  const review = dialog.getByRole('list', { name: 'Produits à vérifier' })
  await expect(review).toContainText('Licorne')
  await expect(review).toContainText('Aucun produit trouvé : pas envoyé.')
  const farine = dialog.getByRole('group', { name: 'Produit pour Farine' })
  await expect(farine).toContainText('Farine T55 1 kg')
  await dialog.getByRole('button', { name: 'Alternatives (1) pour Farine' }).click()
  const alternatives = dialog.getByRole('list', { name: 'Alternatives pour Farine' })
  await expect(alternatives).toContainText('Farine T65 BIO 1 kg')
  await expect(alternatives).toContainText('Moulin test')
  await expectNoA11yViolations(page)
  await alternatives.getByRole('button', { name: 'Choisir « Farine T65 BIO 1 kg » pour Farine' }).click()
  await expect(farine).toContainText('Farine T65 BIO 1 kg')
  await dialog.getByRole('button', { name: 'Alternatives (1) pour Farine' }).click()
  await alternatives.getByRole('button', { name: 'Choisir « Farine T55 1 kg » pour Farine' }).click()
  await expect(farine).toContainText('Farine T55 1 kg')
  await expectNoA11yViolations(page)
  await dialog.getByRole('button', { name: 'Envoyer 2 articles' }).click()

  await expect(dialog.getByText('1 produit ajouté au panier.')).toBeVisible()
  await expect(dialog.getByRole('region', { name: 'Non ajoutés' })).toContainText('Licorne : introuvable')
  await expect(dialog.getByRole('region', { name: 'Non ajoutés' })).toContainText('Lait : indisponible sur ce créneau')
  await expect(dialog).toContainText('non garanti tant que la commande n’est pas validée')
  await expect(dialog).toContainText('Total estimé : 1,89 €')
  await expect(dialog).toContainText('Aucune commande ni paiement n’a été fait')
  await expectNoA11yViolations(page)
  expect(sent).toEqual([
    [
      { id: 'p-farine', quantity: 1 },
      { id: 'p-lait', quantity: 2 },
    ],
  ])
  // Le mot de passe n'est conservé nulle part dans le navigateur.
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain('secret')

  // Seule la farine, vraiment ajoutée, est cochée ; le lait indisponible et la licorne restent à acheter.
  await dialog.getByRole('button', { name: 'Fermer' }).first().click()
  const caddie = page.getByRole('region', { name: /Dans le caddie/ })
  await expect(caddie).toContainText('Farine')
  await expect(caddie).not.toContainText('Lait')
  await expect(caddie).not.toContainText('Licorne')

  // Envoi suivant : sans la farine cochée ; le lait est mémorisé pour le foyer, il ne repasse pas par la revue.
  await page.getByRole('button', { name: 'Remplir mon panier Mon Marché' }).click()
  await expect(dialog).toContainText('2 articles non cochés')
  await dialog.getByLabel('E-mail Mon Marché').fill('lucile@example.test')
  await dialog.getByLabel('Mot de passe Mon Marché').fill('secret')
  await dialog.getByRole('button', { name: 'Voir les créneaux' }).click()
  await expect(dialog.getByRole('button', { name: /dim\. 29 nov\./ })).toContainText('Comme la dernière fois')
  await dialog.getByRole('button', { name: /dim\. 29 nov\./ }).click()
  await expect(dialog.getByRole('button', { name: '1 produit habituel' })).toBeVisible()
  await expect(dialog.getByRole('list', { name: 'Produits à vérifier' })).not.toContainText('Lait')
})

test('mauvais mot de passe ou aucun créneau : rien n’est envoyé', async ({ page }) => {
  const sent = await mockMonMarche(page)
  await page.goto('/courses')
  await page.getByRole('button', { name: 'Nouvelle liste' }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Créer' }).click()
  await addItem(page, 'Farine', '300', 'g')
  await page.getByRole('button', { name: 'Remplir mon panier Mon Marché' }).click()
  const dialog = page.getByRole('dialog', { name: 'Remplir mon panier Mon Marché' })
  await dialog.getByLabel('E-mail Mon Marché').fill('lucile@example.test')
  await dialog.getByLabel('Mot de passe Mon Marché').fill('faux')
  await dialog.getByRole('button', { name: 'Voir les créneaux' }).click()
  await expect(dialog).toContainText('Aucun créneau libre pour le moment : rien n’a été envoyé.')
  expect(sent).toEqual([])
})
