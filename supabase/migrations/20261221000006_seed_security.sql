-- PennyPOS 6/6 — catálogo de referência, RLS, privilégios e Realtime.

-- Gerado a partir de catalogo_ola.json (26 produtos). A chave é o nome do ficheiro de imagem.
insert into public.catalog_reference (ref_key, name, price_cents, image_url, position) values
  ('calipo.jpg', 'Calippo Morango/Limão', 150, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/calipo.jpg', 0),
  ('corneto_brigadeiro.jpg', 'Cornetto de Brigadeiro', 210, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/corneto_brigadeiro.jpg', 1),
  ('corneto_chocnball.jpg', 'Cornetto Choc’n’Ball XL', 210, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/corneto_chocnball.jpg', 2),
  ('corneto_manga.jpg', 'Cornetto Tropical Manga', 210, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/corneto_manga.jpg', 3),
  ('corneto_morango.jpg', 'Cornetto de Morango', 190, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/corneto_morango.jpg', 4),
  ('corneto_pistachio.jpg', 'Cornetto Max Pistachio', 210, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/corneto_pistachio.jpg', 5),
  ('cornetto_classico.jpg', 'Cornetto Clássico', 190, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/cornetto_classico.jpg', 6),
  ('filipinos.jpg', 'Filipinos', 210, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/filipinos.jpg', 7),
  ('fizz.jpg', 'Fizz', 150, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/fizz.jpg', 8),
  ('haribo.jpg', 'Haribo Push Up', 150, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/haribo.jpg', 9),
  ('magnum_amendoas.jpg', 'Magnum de Amêndoas', 250, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/magnum_amendoas.jpg', 10),
  ('magnum_branco.jpg', 'Magnum Chocolate Branco', 250, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/magnum_branco.jpg', 11),
  ('magnum_caramel&nuts.jpg', 'Magnum Caramel & Nuts', 250, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/magnum_caramel&nuts.jpg', 12),
  ('magnum_caramel.jpg', 'Magnum Double Gold Billionaire', 250, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/magnum_caramel.jpg', 13),
  ('magnum_pessego.jpg', 'Magnum Pêssego', 250, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/magnum_pessego.jpg', 14),
  ('magnum_pistachio.jpg', 'Magnum Pistachio', 250, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/magnum_pistachio.jpg', 15),
  ('magnum_sandwich.jpg', 'Magnum Sandwich', 250, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/magnum_sandwich.jpg', 16),
  ('pernapau.jpg', 'Perna de Pau', 150, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/pernapau.jpg', 17),
  ('pernapaucone.jpg', 'Perna de Pau Cone', 180, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/pernapaucone.jpg', 18),
  ('picolero.jpg', 'Picolero! Abacaxi com Hortelã', 150, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/picolero.jpg', 19),
  ('remixcookie.jpg', 'Remix Cookie', 200, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/remixcookie.jpg', 20),
  ('rol.jpg', 'Rol', 150, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/rol.jpg', 21),
  ('solero_exotico.jpg', 'Solero Exótico', 170, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/solero_exotico.jpg', 22),
  ('solero_morangolima.jpg', 'Solero Morango e Lima', 170, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/solero_morangolima.jpg', 23),
  ('twister.jpg', 'Super Twister', 170, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/twister.jpg', 24),
  ('volcanix.jpg', 'Volcanix 5 Camadas', 200, 'https://raw.githubusercontent.com/GMCFNINJA/PennyPOS/refs/heads/main/img/produtos/OLA/volcanix.jpg', 25)
on conflict (ref_key) do update set name = excluded.name, price_cents = excluded.price_cents, image_url = excluded.image_url, position = excluded.position;

-- RLS: leitura limitada ao próprio restaurante. Não existe nenhuma política nem privilégio de
-- escrita: todas as alterações passam pelas funções acima, que validam identidade e permissões.
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' and tablename in
    ('restaurants','employees','role_permissions','devices','pairing_codes','rooms','dining_tables','categories','products','catalog_reference','catalog_imports',
     'accounts','edit_locks','print_jobs','print_attempts','printers','order_batches','order_items','item_cancellations','price_changes','payments','payment_items','events') loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
  end loop;
  -- Apenas o necessário para o Realtime e para leituras diretas autorizadas.
  foreach t in array array['rooms','dining_tables','categories','products','edit_locks'] loop
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy tenant_read on public.%I for select to authenticated using (restaurant_id = (select app.my_restaurant()))', t);
  end loop;
  foreach t in array array['accounts','order_items','payments','print_jobs'] loop
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy tenant_read on public.%I for select to authenticated using (restaurant_id = (select app.my_restaurant()) and (select app.can(''accounts.view'')))', t);
  end loop;
end $$;

-- Funções: nada é executável por defeito.
revoke execute on all functions in schema app from public, anon, authenticated;
grant usage on schema app to authenticated;
grant execute on function app.my_restaurant(), app.can(text) to authenticated;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname as n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
    ('bootstrap','register_device','create_pairing_code','pair_device','device_staff','list_devices','revoke_device','list_staff','save_employee','save_role_permissions',
     'service_staff_check','service_staff_add','service_staff_password_changed','create_restaurant','save_restaurant','sync_ola_catalog','apply_reference_prices','load_catalog',
     'save_category','order_categories','delete_category','save_product','delete_product','load_floor','save_room','delete_room','save_table','move_tables','delete_table',
     'get_account','open_table','renew_lock','release_lock','save_order','operation_status','cancel_item','change_item_price','set_discount','register_payment','register_refund',
     'finalize_account','move_account','save_printers','load_printers','test_print','list_print_jobs','retry_print','bridge_poll','bridge_report','get_document','print_document',
     'list_history','report','export_data') loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
    if f.n like 'service\_%' then execute format('grant execute on function %s to service_role', f.sig);
    elsif f.n in ('pair_device','device_staff','bridge_poll','bridge_report') then execute format('grant execute on function %s to anon, authenticated', f.sig);
    else execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end $$;

-- Realtime (respeita as políticas RLS acima).
do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then create publication supabase_realtime; end if;
  foreach t in array array['rooms','dining_tables','categories','products','edit_locks','accounts','order_items','payments','print_jobs'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
