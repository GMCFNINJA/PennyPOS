-- PennyPOS 3/6 — catálogo, personalizações, salas e mesas.

-- Importação idempotente do catálogo Olá -------------------------------------
-- p_items: [{key,name,price_cents,image_url}]. Novos artigos são criados; nos existentes só
-- são atualizados nome/imagem que o restaurante não tenha personalizado. O preço nunca é tocado.
create function app.import_ola(p_restaurant uuid, p_items jsonb) returns jsonb language plpgsql security definer set search_path = public, app, pg_temp as $$
declare it jsonb; cat uuid; imp catalog_imports; pid uuid; added int := 0; updated int := 0; k text; pc int;
begin
  perform pg_advisory_xact_lock(hashtext('ola' || p_restaurant::text));
  select id into cat from categories where restaurant_id = p_restaurant and is_ola;
  if cat is null then
    select id into cat from categories where restaurant_id = p_restaurant and lower(name) = 'olá';
    if cat is null then
      insert into categories (restaurant_id, name, position, is_ola) values (p_restaurant, 'Olá', 0, true) returning id into cat;
    else
      update categories set is_ola = true where id = cat;
    end if;
  end if;
  for it in select value from jsonb_array_elements(p_items) loop
    k := app.blank(it ->> 'key'); pc := (it ->> 'price_cents')::int;
    if k is null or app.blank(it ->> 'name') is null or pc is null or pc < 0 then
      perform app.fail('INVALID', 'O catálogo recebido é inválido.');
    end if;
    select * into imp from catalog_imports where restaurant_id = p_restaurant and ref_key = k;
    if imp.ref_key is null then
      insert into products (restaurant_id, category_id, name, price_cents, image_url)
      values (p_restaurant, cat, btrim(it ->> 'name'), pc, app.blank(it ->> 'image_url')) returning id into pid;
      insert into catalog_imports (restaurant_id, ref_key, product_id, ref_name, ref_price_cents, ref_image_url)
      values (p_restaurant, k, pid, btrim(it ->> 'name'), pc, app.blank(it ->> 'image_url'));
      added := added + 1;
    elsif (imp.ref_name, imp.ref_price_cents, imp.ref_image_url) is distinct from (btrim(it ->> 'name'), pc, app.blank(it ->> 'image_url')) then
      update products set
        name = case when name = imp.ref_name then btrim(it ->> 'name') else name end,
        image_url = case when image_url is not distinct from imp.ref_image_url then app.blank(it ->> 'image_url') else image_url end
      where id = imp.product_id;
      update catalog_imports set ref_name = btrim(it ->> 'name'), ref_price_cents = pc, ref_image_url = app.blank(it ->> 'image_url')
      where restaurant_id = p_restaurant and ref_key = k;
      updated := updated + 1;
    end if;
  end loop;
  return jsonb_build_object('added', added, 'updated', updated);
end $$;

create function public.sync_ola_catalog(p_items jsonb) returns jsonb language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('catalog.manage'); r jsonb;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 500 then
    perform app.fail('INVALID', 'O catálogo recebido é inválido.');
  end if;
  r := app.import_ola(e.restaurant_id, p_items);
  update restaurants set catalog_synced_at = now(), catalog_imported_at = coalesce(catalog_imported_at, now()) where id = e.restaurant_id;
  if r <> '{"added":0,"updated":0}'::jsonb then
    perform app.log(e, 'settings', null, 'Catálogo Olá sincronizado', null, r);
  end if;
  return r || jsonb_build_object('price_differences', (
    select coalesce(jsonb_agg(jsonb_build_object('product_id', p.id, 'name', p.name, 'price_cents', p.price_cents, 'ref_price_cents', c.ref_price_cents) order by p.name), '[]')
    from catalog_imports c join products p on p.id = c.product_id where c.restaurant_id = e.restaurant_id and p.price_cents <> c.ref_price_cents));
end $$;

-- Ação explícita do administrador: repor preços de referência nos produtos escolhidos.
create function public.apply_reference_prices(p_products uuid[]) returns int language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('catalog.manage'); n int;
begin
  update products p set price_cents = c.ref_price_cents from catalog_imports c
  where c.product_id = p.id and p.restaurant_id = e.restaurant_id and p.id = any(p_products) and p.price_cents <> c.ref_price_cents;
  get diagnostics n = row_count;
  if n > 0 then perform app.log(e, 'settings', null, 'Preços de referência Olá aplicados a ' || n || ' produto(s)'); end if;
  return n;
end $$;

-- Categorias e produtos ------------------------------------------------------
create function public.load_catalog() returns jsonb language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('service.use');
begin
  return jsonb_build_object(
    'categories', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by position, name), '[]') from categories where restaurant_id = e.restaurant_id),
    'products', (select coalesce(jsonb_agg(to_jsonb(p) - 'restaurant_id'), '[]') from products p where restaurant_id = e.restaurant_id));
end $$;

create function public.save_category(p_id uuid, p_name text) returns uuid language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('catalog.manage'); i uuid;
begin
  if lower(btrim(p_name)) = 'geral' then perform app.fail('INVALID', '«Geral» é uma vista reservada da aplicação.'); end if;
  if p_id is null then
    insert into categories (restaurant_id, name, position)
    values (e.restaurant_id, btrim(p_name), (select coalesce(max(position), 0) + 1 from categories where restaurant_id = e.restaurant_id)) returning id into i;
  else
    update categories set name = btrim(p_name) where id = p_id and restaurant_id = e.restaurant_id returning id into i;
    if i is null then perform app.fail('NOT_FOUND', 'Categoria não encontrada.'); end if;
  end if;
  return i;
exception when unique_violation then perform app.fail('DUPLICATE', 'Já existe uma categoria com esse nome.'); return null;
end $$;

create function public.order_categories(p_ids uuid[]) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('catalog.manage');
begin
  update categories c set position = array_position(p_ids, c.id) where c.restaurant_id = e.restaurant_id and c.id = any(p_ids);
end $$;

create function public.delete_category(p_id uuid) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('catalog.manage'); n text;
begin
  delete from categories where id = p_id and restaurant_id = e.restaurant_id returning name into n;
  if n is not null then perform app.log(e, 'settings', null, 'Categoria apagada: ' || n); end if;
exception when foreign_key_violation then perform app.fail('NOT_EMPTY', 'Só é possível apagar categorias vazias.');
end $$;

-- Estrutura: {"sections": {"label":"Bola","prices":[0,100,200]} | null,
--   "groups":[{"id","name","scope":"product|section","min","max","repeat","options":[{"id","name","price_cents"}]}]}
create function app.check_options(p jsonb) returns jsonb language plpgsql immutable set search_path = public, app, pg_temp as $$
declare g jsonb; o jsonb; n int; mn int; mx int; seen text[] := '{}'; sec jsonb := nullif(p -> 'sections', 'null'); groups jsonb := '[]'; opts jsonb;
begin
  if sec is not null then
    if app.blank(sec ->> 'label') is null or jsonb_array_length(sec -> 'prices') not between 1 and 3
       or exists (select 1 from jsonb_array_elements_text(sec -> 'prices') x where x::int not between 0 and 1000000) then
      perform app.fail('INVALID', 'Configuração de secções inválida (entre 1 e 3).');
    end if;
    sec := jsonb_build_object('label', btrim(sec ->> 'label'), 'prices', sec -> 'prices');
  end if;
  for g in select value from jsonb_array_elements(coalesce(p -> 'groups', '[]')) loop
    mn := (g ->> 'min')::int; mx := (g ->> 'max')::int; n := jsonb_array_length(g -> 'options'); opts := '[]';
    if app.blank(g ->> 'name') is null or app.blank(g ->> 'id') is null or n = 0 then
      perform app.fail('INVALID', 'Cada grupo precisa de nome e de pelo menos uma opção.');
    end if;
    if mn is null or mx is null or mn < 0 or mx < 1 or mx > 50 or mn > mx or (not (g ->> 'repeat')::boolean and mn > n) then
      perform app.fail('INVALID', 'Limites inválidos no grupo «' || (g ->> 'name') || '».');
    end if;
    if (g ->> 'scope') not in ('product', 'section') or ((g ->> 'scope') = 'section' and sec is null) then
      perform app.fail('INVALID', 'O grupo «' || (g ->> 'name') || '» depende de secções que não estão configuradas.');
    end if;
    for o in select value from jsonb_array_elements(g -> 'options') loop
      if app.blank(o ->> 'name') is null or app.blank(o ->> 'id') is null or coalesce((o ->> 'price_cents')::int, -1) not between 0 and 1000000 then
        perform app.fail('INVALID', 'Opção inválida no grupo «' || (g ->> 'name') || '».');
      end if;
      if (o ->> 'id') = any(seen) then perform app.fail('INVALID', 'Opções repetidas.'); end if;
      seen := seen || (o ->> 'id');
      opts := opts || jsonb_build_object('id', o ->> 'id', 'name', btrim(o ->> 'name'), 'price_cents', (o ->> 'price_cents')::int);
    end loop;
    if (g ->> 'id') = any(seen) then perform app.fail('INVALID', 'Grupos repetidos.'); end if;
    seen := seen || (g ->> 'id');
    groups := groups || jsonb_build_object('id', g ->> 'id', 'name', btrim(g ->> 'name'), 'scope', g ->> 'scope', 'min', mn, 'max', mx, 'repeat', (g ->> 'repeat')::boolean, 'options', opts);
  end loop;
  return jsonb_build_object('sections', sec, 'groups', groups);
end $$;

create function public.save_product(p jsonb) returns uuid language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('catalog.manage'); i uuid := app.blank(p ->> 'id')::uuid; o products; opt jsonb := app.check_options(p -> 'options'); cat uuid := (p ->> 'category_id')::uuid; pc int := (p ->> 'price_cents')::int;
begin
  if not exists (select 1 from categories where id = cat and restaurant_id = e.restaurant_id) then perform app.fail('NOT_FOUND', 'Categoria não encontrada.'); end if;
  if pc is null or pc < 0 then perform app.fail('INVALID', 'Preço inválido.'); end if;
  if i is null then
    insert into products (restaurant_id, category_id, name, price_cents, image_url, kitchen, options)
    values (e.restaurant_id, cat, btrim(p ->> 'name'), pc, app.blank(p ->> 'image_url'), coalesce((p ->> 'kitchen')::boolean, false), opt) returning id into i;
    perform app.log(e, 'settings', null, 'Produto criado: ' || btrim(p ->> 'name'), pc);
  else
    select * into o from products where id = i and restaurant_id = e.restaurant_id for update;
    if o.id is null then perform app.fail('NOT_FOUND', 'Produto não encontrado.'); end if;
    update products set category_id = cat, name = btrim(p ->> 'name'), price_cents = pc, image_url = app.blank(p ->> 'image_url'),
      kitchen = coalesce((p ->> 'kitchen')::boolean, false), options = opt where id = i;
    perform app.log(e, 'settings', null, 'Produto alterado: ' || btrim(p ->> 'name'), pc,
      jsonb_build_object('preço anterior', app.eur(o.price_cents), 'preço novo', app.eur(pc), 'cozinha', coalesce((p ->> 'kitchen')::boolean, false)));
  end if;
  return i;
end $$;

create function public.delete_product(p_id uuid) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('catalog.manage'); n text;
begin
  delete from products where id = p_id and restaurant_id = e.restaurant_id returning name into n;
  if n is not null then perform app.log(e, 'settings', null, 'Produto apagado: ' || n); end if;
end $$;

-- Salas e mesas ---------------------------------------------------------------
create function public.load_floor() returns jsonb language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('service.use'); money boolean := app.can('accounts.view');
begin
  return jsonb_build_object(
    'now', now(),
    'rooms', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by position, name), '[]') from rooms where restaurant_id = e.restaurant_id),
    'tables', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'room_id', t.room_id, 'name', t.name, 'kind', t.kind, 'x', t.x, 'y', t.y,
        'account', case when a.id is not null then jsonb_build_object('id', a.id, 'number', a.number, 'status', a.status, 'opened_at', a.opened_at)
          || case when money then jsonb_build_object('total_cents', a.total_cents, 'paid_cents', a.paid_cents) else '{}' end end,
        'lock', case when l.table_id is not null then jsonb_build_object('session_id', l.session_id, 'employee_name', l.employee_name, 'expires_at', l.expires_at) end)
        order by t.y, t.x, t.name), '[]')
      from dining_tables t left join accounts a on a.table_id = t.id and a.status in ('open','partial','paid')
      left join edit_locks l on l.table_id = t.id and l.expires_at > now()
      where t.restaurant_id = e.restaurant_id),
    'print_alerts', (select count(*) from print_jobs where restaurant_id = e.restaurant_id and created_at > now() - interval '24 hours'
      and (status in ('failed','created') or (status in ('queued','repeated') and updated_at < now() - interval '30 seconds'))));
end $$;

create function public.save_room(p_id uuid, p_name text) returns uuid language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('floor.manage'); i uuid;
begin
  if p_id is null then
    insert into rooms (restaurant_id, name, position)
    values (e.restaurant_id, btrim(p_name), (select coalesce(max(position), 0) + 1 from rooms where restaurant_id = e.restaurant_id)) returning id into i;
  else
    update rooms set name = btrim(p_name) where id = p_id and restaurant_id = e.restaurant_id returning id into i;
    if i is null then perform app.fail('NOT_FOUND', 'Sala não encontrada.'); end if;
  end if;
  return i;
exception when unique_violation then perform app.fail('DUPLICATE', 'Já existe uma sala com esse nome.'); return null;
end $$;

create function public.delete_room(p_id uuid) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('floor.manage'); n text;
begin
  perform 1 from dining_tables where room_id = p_id and restaurant_id = e.restaurant_id order by id for update;
  if exists (select 1 from dining_tables t join accounts a on a.table_id = t.id and a.status in ('open','partial','paid') where t.room_id = p_id) then
    perform app.fail('IN_USE', 'Esta sala tem contas ativas.');
  end if;
  delete from rooms where id = p_id and restaurant_id = e.restaurant_id returning name into n;
  if n is not null then perform app.log(e, 'settings', null, 'Sala apagada: ' || n); end if;
end $$;

create function public.save_table(p_id uuid, p_room uuid, p_name text, p_kind text) returns uuid language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('floor.manage'); i uuid; k int;
begin
  if not exists (select 1 from rooms where id = p_room and restaurant_id = e.restaurant_id) then perform app.fail('NOT_FOUND', 'Sala não encontrada.'); end if;
  if p_id is null then
    select count(*) into k from dining_tables where room_id = p_room;
    insert into dining_tables (restaurant_id, room_id, name, kind, x, y)
    values (e.restaurant_id, p_room, btrim(p_name), p_kind, least(4 + (k % 6) * 16, 86), least(5 + (k / 6) * 22, 84)) returning id into i;
  else
    if exists (select 1 from accounts where table_id = p_id and status in ('open','partial','paid') and kind <> p_kind) then
      perform app.fail('IN_USE', 'Não é possível mudar o tipo de uma mesa com conta aberta.');
    end if;
    update dining_tables set name = btrim(p_name), room_id = p_room, kind = p_kind where id = p_id and restaurant_id = e.restaurant_id returning id into i;
    if i is null then perform app.fail('NOT_FOUND', 'Mesa não encontrada.'); end if;
    update accounts set table_name = btrim(p_name) where table_id = p_id and status in ('open','partial','paid');
  end if;
  return i;
exception when unique_violation then perform app.fail('DUPLICATE', 'Já existe uma mesa com esse nome.'); return null;
end $$;

create function public.move_tables(p_positions jsonb) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('floor.manage');
begin
  update dining_tables t set x = least(greatest(v.x, 0), 100), y = least(greatest(v.y, 0), 100)
  from jsonb_to_recordset(p_positions) v(id uuid, x numeric, y numeric) where t.id = v.id and t.restaurant_id = e.restaurant_id;
end $$;

create function public.delete_table(p_id uuid) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('floor.manage'); n text;
begin
  perform 1 from dining_tables where id = p_id and restaurant_id = e.restaurant_id for update;
  if exists (select 1 from accounts where table_id = p_id and status in ('open','partial','paid')) then
    perform app.fail('IN_USE', 'Esta mesa tem uma conta ativa.');
  end if;
  delete from dining_tables where id = p_id and restaurant_id = e.restaurant_id returning name into n;
  if n is not null then perform app.log(e, 'settings', null, 'Mesa apagada: ' || n); end if;
end $$;
