-- NIF do restaurante e do cliente nos documentos de conta.
-- Os documentos continuam sem valor fiscal: a PennyPOS não é software de faturação certificado.

alter table public.restaurants add column nif text check (nif ~ '^[0-9]{9}$');
alter table public.accounts add column customer_nif text check (customer_nif ~ '^[0-9]{9}$');

-- Aceita espaços e o prefixo PT; valida o algarismo de controlo. Vazio = sem NIF.
create function app.check_nif(p text) returns text language plpgsql immutable set search_path = public, app, pg_temp as $$
declare n text := nullif(regexp_replace(upper(coalesce(p, '')), '^\s*PT|\s', '', 'g'), ''); s int := 0; c int;
begin
  if n is null then return null; end if;
  if n !~ '^[0-9]{9}$' then perform app.fail('INVALID', 'O NIF tem de ter 9 algarismos.'); end if;
  for i in 1..8 loop s := s + substr(n, i, 1)::int * (10 - i); end loop;
  c := 11 - s % 11; if c > 9 then c := 0; end if;
  if c <> right(n, 1)::int or n = '000000000' then perform app.fail('INVALID', 'NIF inválido. Verifique os algarismos.'); end if;
  return n;
end $$;

create function public.set_customer_nif(p_account uuid, p_nif text, p_session uuid) returns jsonb language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('accounts.view'); a accounts;
begin
  a := app.lock_account(e, p_account, p_session);
  update accounts set customer_nif = app.check_nif(p_nif) where id = a.id;
  return app.account_json(a.id);
end $$;

-- Ao juntar contas, o NIF da origem passa para o destino se este ainda não tiver um.
create function app.keep_nif_on_merge() returns trigger language plpgsql security definer set search_path = public, app, pg_temp as $$
begin
  update accounts set customer_nif = new.customer_nif where id = new.merged_into and customer_nif is null;
  return null;
end $$;
create trigger keep_nif after update on public.accounts for each row
  when (new.status = 'merged' and old.status <> 'merged' and new.customer_nif is not null) execute function app.keep_nif_on_merge();

create or replace function public.save_restaurant(p jsonb) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('settings.manage'); o jsonb; n jsonb;
begin
  select to_jsonb(r) - 'logo_bitmap' - 'account_counter' into o from restaurants r where id = e.restaurant_id;
  if length(coalesce(p ->> 'logo_bitmap', '')) > 60000 then perform app.fail('INVALID', 'Logótipo demasiado grande.'); end if;
  update restaurants set name = btrim(p ->> 'name'), logo_url = app.blank(p ->> 'logo_url'), logo_bitmap = nullif(p -> 'logo_bitmap', 'null'),
    phone = app.blank(p ->> 'phone'), contact_email = app.blank(p ->> 'contact_email'), address = app.blank(p ->> 'address'),
    timezone = app.check_timezone(p ->> 'timezone'), idle_minutes = (p ->> 'idle_minutes')::int,
    nif = case when p ? 'nif' then app.check_nif(p ->> 'nif') else nif end -- uma página antiga aberta não o apaga
  where id = e.restaurant_id;
  select to_jsonb(r) - 'logo_bitmap' - 'account_counter' into n from restaurants r where id = e.restaurant_id;
  if o is distinct from n then
    perform app.log(e, 'settings', null, 'Configurações do restaurante alteradas', null, jsonb_build_object('antes', o - 'id' - 'created_by', 'depois', n - 'id' - 'created_by'));
  end if;
end $$;

-- Acrescenta os dois NIF ao documento já existente, sem repetir a sua definição.
alter function app.document(uuid, uuid) rename to document_base;
create function app.document(p_account uuid, p_payment uuid) returns jsonb language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare d jsonb := app.document_base(p_account, p_payment); a accounts; n text;
begin
  select * into a from accounts where id = p_account; select nif into n from restaurants where id = a.restaurant_id;
  return jsonb_set(d, '{restaurant,nif}', coalesce(to_jsonb(n), 'null')) || jsonb_build_object('customer_nif', a.customer_nif);
end $$;

create or replace function app.version() returns text language sql immutable as $$ select '1.1.0' $$;

revoke execute on function app.check_nif(text), app.keep_nif_on_merge(), app.document(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.set_customer_nif(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.set_customer_nif(uuid, text, uuid) to authenticated;
