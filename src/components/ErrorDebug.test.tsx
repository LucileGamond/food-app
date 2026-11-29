import { act, render, screen } from '@testing-library/react'
import { setupUser } from '@/test/user'
import { forgetAllDetails, rememberDetails, setDebugMode } from '@/lib/debugMode'
import { ErrorDebug } from './ErrorDebug'
import { LoadError } from './LoadError'

const MESSAGE = 'Le service d’analyse est mal configuré.'
const DETAILS = { status: 500, code: 'MISCONFIGURED', message: MESSAGE, fn: 'suggest-meals', detail: 'Anthropic 401 : authentication_error' }

afterEach(() => {
  setDebugMode(false)
  forgetAllDetails()
})

describe('ErrorDebug', () => {
  it('mode inactif : rien, même avec un détail connu', () => {
    rememberDetails(MESSAGE, DETAILS)
    render(<LoadError message={MESSAGE} onRetry={() => {}} />)
    expect(screen.getByRole('alert')).toHaveTextContent(MESSAGE)
    expect(screen.queryByRole('button', { name: 'Détail technique' })).not.toBeInTheDocument()
  })

  it('mode actif : le chevron déplie et replie l’erreur technique', async () => {
    const user = setupUser()
    rememberDetails(MESSAGE, DETAILS)
    setDebugMode(true)
    render(<LoadError message={MESSAGE} onRetry={() => {}} />)
    const toggle = screen.getByRole('button', { name: 'Détail technique' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!
    expect(panel).not.toBeVisible()

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(panel).toBeVisible()
    expect(panel).toHaveTextContent('HTTP : 500')
    expect(panel).toHaveTextContent('Code : MISCONFIGURED')
    expect(panel).toHaveTextContent('Fonction : suggest-meals')
    expect(panel).toHaveTextContent(`Message : ${MESSAGE}`)
    expect(panel).toHaveTextContent('Détail : Anthropic 401 : authentication_error')

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })

  it('n’affiche que les champs connus', async () => {
    const user = setupUser()
    setDebugMode(true)
    render(<ErrorDebug details={{ code: '42501' }} />)
    await user.click(screen.getByRole('button', { name: 'Détail technique' }))
    expect(screen.getByText('Code :')).toBeInTheDocument()
    expect(screen.queryByText('HTTP :')).not.toBeInTheDocument()
    expect(screen.queryByText('Fonction :')).not.toBeInTheDocument()
  })

  it('message sans détail connu : rien', () => {
    setDebugMode(true)
    render(<ErrorDebug message="Vérifie les champs en rouge" />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('apparaît quand on active le mode, page ouverte', () => {
    rememberDetails(MESSAGE, DETAILS)
    render(<ErrorDebug message={MESSAGE} />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    act(() => setDebugMode(true))
    expect(screen.getByRole('button', { name: 'Détail technique' })).toBeInTheDocument()
  })
})
