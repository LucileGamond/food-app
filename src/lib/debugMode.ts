// Mode debug, réglé sur chaque appareil : sous chaque message d'erreur, un chevron déplie l'erreur technique.
//
// Les messages arrivent à l'écran sous forme de texte (`errorMessage(e)`, toasts, états des pages) : le détail de chaque
// erreur est donc retenu ici, par message, quand l'erreur est créée, et retrouvé au moment de l'afficher.

import { useSyncExternalStore } from 'react'

/** Erreur technique : statut HTTP, code (Edge Function ou Postgres), message brut, fonction appelée, détail du serveur. */
export interface ErrorDetails {
  status?: number
  code?: string
  message?: string
  fn?: string
  detail?: string
}

const STORAGE_KEY = 'food-app:debug'
const listeners = new Set<() => void>()

export function isDebugMode(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function setDebugMode(on: boolean): void {
  try {
    if (on) localStorage.setItem(STORAGE_KEY, '1')
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Stockage bloqué (navigation privée) : le réglage ne tient pas, rien d'autre ne change.
  }
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useDebugMode(): boolean {
  return useSyncExternalStore(subscribe, isDebugMode, () => false)
}

const MAX_REMEMBERED = 50
const remembered = new Map<string, ErrorDetails>()

/** Retient le détail d'une erreur sous son message ; le plus récent l'emporte, et une erreur sans détail efface l'ancien. */
export function rememberDetails(message: string, details: ErrorDetails | undefined): void {
  remembered.delete(message)
  if (!details || !Object.values(details).some((value) => value !== undefined && value !== '')) return
  remembered.set(message, details)
  if (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value!)
}

export function detailsFor(message: unknown): ErrorDetails | undefined {
  return typeof message === 'string' ? remembered.get(message) : undefined
}

export function forgetAllDetails(): void {
  remembered.clear()
}
