import { createApi } from '@/api'
import { ERIC, anonClient, resetData, signedInApi } from './helpers'

beforeEach(async () => {
  await resetData()
})

const farine = { product_key: 'farine', mm_product_id: 'p1', mm_slug: 'farine-t55', mm_label: 'Farine T55 1 kg' }

describe('produits Mon Marché mémorisés', () => {
  it('sont partagés par le foyer ; un choix remplace le précédent', async () => {
    const { api } = await signedInApi()
    expect(await api.monmarche.memorized([])).toEqual([])
    await api.monmarche.memorize([])
    await api.monmarche.memorize([farine, { product_key: 'lait', mm_product_id: 'p2', mm_slug: 'lait', mm_label: 'Lait' }])

    const eric = (await signedInApi(ERIC.email)).api
    expect(await eric.monmarche.memorized(['farine', 'inconnu'])).toEqual([farine])
    await eric.monmarche.memorize([{ ...farine, mm_product_id: 'p9', mm_label: 'Farine bio' }])
    expect(await api.monmarche.memorized(['farine'])).toEqual([{ ...farine, mm_product_id: 'p9', mm_label: 'Farine bio' }])
  })

  it('refuse les choix invalides et les visiteurs non connectés', async () => {
    const { api } = await signedInApi()
    await expect(api.monmarche.memorize([{ ...farine, mm_slug: '' }])).rejects.toThrow('Certaines valeurs sont invalides.')
    const anon = createApi(anonClient())
    await expect(anon.monmarche.memorized(['farine'])).rejects.toThrow()
    await expect(anon.monmarche.memorize([farine])).rejects.toThrow()
  })
})
