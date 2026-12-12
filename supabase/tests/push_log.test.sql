begin;
create extension if not exists pgtap with schema extensions;
select plan(15);

-- Tests indépendants des données locales (annulés en fin de transaction)
delete from public.push_log;
delete from public.user_settings;
delete from vault.secrets where name in ('notify_shopping_url', 'notify_shopping_secret');

insert into public.push_log (profile_id, kind, result, detail) values
  ('11111111-1111-1111-1111-111111111111', 'test', 'sent', null),
  ('22222222-2222-2222-2222-222222222222', 'hydration', 'failed', '503');
select throws_ok(
  $$insert into public.push_log (profile_id, kind, result) values ('11111111-1111-1111-1111-111111111111', 'test', 'perdu')$$,
  '23514', null, 'résultat inconnu refusé'
);
insert into public.user_settings (profile_id, hydration_reminded_at, plants_reminded_on, agenda_reminded_on, meals_reminded_on) values
  ('11111111-1111-1111-1111-111111111111', now(), current_date, current_date, current_date),
  ('22222222-2222-2222-2222-222222222222', now(), current_date, current_date, current_date);

set local role anon;
select throws_ok('select count(*) from public.push_log', '42501', null, 'anon ne lit pas le journal des envois');
select throws_ok('select public.send_test_notification()', '42501', null, 'anon ne demande pas de notification de test');
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select is((select array_agg(kind) from public.push_log), '{test}'::text[], 'chacun ne lit que les envois vers ses appareils');
select throws_ok(
  $$insert into public.push_log (profile_id, kind, result) values ('11111111-1111-1111-1111-111111111111', 'test', 'sent')$$,
  '42501', null, 'le journal est écrit par le serveur seulement'
);
select throws_ok('delete from public.push_log', '42501', null, 'le journal ne s’efface pas à la main');
select throws_ok(
  $$select public.release_reminder('11111111-1111-1111-1111-111111111111', 'plants')$$, '42501', null, 'rendre un rappel est réservé au serveur'
);
select is(public.send_test_notification(), false, 'sans adresse ni secret de la fonction : rien n’est envoyé');
reset role;

-- Notification de test : même chemin que les tâches planifiées (pg_net vers notify-shopping)
select vault.create_secret('http://127.0.0.1:9/notify-shopping', 'notify_shopping_url');
select vault.create_secret('secret-de-test', 'notify_shopping_secret');
set local role authenticated;
select is(public.send_test_notification(), true, 'avec l’adresse et le secret : la demande part');
reset role;
select is(
  (select convert_from(body, 'utf8')::jsonb from net.http_request_queue order by id desc limit 1),
  '{"job": "test", "profile_id": "11111111-1111-1111-1111-111111111111"}'::jsonb,
  'la demande désigne la personne connectée'
);

-- Rappel rendu : seulement celui du type et de la personne demandés
select public.release_reminder('11111111-1111-1111-1111-111111111111', 'plants');
select is(
  (select array[plants_reminded_on is null, agenda_reminded_on is null, meals_reminded_on is null, hydration_reminded_at is null]
   from public.user_settings where profile_id = '11111111-1111-1111-1111-111111111111'),
  array[true, false, false, false], 'rappel d’arrosage rendu, les autres gardés'
);
select public.release_reminder('11111111-1111-1111-1111-111111111111', 'hydration');
select public.release_reminder('11111111-1111-1111-1111-111111111111', 'agenda');
select public.release_reminder('11111111-1111-1111-1111-111111111111', 'meals');
select is(
  (select array[plants_reminded_on is null, agenda_reminded_on is null, meals_reminded_on is null, hydration_reminded_at is null]
   from public.user_settings where profile_id = '11111111-1111-1111-1111-111111111111'),
  array[true, true, true, true], 'eau, agenda et repas rendus aussi'
);
select is(
  (select plants_reminded_on from public.user_settings where profile_id = '22222222-2222-2222-2222-222222222222'), current_date,
  'les rappels de l’autre ne bougent pas'
);

-- Ménage
select is((select schedule from cron.job where jobname = 'purge-push-log'), '40 3 * * *', 'journal purgé chaque nuit');
select ok(
  (select command from cron.job where jobname = 'purge-push-log') like '%interval ''30 days''%', 'envois gardés 30 jours'
);

select * from finish();
rollback;
