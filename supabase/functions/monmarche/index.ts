// Edge Function Supabase : client Mon Marché (créneaux, recherche, détail produit, panier). Identifiants Mon Marché reçus
// à chaque appel, jamais stockés ni journalisés. Secret facultatif : MONMARCHE_CONSTRUCTOR_KEY (clé de la recherche).

import { createSignedInCheck } from '../_shared/auth.ts'
import { DEFAULT_CONSTRUCTOR_KEY } from './client.ts'
import { createHandler } from './handler.ts'

const constructorKey = { current: Deno.env.get('MONMARCHE_CONSTRUCTOR_KEY') || DEFAULT_CONSTRUCTOR_KEY }

Deno.serve(
  createHandler({
    fetch,
    constructorKey,
    log: (message, data) => console.log(JSON.stringify({ message, ...data })),
    isSignedIn: createSignedInCheck(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!),
  }),
)
