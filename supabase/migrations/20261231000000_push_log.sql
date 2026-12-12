-- Notifications fiables : journal des envois, notification de test, rappel rendu si aucun appareil ne l'a reçu.
--
--   push_log                      un envoi par appareil et par notification (résultat final, après les nouveaux essais)
--   send_test_notification()      la personne connectée demande une notification de test sur ses appareils
--   release_reminder(profil, type) notify-shopping rend un rappel réservé quand tous les envois ont échoué :
--                                  il repart au passage suivant de sa tâche planifiée

create table public.push_log (
  id bigint generated always as identity primary key,
  profile_id uuid not null references public.profiles on delete cascade,
  kind text not null,
  result text not null check (result in ('sent', 'gone', 'failed')),
  detail text,
  created_at timestamptz not null default now()
);
create index push_log_profile_idx on public.push_log (profile_id, created_at desc);

-- Écrit par la fonction serveur (clé de service) ; chacun lit les envois vers ses appareils.
alter table public.push_log enable row level security;
create policy "mes envois" on public.push_log for select to authenticated using (profile_id = auth.uid());
revoke all on public.push_log from anon, authenticated;
grant select on public.push_log to authenticated;

select cron.schedule('purge-push-log', '40 3 * * *', $cron$ delete from public.push_log where created_at < now() - interval '30 days' $cron$);

-- Même chemin que les vraies notifications (pg_net → notify-shopping → service de notification), pour le vérifier
-- de bout en bout. Faux sans l'adresse et le secret de la fonction dans le Vault (local, CI).
create function public.send_test_notification()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  if auth.uid() is null then
    raise exception 'Connexion requise' using errcode = '42501';
  end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'notify_shopping_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'notify_shopping_secret';
  if v_url is null or v_secret is null then
    return false;
  end if;
  perform net.http_post(
    url := v_url,
    headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret', v_secret),
    body := jsonb_build_object('job', 'test', 'profile_id', auth.uid()),
    timeout_milliseconds := 30000
  );
  return true;
end;
$$;

revoke execute on function public.send_test_notification from public, anon;
grant execute on function public.send_test_notification to authenticated;

create function public.release_reminder(p_profile_id uuid, p_kind text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.user_settings
  set hydration_reminded_at = case when p_kind = 'hydration' then null else hydration_reminded_at end,
    plants_reminded_on = case when p_kind = 'plants' then null else plants_reminded_on end,
    agenda_reminded_on = case when p_kind = 'agenda' then null else agenda_reminded_on end,
    meals_reminded_on = case when p_kind = 'meals' then null else meals_reminded_on end
  where profile_id = p_profile_id;
$$;

revoke execute on function public.release_reminder from public, anon, authenticated;
grant execute on function public.release_reminder to service_role;
