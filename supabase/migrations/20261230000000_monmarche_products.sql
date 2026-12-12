-- Produit Mon Marché retenu pour un article de la liste de courses, mémorisé pour les envois suivants.
-- Partagé par tout le foyer (tous les comptes) : un choix remplace le précédent, quel que soit son auteur.
-- Clé = productKey(name) de src/lib/shopping.ts (« Tomates » et « tomate » partagent le même produit).

create table public.monmarche_products (
  product_key text primary key check (char_length(product_key) between 1 and 120),
  -- `id` du détail produit (articleDetailBySlug), celui qu'attend le panier.
  mm_product_id text not null check (char_length(mm_product_id) between 1 and 100),
  -- Slug Constructor, pour relire le détail (prix, origine, disponibilité) au prochain envoi.
  mm_slug text not null check (char_length(mm_slug) between 1 and 300),
  mm_label text not null check (char_length(mm_label) between 1 and 300),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles on delete set null default auth.uid()
);

-- Date et auteur du dernier choix posés par la base : un client ne peut pas les falsifier.
create function public.set_monmarche_product_author()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end;
$$;

create trigger monmarche_products_author before insert or update on public.monmarche_products
  for each row execute function public.set_monmarche_product_author();

alter table public.monmarche_products enable row level security;
create policy "produits Mon Marché du foyer" on public.monmarche_products for all to authenticated
  using (true) with check (true);
revoke all on public.monmarche_products from anon;
grant select, insert, update, delete on public.monmarche_products to authenticated;
