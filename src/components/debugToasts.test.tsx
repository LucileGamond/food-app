import { render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import type { toast } from 'sonner'
import { forgetAllDetails, rememberDetails, setDebugMode } from '@/lib/debugMode'
import { installDebugToasts } from './debugToasts'

const MESSAGE = 'La planification a échoué.'

function fakeToast() {
  const error = vi.fn((..._args: unknown[]) => 1)
  return { target: { error } as unknown as typeof toast, error }
}

afterEach(() => {
  setDebugMode(false)
  forgetAllDetails()
})

describe('installDebugToasts', () => {
  it('mode inactif : le toast part tel quel', () => {
    const { target, error } = fakeToast()
    installDebugToasts(target)
    rememberDetails(MESSAGE, { status: 500 })
    target.error(MESSAGE, { id: 'a' })
    expect(error).toHaveBeenCalledWith(MESSAGE, { id: 'a' })
  })

  it('mode actif, détail inconnu : le toast part tel quel', () => {
    const { target, error } = fakeToast()
    installDebugToasts(target)
    setDebugMode(true)
    target.error('Vérifie les champs en rouge')
    expect(error).toHaveBeenCalledWith('Vérifie les champs en rouge', undefined)
  })

  it('mode actif, détail connu : chevron sous la description, toast gardé jusqu’à sa fermeture', () => {
    const { target, error } = fakeToast()
    installDebugToasts(target)
    installDebugToasts(target)
    setDebugMode(true)
    rememberDetails(MESSAGE, { status: 500, fn: 'plan-week' })
    target.error(MESSAGE, { description: 'Avant', id: 'b' })
    target.error(MESSAGE, { description: () => 'Calculée' })
    target.error(MESSAGE)
    expect(error).toHaveBeenCalledTimes(3)
    const [, data] = error.mock.calls[0] as [string, { duration: number; id: string; description: ReactElement }]
    expect(data).toMatchObject({ duration: Infinity, id: 'b' })
    render(data.description)
    expect(screen.getByText('Avant')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Détail technique' })).toHaveAttribute('aria-expanded', 'false')
    const [, computed] = error.mock.calls[1] as [string, { description: ReactElement }]
    render(computed.description)
    expect(screen.getByText('Calculée')).toBeInTheDocument()
  })
})
