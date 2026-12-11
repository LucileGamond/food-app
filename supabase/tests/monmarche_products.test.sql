begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

-- Tests indépendants des données locales (annulés en fin de transaction)
delete from public.monmarche_products;

set local role anon;
select throws_ok('select count(*) from public.monmarche_products', '42501', null, 'anon ne lit pas les produits mémorisés');
reset role;

-- Lucile choisit un produit
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}';
select lives_ok(
  $$insert into public.monmarche_products (product_key, mm_product_id, mm_slug, mm_label, updated_by)
    values ('tomate', 'WcfOfldPeT', 'la-tomate-cotelee-rouge', 'La Tomate côtelée rouge', '22222222-2222-2222-2222-222222222222')$$,
  'un membre mémorise un produit'
);
select is(
  (select updated_by::text from public.monmarche_products where product_key = 'tomate'),
  '11111111-1111-1111-1111-111111111111', 'l''auteur est celui de la session, pas celui envoyé'
);
select throws_ok(
  $$insert into public.monmarche_products (product_key, mm_product_id, mm_slug, mm_label) values ('tomate', 'X', 'x', 'X')$$,
  '23505', null, 'un seul produit par article'
);
select throws_ok(
  $$insert into public.monmarche_products (product_key, mm_product_id, mm_slug, mm_label) values ('', 'X', 'x', 'X')$$,
  '23514', null, 'clé d''article requise'
);
select throws_ok(
  $$insert into public.monmarche_products (product_key, mm_product_id, mm_slug, mm_label) values ('lait', '', 'x', 'X')$$,
  '23514', null, 'identifiant Mon Marché requis'
);

-- Éric (autre membre du foyer) voit le choix et le remplace
set local request.jwt.claims = '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}';
select is((select mm_label from public.monmarche_products where product_key = 'tomate'), 'La Tomate côtelée rouge', 'choix partagé par le foyer');
update public.monmarche_products set updated_at = now() - interval '1 day', updated_by = null;
select lives_ok(
  $$insert into public.monmarche_products (product_key, mm_product_id, mm_slug, mm_label) values ('tomate', 'AbCdEf', 'la-tomate-ronde', 'La Tomate ronde')
    on conflict (product_key) do update set mm_product_id = excluded.mm_product_id, mm_slug = excluded.mm_slug, mm_label = excluded.mm_label$$,
  'un nouveau choix remplace le précédent'
);
select results_eq(
  $$select mm_product_id, mm_label, updated_by::text, updated_at > now() - interval '1 minute' from public.monmarche_products$$,
  $$values ('AbCdEf', 'La Tomate ronde', '22222222-2222-2222-2222-222222222222', true)$$,
  'le dernier choix, son auteur et sa date'
);
select lives_ok($$delete from public.monmarche_products where product_key = 'tomate'$$, 'un choix s''oublie');
select is((select count(*)::int from public.monmarche_products), 0, 'plus aucun produit mémorisé');

select * from finish();
rollback;
