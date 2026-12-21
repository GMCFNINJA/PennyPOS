-- PennyPOS 2/6 — identidade, permissões, dispositivos e criação do restaurante.

create function app.version() returns text language sql immutable as $$ select '1.0.0' $$;

create function app.fail(p_code text, p_message text) returns void language plpgsql as $$
begin raise exception '%', p_message using hint = p_code; end $$;

create function app.hash(p text) returns text language sql immutable as
$$ select encode(sha256(convert_to(p, 'utf8')), 'hex') $$;

create function app.eur(p bigint) returns text language sql immutable as
$$ select case when p < 0 then '-' else '' end || (abs(p) / 100)::text || ',' || lpad((abs(p) % 100)::text, 2, '0') || ' €' $$;

create function app.blank(p text) returns text language sql immutable as $$ select nullif(btrim(p), '') $$;

-- Permissões ----------------------------------------------------------------
create function app.all_permissions() returns text[] language sql immutable as $$
  select array['service.use','accounts.view','print.reprint','payments.register','accounts.finalize',
    'items.price','items.cancel','discounts.apply','accounts.move','catalog.manage','floor.manage',
    'printers.manage','settings.manage','staff.manage','history.view','reports.view'] $$;

-- Limites de segurança: o atendimento é comum aos dois perfis, o ADM2 nunca gere
-- funcionários e o ADM3 nunca perde a capacidade de o fazer.
create function app.clamp_permissions(p_role text, p text[]) returns text[] language sql immutable as $$
  select array(select x from unnest(app.all_permissions()) x
    where x = 'service.use'
       or (x = 'staff.manage' and p_role = 'ADM3')
       or (x <> 'staff.manage' and x = any(p))) $$;

create function app.permissions_of(e public.employees) returns text[] language sql stable security definer set search_path = public, app, pg_temp as $$
  select app.clamp_permissions(e.role, array(
    select x from unnest(app.all_permissions()) x
    where coalesce((e.overrides ->> x)::boolean,
      x = any((select r.permissions from role_permissions r where r.restaurant_id = e.restaurant_id and r.role = e.role)::text[])))) $$;

create function app.me() returns public.employees language sql stable security definer set search_path = public, app, pg_temp as $$
  select e.* from employees e where e.user_id = (select auth.uid()) and e.active $$;

create function app.my_restaurant() returns uuid language sql stable security definer set search_path = public, app, pg_temp as $$
  select e.restaurant_id from employees e where e.user_id = (select auth.uid()) and e.active $$;

create function app.can(p_permission text) returns boolean language sql stable security definer set search_path = public, app, pg_temp as $$
  select coalesce((select p_permission = any(app.permissions_of(e)) from employees e
    where e.user_id = (select auth.uid()) and e.active), false) $$;

create function app.require(p_permission text) returns public.employees language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare e employees;
begin
  e := app.me();
  if e.id is null then perform app.fail('NOT_AUTHENTICATED', 'Sessão inválida ou funcionário inativo.'); end if;
  if not (p_permission = any(app.permissions_of(e))) then
    perform app.fail('FORBIDDEN', 'Não tem permissão para esta operação.');
  end if;
  return e;
end $$;

create function app.log(e public.employees, p_type text, p_account uuid, p_summary text, p_amount bigint default null, p_details jsonb default '{}')
returns void language sql security definer set search_path = public, app, pg_temp as $$
  insert into events (restaurant_id, type, account_id, employee_name, summary, amount_cents, details)
  values (e.restaurant_id, p_type, p_account, e.name, p_summary, p_amount, coalesce(p_details, '{}')) $$;

create function app.check_timezone(p text) returns text language plpgsql stable as $$
begin
  if not exists (select 1 from pg_timezone_names where name = p) then
    perform app.fail('INVALID', 'Fuso horário inválido.');
  end if;
  return p;
end $$;

-- Sessão --------------------------------------------------------------------
create function public.bootstrap() returns jsonb language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare e employees; r restaurants;
begin
  if auth.uid() is null then perform app.fail('NOT_AUTHENTICATED', 'Sessão inválida.'); end if;
  if not exists (select 1 from employees where user_id = auth.uid()) then
    return jsonb_build_object('needs_setup', true);
  end if;
  e := app.require('service.use');
  select * into r from restaurants where id = e.restaurant_id;
  return jsonb_build_object(
    'restaurant', to_jsonb(r) - 'logo_bitmap' - 'created_by' - 'account_counter',
    'employee', jsonb_build_object('id', e.id, 'name', e.name, 'role', e.role),
    'permissions', to_jsonb(app.permissions_of(e)));
end $$;

-- Dispositivos --------------------------------------------------------------
create function app.new_device(p_restaurant uuid, p_kind text, p_name text) returns text language plpgsql security definer set search_path = public, app, pg_temp as $$
declare t text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  insert into devices (restaurant_id, kind, name, token_hash, last_seen_at)
  values (p_restaurant, p_kind, left(coalesce(app.blank(p_name), 'Dispositivo'), 60), app.hash(t), now());
  return t;
end $$;

create function app.device(p_token text, p_kind text) returns public.devices language plpgsql security definer set search_path = public, app, pg_temp as $$
declare d devices;
begin
  update devices set last_seen_at = now()
  where token_hash = app.hash(coalesce(p_token, '')) and kind = p_kind and revoked_at is null returning * into d;
  if d.id is null then perform app.fail('DEVICE_REVOKED', 'Este dispositivo não está associado a um restaurante.'); end if;
  return d;
end $$;

-- Um administrador autentica-se uma vez no dispositivo e associa-o.
create function public.register_device(p_name text) returns text language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('settings.manage');
begin return app.new_device(e.restaurant_id, 'pos', p_name); end $$;

create function public.create_pairing_code(p_kind text) returns jsonb language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees; c text := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)); x timestamptz := now() + interval '10 minutes';
begin
  e := app.require(case when p_kind = 'bridge' then 'printers.manage' else 'settings.manage' end);
  delete from pairing_codes where expires_at < now();
  insert into pairing_codes values (app.hash(c), e.restaurant_id, p_kind, x);
  return jsonb_build_object('code', c, 'expires_at', x);
end $$;

create function public.pair_device(p_code text, p_name text) returns jsonb language plpgsql security definer set search_path = public, app, pg_temp as $$
declare c pairing_codes;
begin
  delete from pairing_codes where code_hash = app.hash(upper(btrim(coalesce(p_code, '')))) and expires_at > now() returning * into c;
  if c.code_hash is null then perform app.fail('INVALID_CODE', 'Código inválido ou expirado.'); end if;
  return jsonb_build_object('kind', c.kind, 'token', app.new_device(c.restaurant_id, c.kind, p_name));
end $$;

-- Lista de funcionários para o ecrã de entrada. Só responde a dispositivos associados.
create function public.device_staff(p_token text) returns jsonb language plpgsql security definer set search_path = public, app, pg_temp as $$
declare d devices := app.device(p_token, 'pos');
begin
  return (select jsonb_build_object('restaurant', jsonb_build_object('name', r.name, 'logo_url', r.logo_url),
    'staff', (select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name, 'role', e.role, 'login', e.login_email) order by lower(e.name)), '[]')
              from employees e where e.restaurant_id = r.id and e.active))
    from restaurants r where r.id = d.restaurant_id);
end $$;

create function public.list_devices() returns jsonb language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare e employees := app.me();
begin
  if not (app.can('settings.manage') or app.can('printers.manage')) then perform app.fail('FORBIDDEN', 'Não tem permissão para esta operação.'); end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'name', name, 'last_seen_at', last_seen_at) order by created_at), '[]')
    from devices where restaurant_id = e.restaurant_id and revoked_at is null);
end $$;

create function public.revoke_device(p_id uuid) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('settings.manage'); n text;
begin
  update devices set revoked_at = now() where id = p_id and restaurant_id = e.restaurant_id and revoked_at is null returning name into n;
  if n is not null then perform app.log(e, 'settings', null, 'Dispositivo desassociado: ' || n); end if;
end $$;

-- Funcionários --------------------------------------------------------------
create function public.list_staff() returns jsonb language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('staff.manage');
begin
  return jsonb_build_object(
    'staff', (select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'role', x.role, 'active', x.active, 'overrides', x.overrides, 'permissions', app.permissions_of(x)) order by lower(x.name))
              from employees x where x.restaurant_id = e.restaurant_id),
    'roles', (select jsonb_object_agg(role, permissions) from role_permissions where restaurant_id = e.restaurant_id),
    'all', app.all_permissions());
end $$;

create function public.save_employee(p_id uuid, p_name text, p_role text, p_active boolean, p_overrides jsonb) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('staff.manage'); o employees; ov jsonb;
begin
  perform 1 from restaurants where id = e.restaurant_id for update;  -- serializa a verificação do último ADM3
  select * into o from employees where id = p_id and restaurant_id = e.restaurant_id;
  if o.id is null then perform app.fail('NOT_FOUND', 'Funcionário não encontrado.'); end if;
  select coalesce(jsonb_object_agg(k, v), '{}') into ov from jsonb_each(coalesce(p_overrides, '{}')) t(k, v)
    where k = any(app.all_permissions()) and jsonb_typeof(v) = 'boolean';
  update employees set name = btrim(p_name), role = p_role, active = p_active, overrides = ov where id = p_id;
  if not exists (select 1 from employees where restaurant_id = e.restaurant_id and role = 'ADM3' and active) then
    perform app.fail('LAST_ADMIN', 'Tem de existir pelo menos um ADM3 ativo.');
  end if;
  perform app.log(e, 'settings', null, 'Funcionário alterado: ' || btrim(p_name), null,
    jsonb_build_object('antes', jsonb_build_object('nome', o.name, 'perfil', o.role, 'ativo', o.active, 'exceções', o.overrides),
                       'depois', jsonb_build_object('nome', p_name, 'perfil', p_role, 'ativo', p_active, 'exceções', ov)));
end $$;

create function public.save_role_permissions(p_role text, p_permissions text[]) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('staff.manage'); v text[] := app.clamp_permissions(p_role, p_permissions);
begin
  update role_permissions set permissions = v where restaurant_id = e.restaurant_id and role = p_role;
  if not found then perform app.fail('INVALID', 'Perfil inválido.'); end if;
  perform app.log(e, 'settings', null, 'Permissões do perfil ' || p_role || ' alteradas', null, jsonb_build_object('permissões', v));
end $$;

-- Chamadas apenas pela Edge Function "staff" (service_role). p_actor vem do JWT validado.
create function app.actor(p_actor uuid) returns public.employees language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare e employees;
begin
  select * into e from employees where user_id = p_actor and active;
  if e.id is null or not ('staff.manage' = any(app.permissions_of(e))) then
    perform app.fail('FORBIDDEN', 'Não tem permissão para gerir funcionários.');
  end if;
  return e;
end $$;

create function public.service_staff_check(p_actor uuid, p_employee uuid default null) returns uuid language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare e employees := app.actor(p_actor); u uuid;
begin
  if p_employee is null then return null; end if;
  select user_id into u from employees where id = p_employee and restaurant_id = e.restaurant_id;
  if u is null then perform app.fail('NOT_FOUND', 'Funcionário não encontrado.'); end if;
  return u;
end $$;

create function public.service_staff_add(p_actor uuid, p_user uuid, p_email text, p_name text, p_role text) returns uuid language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.actor(p_actor); i uuid;
begin
  insert into employees (restaurant_id, user_id, login_email, name, role)
  values (e.restaurant_id, p_user, p_email, btrim(p_name), p_role) returning id into i;
  perform app.log(e, 'settings', null, 'Funcionário criado: ' || btrim(p_name) || ' (' || p_role || ')');
  return i;
end $$;

create function public.service_staff_password_changed(p_actor uuid, p_employee uuid) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.actor(p_actor); n text;
begin
  select name into n from employees where id = p_employee and restaurant_id = e.restaurant_id;
  perform app.log(e, 'settings', null, 'Palavra-passe alterada: ' || n);
end $$;

-- Criação do restaurante ----------------------------------------------------
-- Uma única transação; repetir o pedido devolve o restaurante já criado.
create function public.create_restaurant(p jsonb) returns jsonb language plpgsql security definer set search_path = public, app, pg_temp as $$
declare u uuid := auth.uid(); mail text; r restaurants; e employees; room jsonb; t jsonb; rid uuid; i int := 0; k int; tok text;
begin
  select email into mail from auth.users where id = u;
  if mail is null then perform app.fail('NOT_AUTHENTICATED', 'Sessão inválida.'); end if;
  perform pg_advisory_xact_lock(hashtext(u::text));
  select * into e from employees where user_id = u;
  if e.id is not null then
    e := app.require('settings.manage');
    return jsonb_build_object('already_existed', true, 'device_token', app.new_device(e.restaurant_id, 'pos', p ->> 'device'));
  end if;
  if jsonb_array_length(coalesce(p -> 'rooms', '[]')) = 0 then perform app.fail('INVALID', 'Indique pelo menos uma sala.'); end if;

  insert into restaurants (name, logo_url, phone, contact_email, address, timezone, created_by)
  values (btrim(p ->> 'name'), app.blank(p ->> 'logo_url'), app.blank(p ->> 'phone'), app.blank(p ->> 'contact_email'),
          app.blank(p ->> 'address'), app.check_timezone(coalesce(app.blank(p ->> 'timezone'), 'Europe/Lisbon')), u) returning * into r;
  insert into role_permissions values
    (r.id, 'ADM2', array['service.use','accounts.view']),
    (r.id, 'ADM3', app.all_permissions());
  insert into employees (restaurant_id, user_id, login_email, name, role)
  values (r.id, u, mail, coalesce(app.blank(p ->> 'admin_name'), 'Administrador'), 'ADM3') returning * into e;

  for room in select value from jsonb_array_elements(p -> 'rooms') loop
    insert into rooms (restaurant_id, name, position) values (r.id, btrim(room ->> 'name'), i) returning id into rid;
    i := i + 1; k := 0;
    for t in select value from jsonb_array_elements(coalesce(room -> 'tables', '[]')) loop
      insert into dining_tables (restaurant_id, room_id, name, kind, x, y)
      values (r.id, rid, btrim(t ->> 'name'), coalesce(t ->> 'kind', 'physical'), least(4 + (k % 6) * 16, 86), least(5 + (k / 6) * 22, 84));
      k := k + 1;
    end loop;
  end loop;
  if not exists (select 1 from dining_tables where restaurant_id = r.id) then
    perform app.fail('INVALID', 'Indique pelo menos uma mesa física ou de takeaway.');
  end if;

  insert into categories (restaurant_id, name, position, is_ola) values
    (r.id, 'Olá', 0, true), (r.id, 'Carnes', 1, false), (r.id, 'Peixes', 2, false), (r.id, 'Saladas', 3, false), (r.id, 'Bebidas', 4, false);
  perform app.import_ola(r.id, (select jsonb_agg(jsonb_build_object('key', ref_key, 'name', name, 'price_cents', price_cents, 'image_url', image_url) order by position) from catalog_reference));
  update restaurants set catalog_imported_at = now() where id = r.id;

  if jsonb_typeof(p -> 'printers') = 'array' then perform app.store_printers(r.id, p -> 'printers'); end if;
  perform app.log(e, 'settings', null, 'Restaurante criado: ' || r.name);
  tok := app.new_device(r.id, 'pos', p ->> 'device');
  return jsonb_build_object('already_existed', false, 'device_token', tok);
end $$;

create function public.save_restaurant(p jsonb) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('settings.manage'); o jsonb; n jsonb;
begin
  select to_jsonb(r) - 'logo_bitmap' - 'account_counter' into o from restaurants r where id = e.restaurant_id;
  if length(coalesce(p ->> 'logo_bitmap', '')) > 60000 then perform app.fail('INVALID', 'Logótipo demasiado grande.'); end if;
  update restaurants set name = btrim(p ->> 'name'), logo_url = app.blank(p ->> 'logo_url'), logo_bitmap = nullif(p -> 'logo_bitmap', 'null'),
    phone = app.blank(p ->> 'phone'), contact_email = app.blank(p ->> 'contact_email'), address = app.blank(p ->> 'address'),
    timezone = app.check_timezone(p ->> 'timezone'), idle_minutes = (p ->> 'idle_minutes')::int
  where id = e.restaurant_id;
  select to_jsonb(r) - 'logo_bitmap' - 'account_counter' into n from restaurants r where id = e.restaurant_id;
  if o is distinct from n then
    perform app.log(e, 'settings', null, 'Configurações do restaurante alteradas', null, jsonb_build_object('antes', o - 'id' - 'created_by', 'depois', n - 'id' - 'created_by'));
  end if;
end $$;
