import { act, renderHook } from '@testing-library/react'
import { detailsFor, forgetAllDetails, isDebugMode, rememberDetails, setDebugMode, useDebugMode } from './debugMode'

afterEach(() => {
  setDebugMode(false)
  forgetAllDetails()
  vi.restoreAllMocks()
})

describe('mode debug', () => {
  it('inactif par défaut, enregistré sur l’appareil, suivi par les composants', () => {
    const { result } = renderHook(() => useDebugMode())
    expect(result.current).toBe(false)
    act(() => setDebugMode(true))
    expect(result.current).toBe(true)
    expect(localStorage.getItem('food-app:debug')).toBe('1')
    act(() => setDebugMode(false))
    expect(result.current).toBe(false)
    expect(localStorage.getItem('food-app:debug')).toBeNull()
  })

  it('stockage bloqué : inactif, sans erreur', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    expect(() => setDebugMode(true)).not.toThrow()
    expect(isDebugMode()).toBe(false)
  })
})

describe('détails retenus par message', () => {
  it('le plus récent l’emporte ; un détail vide n’est pas retenu', () => {
    rememberDetails('Échec.', { status: 500 })
    rememberDetails('Échec.', { status: 502 })
    expect(detailsFor('Échec.')).toEqual({ status: 502 })
    rememberDetails('Vide.', { message: '', code: undefined })
    expect(detailsFor('Vide.')).toBeUndefined()
    expect(detailsFor(undefined)).toBeUndefined()
    expect(detailsFor(42)).toBeUndefined()
  })

  it('garde les 50 derniers messages', () => {
    for (let i = 0; i < 51; i++) rememberDetails(`m${i}`, { status: i })
    expect(detailsFor('m0')).toBeUndefined()
    expect(detailsFor('m1')).toEqual({ status: 1 })
    expect(detailsFor('m50')).toEqual({ status: 50 })
  })
})
