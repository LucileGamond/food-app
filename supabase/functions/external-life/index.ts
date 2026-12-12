// Edge Function Supabase : API d'un assistant externe — voir handler.ts pour les routes.
// Secrets : EXTERNAL_KEY (secret partagé, en-tête x-external-key), EXTERNAL_PROFILE_ID (profil dont il lit et note les données),
// EXTERNAL_WRITE (« true » pour autoriser les écritures ; sinon lecture seule).

import { createHandler } from './handler.ts'

Deno.serve(
  createHandler({
    externalKey: Deno.env.get('EXTERNAL_KEY') || undefined,
    profileId: Deno.env.get('EXTERNAL_PROFILE_ID') || undefined,
    allowWrites: Deno.env.get('EXTERNAL_WRITE') === 'true',
    supabaseUrl: Deno.env.get('SUPABASE_URL')!,
    serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    fetch,
    log: (message, data) => console.log(JSON.stringify({ message, ...data })),
  }),
)
