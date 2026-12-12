// Edge Function Supabase : client Mon Marché (créneaux, recherche, détail produit, panier). Identifiants Mon Marché reçus
// à chaque appel, jamais stockés ni journalisés. Secrets : ANTHROPIC_API_KEY (départage des produits à égalité, Haiku),
// MONMARCHE_CONSTRUCTOR_KEY (facultatif, clé de la recherche).

import { createSignedInCheck } from '../_shared/auth.ts'
import { createBudgetCheck } from '../_shared/budget.ts'
import { createUsageRecorder } from '../_shared/usage.ts'
import { DEFAULT_CONSTRUCTOR_KEY } from './client.ts'
import { createHandler } from './handler.ts'

const constructorKey = { current: Deno.env.get('MONMARCHE_CONSTRUCTOR_KEY') || DEFAULT_CONSTRUCTOR_KEY }

Deno.serve(
  createHandler({
    fetch,
    constructorKey,
    log: (message, data) => console.log(JSON.stringify({ message, ...data })),
    isSignedIn: createSignedInCheck(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!),
    apiKey: Deno.env.get('ANTHROPIC_API_KEY'),
    recordUsage: createUsageRecorder(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), 'monmarche'),
    checkBudget: createBudgetCheck(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')),
  }),
)
