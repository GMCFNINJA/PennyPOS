-- PennyPOS 4/6 — bloqueios, pedidos, contas e pagamentos.
-- Ordem dos bloqueios de linha: mesa(s) por id → conta(s). Evita deadlocks e serializa por mesa.

create function app.lock_ttl() returns interval language sql immutable as $$ select interval '60 seconds' $$;

create function app.lock_table(e public.employees, p_table uuid) returns public.dining_tables language plpgsql security definer set search_path = public, app, pg_temp as $$
declare t dining_tables;
begin
  select * into t from dining_tables where id = p_table and restaurant_id = e.restaurant_id for update;
  if t.id is null then perform app.fail('NOT_FOUND', 'Mesa não encontrada.'); end if;
  return t;
end $$;

create function app.assert_free(p_table uuid, p_session uuid) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
declare n text;
begin
  select employee_name into n from edit_locks where table_id = p_table and expires_at > now() and session_id is distinct from p_session;
  if n is not null then perform app.fail('TABLE_LOCKED', 'Esta mesa está a ser editada por ' || n || '.'); end if;
end $$;

create function app.recalc(p_account uuid) returns public.accounts language plpgsql security definer set search_path = public, app, pg_temp as $$
declare a accounts; g bigint; d bigint;
begin
  select coalesce(sum((qty - cancelled_qty)::bigint * unit_cents), 0) into g from order_items where account_id = p_account;
  select coalesce(sum(case kind when 'refund' then -amount_cents else amount_cents end), 0) into d from payments where account_id = p_account;
  update accounts set gross_cents = g, total_cents = g - least(discount_cents, g), paid_cents = d,
    status = case when d = g - least(discount_cents, g) then 'paid' when d > 0 then 'partial' else 'open' end
  where id = p_account returning * into a;
  return a;
end $$;

create function app.account_json(p_account uuid) returns jsonb language sql stable security definer set search_path = public, app, pg_temp as $$
  select to_jsonb(a) - 'restaurant_id' || jsonb_build_object(
    'balance_cents', a.total_cents - a.paid_cents,
    'items', (select coalesce(jsonb_agg(to_jsonb(i) - 'restaurant_id' || jsonb_build_object('employee_name', em.name,
        'paid_qty', (select coalesce(sum(pi.qty), 0) from payment_items pi where pi.item_id = i.id)) order by i.seq), '[]')
      from order_items i join employees em on em.id = i.created_by where i.account_id = a.id),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'kind', p.kind, 'method', p.method, 'mode', p.mode, 'amount_cents', p.amount_cents, 'created_at', p.created_at) order by p.seq), '[]')
      from payments p where p.account_id = a.id))
  from accounts a where a.id = p_account $$;

create function public.get_account(p_account uuid) returns jsonb language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('accounts.view');
begin
  if not exists (select 1 from accounts where id = p_account and restaurant_id = e.restaurant_id) then perform app.fail('NOT_FOUND', 'Conta não encontrada.'); end if;
  return app.account_json(p_account);
end $$;

-- Bloqueio de edição ----------------------------------------------------------
create function public.open_table(p_table uuid, p_session uuid) returns jsonb language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('service.use'); t dining_tables; a uuid; j jsonb;
begin
  t := app.lock_table(e, p_table);
  perform app.assert_free(p_table, p_session);
  insert into edit_locks values (p_table, e.restaurant_id, p_session, e.id, e.name, now() + app.lock_ttl())
  on conflict (table_id) do update set session_id = excluded.session_id, employee_id = excluded.employee_id, employee_name = excluded.employee_name, expires_at = excluded.expires_at;
  select id into a from accounts where table_id = p_table and status in ('open','partial','paid');
  j := app.account_json(a);
  if j is not null and not app.can('accounts.view') then j := j - 'payments'; end if;
  return jsonb_build_object('table', jsonb_build_object('id', t.id, 'name', t.name, 'kind', t.kind), 'account', j);
end $$;

create function public.renew_lock(p_table uuid, p_session uuid) returns boolean language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('service.use');
begin
  update edit_locks set expires_at = now() + app.lock_ttl()
  where table_id = p_table and session_id = p_session and employee_id = e.id and restaurant_id = e.restaurant_id and expires_at > now();
  return found;
end $$;

create function public.release_lock(p_table uuid, p_session uuid) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('service.use');
begin
  update edit_locks set expires_at = now() where table_id = p_table and session_id = p_session and restaurant_id = e.restaurant_id;
end $$;

-- Validação e preço das personalizações -----------------------------------------
-- p_sel: {"sections":2,"choices":[{"group","section","option","qty"}]}
create function app.price_options(p_name text, p_opt jsonb, p_sel jsonb) returns jsonb language plpgsql immutable set search_path = public, app, pg_temp as $$
declare g jsonb; o jsonb; s int; n int := 0; q int; tot int; used int := 0; extra int := 0; lines jsonb := '[]'; sec jsonb := nullif(p_opt -> 'sections', 'null'); ch jsonb := coalesce(p_sel -> 'choices', '[]'); lbl text;
begin
  if sec is not null then
    n := coalesce((p_sel ->> 'sections')::int, 1);
    if n not between 1 and jsonb_array_length(sec -> 'prices') then perform app.fail('INVALID_OPTIONS', p_name || ': número de secções inválido.'); end if;
    extra := (sec -> 'prices' ->> (n - 1))::int;
  end if;
  if exists (select 1 from jsonb_array_elements(ch) c where coalesce((c ->> 'qty')::int, 0) < 1) then perform app.fail('INVALID_OPTIONS', p_name || ': escolha inválida.'); end if;
  for s in 0 .. n loop
    for g in select value from jsonb_array_elements(p_opt -> 'groups') loop
      continue when ((g ->> 'scope') = 'section') <> (s > 0);
      lbl := case when s > 0 then (sec ->> 'label') || ' ' || s else null end; tot := 0;
      for o in select value from jsonb_array_elements(g -> 'options') loop
        select coalesce(sum((c ->> 'qty')::int), 0) into q from jsonb_array_elements(ch) c
          where c ->> 'group' = g ->> 'id' and c ->> 'option' = o ->> 'id' and coalesce((c ->> 'section')::int, 0) = s;
        continue when q = 0;
        if q > 1 and not (g ->> 'repeat')::boolean then perform app.fail('INVALID_OPTIONS', p_name || ': «' || (o ->> 'name') || '» não pode ser repetida.'); end if;
        tot := tot + q; used := used + q; extra := extra + q * (o ->> 'price_cents')::int;
        lines := lines || jsonb_build_object('section', lbl, 'group', g ->> 'name', 'option', o ->> 'name', 'qty', q, 'price_cents', (o ->> 'price_cents')::int);
      end loop;
      if tot < (g ->> 'min')::int or tot > (g ->> 'max')::int then
        perform app.fail('INVALID_OPTIONS', p_name || ': escolha entre ' || (g ->> 'min') || ' e ' || (g ->> 'max') || ' em «' || coalesce(lbl || ' — ', '') || (g ->> 'name') || '».');
      end if;
    end loop;
  end loop;
  if used <> (select coalesce(sum((c ->> 'qty')::int), 0) from jsonb_array_elements(ch) c) then perform app.fail('INVALID_OPTIONS', p_name || ': as opções do produto mudaram. Remova o item e adicione-o novamente.'); end if;
  return jsonb_build_object('extra_cents', extra, 'lines', case when sec is not null then jsonb_build_array(jsonb_build_object('section', null, 'group', (sec ->> 'label') || 's', 'option', n::text, 'qty', 1, 'price_cents', (sec -> 'prices' ->> (n - 1))::int)) else '[]' end || lines);
end $$;

-- Texto das personalizações para talões e documentos.
create function app.option_lines(p jsonb) returns jsonb language sql immutable as $$
  select coalesce(jsonb_agg(coalesce(x ->> 'section' || ' - ', '') || (x ->> 'group') || ': ' || (x ->> 'option') || case when (x ->> 'qty')::int > 1 then ' x' || (x ->> 'qty') else '' end order by n), '[]')
  from jsonb_array_elements(p) with ordinality t(x, n) $$;

create function app.place(a public.accounts) returns text language sql immutable as $$
  select case a.kind when 'takeaway' then 'TAKEAWAY - ' || a.table_name else a.table_name end $$;

-- Guardar pedido ------------------------------------------------------------------
-- Idempotente por p_batch: repetir devolve o resultado original sem duplicar itens nem talões.
create function public.save_order(p_table uuid, p_session uuid, p_batch uuid, p_items jsonb) returns jsonb language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('service.use'); t dining_tables; a accounts; b order_batches; it jsonb; pr products; po jsonb; u int; job uuid; r restaurants; q int; cnt int := 0; val bigint := 0; is_new boolean := false;
begin
  t := app.lock_table(e, p_table);
  select * into b from order_batches where id = p_batch;
  if b.id is not null then
    if b.restaurant_id <> e.restaurant_id then perform app.fail('CONFLICT', 'Identificador inválido.'); end if;
    update edit_locks set expires_at = now() where table_id = p_table and session_id = p_session;
    return jsonb_build_object('duplicate', true, 'account_id', b.account_id, 'print_job_id', b.print_job_id,
      'item_ids', (select jsonb_agg(id order by seq) from order_items where batch_id = b.id));
  end if;
  perform app.assert_free(p_table, p_session);
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 200 then perform app.fail('INVALID', 'O pedido não tem itens.'); end if;

  select * into a from accounts where table_id = p_table and status in ('open','partial','paid') for update;
  if a.id is null then
    update restaurants set account_counter = account_counter + 1 where id = e.restaurant_id returning * into r;
    insert into accounts (restaurant_id, number, table_id, table_name, kind, opened_by)
    values (e.restaurant_id, r.account_counter, t.id, t.name, t.kind, e.id) returning * into a;
    is_new := true;
  else
    select * into r from restaurants where id = e.restaurant_id;
  end if;

  for it in select value from jsonb_array_elements(p_items) loop
    select p.* into pr from products p where p.id = (it ->> 'product_id')::uuid and p.restaurant_id = e.restaurant_id for share;
    if pr.id is null then perform app.fail('PRODUCT_GONE', 'O produto «' || coalesce(it ->> 'name', '?') || '» já não existe no catálogo. Remova-o do pedido.'); end if;
    q := (it ->> 'qty')::int;
    if q is null or q not between 1 and 999 then perform app.fail('INVALID', pr.name || ': quantidade inválida.'); end if;
    po := app.price_options(pr.name, pr.options, coalesce(it -> 'selections', '{}'));
    u := pr.price_cents + (po ->> 'extra_cents')::int;
    if u is distinct from (it ->> 'unit_cents')::int then
      perform app.fail('PRICE_CHANGED', 'O preço de «' || pr.name || '» mudou para ' || app.eur(u) || '. Remova o item e adicione-o novamente.');
    end if;
    insert into order_items (id, restaurant_id, account_id, origin_account_id, batch_id, product_id, name, category_name, qty, catalog_price_cents, original_unit_cents, unit_cents, options, notes, kitchen, created_by)
    values ((it ->> 'id')::uuid, e.restaurant_id, a.id, a.id, p_batch, pr.id, pr.name, (select name from categories where id = pr.category_id), q, pr.price_cents, u, u, po -> 'lines', left(app.blank(it ->> 'notes'), 300), pr.kitchen, e.id);
    cnt := cnt + q; val := val + q::bigint * u;
  end loop;

  if exists (select 1 from order_items where batch_id = p_batch and kitchen) then
    job := app.new_print_job(e.restaurant_id, a.id, 'kitchen', 'kitchen', 'batch:' || p_batch, jsonb_build_object(
      'type', 'kitchen', 'place', app.place(a)) || app.stamp(r.timezone) || jsonb_build_object('items',
      (select jsonb_agg(jsonb_build_object('qty', qty, 'name', name, 'options', app.option_lines(options), 'notes', notes) order by seq) from order_items where batch_id = p_batch and kitchen)));
    update order_items set print_job_id = job where batch_id = p_batch and kitchen;
  end if;
  insert into order_batches values (p_batch, e.restaurant_id, a.id, e.id, job);
  a := app.recalc(a.id);
  update edit_locks set expires_at = now() where table_id = p_table and session_id = p_session;

  if is_new then perform app.log(e, 'account_opened', a.id, 'Conta n.º ' || a.number || ' aberta — ' || app.place(a)); end if;
  perform app.log(e, 'order', a.id, app.place(a) || ': ' || cnt || case when cnt = 1 then ' item' else ' itens' end, val, jsonb_build_object('itens',
    (select jsonb_agg(jsonb_build_object('nome', name, 'quantidade', qty, 'preço', app.eur(unit_cents), 'personalizações', app.option_lines(options), 'notas', notes) order by seq) from order_items where batch_id = p_batch),
    'total da conta', app.eur(a.total_cents)));
  return jsonb_build_object('duplicate', false, 'account_id', a.id, 'print_job_id', job,
    'print_status', (select status from print_jobs where id = job),
    'item_ids', (select jsonb_agg(id order by seq) from order_items where batch_id = p_batch));
end $$;

-- Verificação após falha de rede: diz o que o servidor já registou, sem repetir nada.
create function public.operation_status(p_id uuid) returns jsonb language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('service.use'); r jsonb;
begin
  select jsonb_build_object('kind', 'batch', 'account_id', b.account_id, 'item_ids', (select jsonb_agg(id order by seq) from order_items where batch_id = b.id))
    into r from order_batches b where b.id = p_id and b.restaurant_id = e.restaurant_id;
  if r is null then
    select jsonb_build_object('kind', 'payment', 'account_id', p.account_id, 'amount_cents', p.amount_cents, 'method', p.method)
      into r from payments p where p.id = p_id and p.restaurant_id = e.restaurant_id;
  end if;
  return r;
end $$;

-- Operações sobre contas -------------------------------------------------------------
create function app.lock_account(e public.employees, p_account uuid, p_session uuid) returns public.accounts language plpgsql security definer set search_path = public, app, pg_temp as $$
declare a accounts; t uuid;
begin
  select table_id into t from accounts where id = p_account and restaurant_id = e.restaurant_id;
  if t is not null then perform 1 from dining_tables where id = t for update; end if;
  select * into a from accounts where id = p_account and restaurant_id = e.restaurant_id for update;
  if a.id is null then perform app.fail('NOT_FOUND', 'Conta não encontrada.'); end if;
  if a.status in ('finalized','merged') then perform app.fail('ACCOUNT_CLOSED', 'Esta conta já está fechada.'); end if;
  if a.table_id is distinct from t then perform app.fail('CONFLICT', 'A conta mudou de mesa. Atualize e tente novamente.'); end if;
  perform app.assert_free(a.table_id, p_session);
  return a;
end $$;

create function public.cancel_item(p_id uuid, p_item uuid, p_qty int, p_reason text, p_session uuid) returns jsonb language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('items.cancel'); a accounts; i order_items; c item_cancellations; job uuid; tz text;
begin
  select * into i from order_items where id = p_item and restaurant_id = e.restaurant_id;
  if i.id is null then perform app.fail('NOT_FOUND', 'Item não encontrado.'); end if;
  select * into c from item_cancellations where id = p_id;
  if c.id is not null and c.item_id = p_item then return app.account_json(i.account_id); end if;
  a := app.lock_account(e, i.account_id, p_session);
  select * into i from order_items where id = p_item for update;
  -- Repete a verificação já com a conta bloqueada (pedidos simultâneos com o mesmo id).
  if exists (select 1 from item_cancellations where id = p_id and item_id = p_item) then return app.account_json(a.id); end if;
  if p_qty is null or p_qty < 1 or p_qty > i.qty - i.cancelled_qty then perform app.fail('INVALID', 'Quantidade a cancelar inválida.'); end if;
  if i.print_job_id is not null then
    select timezone into tz from restaurants where id = e.restaurant_id;
    job := app.new_print_job(e.restaurant_id, a.id, 'cancellation', 'kitchen', 'cancel:' || p_id, jsonb_build_object('type', 'cancellation', 'place', app.place(a)) || app.stamp(tz)
      || jsonb_build_object('items', jsonb_build_array(jsonb_build_object('qty', p_qty, 'name', i.name, 'options', app.option_lines(i.options), 'notes', i.notes))));
  end if;
  insert into item_cancellations (id, restaurant_id, item_id, qty, reason, print_job_id, created_by) values (p_id, e.restaurant_id, p_item, p_qty, left(app.blank(p_reason), 200), job, e.id);
  update order_items set cancelled_qty = cancelled_qty + p_qty, status = case when cancelled_qty + p_qty = qty then 'cancelled' else 'saved' end where id = p_item;
  a := app.recalc(a.id);
  perform app.log(e, 'cancellation', a.id, app.place(a) || ': cancelado ' || p_qty || ' × ' || i.name, p_qty::bigint * i.unit_cents,
    jsonb_build_object('motivo', app.blank(p_reason), 'personalizações', app.option_lines(i.options), 'notas', i.notes, 'enviado para a cozinha', i.print_job_id is not null, 'total da conta', app.eur(a.total_cents)));
  return app.account_json(a.id);
end $$;

create function public.change_item_price(p_id uuid, p_item uuid, p_unit_cents int, p_reason text, p_session uuid) returns jsonb language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('items.price'); a accounts; i order_items;
begin
  select * into i from order_items where id = p_item and restaurant_id = e.restaurant_id;
  if i.id is null then perform app.fail('NOT_FOUND', 'Item não encontrado.'); end if;
  if exists (select 1 from price_changes where id = p_id and item_id = p_item) then return app.account_json(i.account_id); end if;
  a := app.lock_account(e, i.account_id, p_session);
  select * into i from order_items where id = p_item for update;
  if exists (select 1 from price_changes where id = p_id and item_id = p_item) then return app.account_json(a.id); end if;
  if i.status = 'cancelled' then perform app.fail('INVALID', 'O item está cancelado.'); end if;
  if p_unit_cents is null or p_unit_cents not between 0 and 10000000 then perform app.fail('INVALID', 'Preço inválido.'); end if;
  if p_unit_cents = i.unit_cents then return app.account_json(a.id); end if;
  insert into price_changes (id, restaurant_id, item_id, old_unit_cents, new_unit_cents, reason, created_by) values (p_id, e.restaurant_id, p_item, i.unit_cents, p_unit_cents, left(app.blank(p_reason), 200), e.id);
  update order_items set unit_cents = p_unit_cents where id = p_item;
  a := app.recalc(a.id);
  perform app.log(e, 'price_change', a.id, app.place(a) || ': preço de ' || i.name || ' alterado de ' || app.eur(i.unit_cents) || ' para ' || app.eur(p_unit_cents), p_unit_cents,
    jsonb_build_object('motivo', app.blank(p_reason), 'preço original', app.eur(i.original_unit_cents), 'quantidade', i.qty - i.cancelled_qty, 'total da conta', app.eur(a.total_cents)));
  return app.account_json(a.id);
end $$;

create function public.set_discount(p_account uuid, p_cents bigint, p_reason text, p_session uuid) returns jsonb language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('discounts.apply'); a accounts; old bigint;
begin
  a := app.lock_account(e, p_account, p_session); old := a.discount_cents;
  if p_cents is null or p_cents < 0 or p_cents > a.gross_cents then perform app.fail('INVALID', 'O desconto não pode exceder o valor dos itens.'); end if;
  if p_cents = old then return app.account_json(a.id); end if;
  update accounts set discount_cents = p_cents where id = a.id;
  a := app.recalc(a.id);
  perform app.log(e, 'discount', a.id, app.place(a) || case when p_cents = 0 then ': desconto removido' else ': desconto de ' || app.eur(p_cents) end, p_cents,
    jsonb_build_object('motivo', app.blank(p_reason), 'desconto anterior', app.eur(old), 'total da conta', app.eur(a.total_cents)));
  return app.account_json(a.id);
end $$;

-- Valor a cobrar por um conjunto de itens, com o desconto da conta repartido proporcionalmente.
create function app.quote_items(a public.accounts, p_items jsonb) returns table (item_id uuid, qty int, amount bigint) language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare n int; rest int; s bigint; bal bigint := a.total_cents - a.paid_cents;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then perform app.fail('INVALID', 'Selecione pelo menos um item.'); end if;
  if (select count(*) <> count(distinct x.id) from jsonb_to_recordset(p_items) x(id uuid, qty int)) then perform app.fail('INVALID', 'Itens repetidos na seleção.'); end if;
  select count(*) into n from jsonb_to_recordset(p_items) x(id uuid, qty int) join order_items i on i.id = x.id and i.account_id = a.id
    where x.qty between 1 and i.qty - i.cancelled_qty - (select coalesce(sum(pi.qty), 0) from payment_items pi where pi.item_id = i.id);
  if n <> jsonb_array_length(p_items) then perform app.fail('ITEM_ALREADY_PAID', 'Um dos itens selecionados já foi pago ou cancelado. Atualize a conta.'); end if;
  select sum(round(x.qty::numeric * i.unit_cents * a.total_cents / greatest(a.gross_cents, 1))) into s
    from jsonb_to_recordset(p_items) x(id uuid, qty int) join order_items i on i.id = x.id;
  select coalesce(sum(greatest(i.qty - i.cancelled_qty - (select coalesce(sum(pi.qty), 0) from payment_items pi where pi.item_id = i.id), 0)), 0)
    - (select sum(x.qty) from jsonb_to_recordset(p_items) x(id uuid, qty int)) into rest from order_items i where i.account_id = a.id;
  -- Último grupo de itens: absorve os cêntimos de arredondamento. Nunca excede o saldo.
  if s > bal or (rest = 0 and bal - s <= (select count(*) from order_items i where i.account_id = a.id)) then s := bal; end if;
  return query
    with l as (select i.id, x.qty as q, i.seq, round(x.qty::numeric * i.unit_cents * a.total_cents / greatest(a.gross_cents, 1))::bigint as v
               from jsonb_to_recordset(p_items) x(id uuid, qty int) join order_items i on i.id = x.id),
         c as (select l.*, coalesce(sum(v) over (order by l.seq rows between unbounded preceding and 1 preceding), 0) as before, row_number() over (order by l.seq desc) as rn from l)
    select c.id, c.q, (case when c.rn = 1 then greatest(s - c.before, 0) else least(c.v, greatest(s - c.before, 0)) end)::bigint from c;
end $$;

create function public.register_payment(p_id uuid, p_account uuid, p_method text, p_mode text, p_amount_cents bigint, p_items jsonb, p_session uuid) returns jsonb language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('payments.register'); a accounts; p payments; bal bigint; q bigint;
begin
  if p_id is null then perform app.fail('INVALID', 'Falta o identificador do pagamento.'); end if;
  perform pg_advisory_xact_lock(hashtext(p_id::text));  -- cliques repetidos esperam pelo primeiro
  select * into p from payments where id = p_id;
  if p.id is not null then
    if p.restaurant_id <> e.restaurant_id or p.origin_account_id <> p_account and p.account_id <> p_account or p.amount_cents <> p_amount_cents or p.method <> p_method then
      perform app.fail('CONFLICT', 'Este identificador já foi usado noutro pagamento.');
    end if;
    return jsonb_build_object('duplicate', true, 'payment_id', p.id, 'account', app.account_json(p.account_id));
  end if;
  if p_method is null or p_method not in ('cash','card') then perform app.fail('INVALID', 'Método de pagamento inválido.'); end if;
  if p_mode is null or p_mode not in ('total','amount','people','items') then perform app.fail('INVALID', 'Modo de pagamento inválido.'); end if;
  a := app.lock_account(e, p_account, p_session);
  bal := a.total_cents - a.paid_cents;
  if p_amount_cents is null or p_amount_cents <= 0 then perform app.fail('INVALID', 'Montante inválido.'); end if;
  if p_amount_cents > bal then perform app.fail('EXCEEDS_BALANCE', 'O montante excede o saldo em dívida (' || app.eur(bal) || ').'); end if;
  if p_mode = 'total' and p_amount_cents <> bal then perform app.fail('BALANCE_CHANGED', 'O saldo mudou para ' || app.eur(bal) || '. Confirme novamente.'); end if;
  if p_mode = 'items' then
    select sum(amount) into q from app.quote_items(a, p_items);
    if q <> p_amount_cents then perform app.fail('BALANCE_CHANGED', 'O valor dos itens é agora ' || app.eur(q) || '. Confirme novamente.'); end if;
  end if;
  insert into payments (id, restaurant_id, account_id, origin_account_id, method, mode, amount_cents, balance_after_cents, created_by)
  values (p_id, e.restaurant_id, a.id, a.id, p_method, p_mode, p_amount_cents, bal - p_amount_cents, e.id);
  if p_mode = 'items' then
    insert into payment_items select p_id, x.item_id, e.restaurant_id, x.qty, x.amount from app.quote_items(a, p_items) x;
  end if;
  a := app.recalc(a.id);
  perform app.log(e, 'payment', a.id, app.place(a) || ': ' || case p_method when 'cash' then 'dinheiro' else 'cartão' end, p_amount_cents, jsonb_build_object(
    'parcial', a.paid_cents < a.total_cents, 'método', case p_method when 'cash' then 'Dinheiro' else 'Cartão' end,
    'total da conta', app.eur(a.total_cents), 'já pago', app.eur(a.paid_cents), 'saldo pendente', app.eur(a.total_cents - a.paid_cents),
    'itens', (select jsonb_agg(jsonb_build_object('nome', i.name, 'quantidade', pi.qty, 'valor', app.eur(pi.amount_cents)) order by i.seq) from payment_items pi join order_items i on i.id = pi.item_id where pi.payment_id = p_id)));
  return jsonb_build_object('duplicate', false, 'payment_id', p_id, 'account', app.account_json(a.id));
end $$;

-- Devolução: só do excedente criado por um cancelamento, desconto ou correção posterior ao pagamento.
create function public.register_refund(p_id uuid, p_account uuid, p_method text, p_amount_cents bigint, p_session uuid) returns jsonb language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('payments.register'); a accounts; p payments;
begin
  perform pg_advisory_xact_lock(hashtext(p_id::text));
  select * into p from payments where id = p_id and restaurant_id = e.restaurant_id;
  if p.id is not null then
    if p.kind <> 'refund' or p.amount_cents <> p_amount_cents then perform app.fail('CONFLICT', 'Este identificador já foi usado noutra operação.'); end if;
    return jsonb_build_object('duplicate', true, 'payment_id', p.id, 'account', app.account_json(p.account_id));
  end if;
  a := app.lock_account(e, p_account, p_session);
  if p_method is null or p_method not in ('cash','card') then perform app.fail('INVALID', 'Método inválido.'); end if;
  if p_amount_cents is null or p_amount_cents <= 0 or p_amount_cents > a.paid_cents - a.total_cents then perform app.fail('INVALID', 'Só é possível devolver o valor pago em excesso.'); end if;
  insert into payments (id, restaurant_id, account_id, origin_account_id, kind, method, mode, amount_cents, balance_after_cents, created_by)
  values (p_id, e.restaurant_id, a.id, a.id, 'refund', p_method, 'refund', p_amount_cents, a.total_cents - a.paid_cents + p_amount_cents, e.id);
  a := app.recalc(a.id);
  perform app.log(e, 'refund', a.id, app.place(a) || ': devolução em ' || case p_method when 'cash' then 'dinheiro' else 'cartão' end, p_amount_cents, jsonb_build_object('saldo', app.eur(a.total_cents - a.paid_cents)));
  return jsonb_build_object('duplicate', false, 'payment_id', p_id, 'account', app.account_json(a.id));
end $$;

create function public.finalize_account(p_account uuid, p_session uuid) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('accounts.finalize'); a accounts;
begin
  if exists (select 1 from accounts where id = p_account and restaurant_id = e.restaurant_id and status = 'finalized') then return; end if;
  a := app.lock_account(e, p_account, p_session);
  a := app.recalc(a.id);
  if a.paid_cents <> a.total_cents then perform app.fail('BALANCE_PENDING', 'A conta não pode ser finalizada: saldo de ' || app.eur(a.total_cents - a.paid_cents) || '.'); end if;
  update accounts set status = 'finalized', finalized_at = now(), finalized_by = e.id where id = a.id;
  update edit_locks set expires_at = now() where table_id = a.table_id;
  perform app.log(e, 'account_finalized', a.id, 'Conta n.º ' || a.number || ' finalizada — ' || app.place(a), a.total_cents, jsonb_build_object(
    'total', app.eur(a.total_cents), 'desconto', app.eur(a.gross_cents - a.total_cents),
    'pagamentos', (select jsonb_agg(jsonb_build_object('método', case method when 'cash' then 'Dinheiro' else 'Cartão' end, 'tipo', case kind when 'refund' then 'Devolução' else 'Pagamento' end, 'valor', app.eur(amount_cents)) order by seq) from payments where account_id = a.id)));
end $$;

-- Transferir ou juntar. Os registos mudam de conta sem serem copiados, por isso nada conta duas vezes.
create function public.move_account(p_account uuid, p_table uuid, p_merge boolean, p_session uuid) returns jsonb language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('accounts.move'); a accounts; b accounts; t dining_tables; src uuid; snap jsonb; from_place text;
begin
  select * into a from accounts where id = p_account and restaurant_id = e.restaurant_id;
  if a.id is null then perform app.fail('NOT_FOUND', 'Conta não encontrada.'); end if;
  -- Repetição de um pedido já concluído.
  if a.table_id = p_table and a.status in ('open','partial','paid') then return app.account_json(a.id); end if;
  if a.status = 'merged' and exists (select 1 from accounts where id = a.merged_into and table_id = p_table) then return app.account_json(a.merged_into); end if;
  src := a.table_id;
  perform 1 from dining_tables where id in (src, p_table) and restaurant_id = e.restaurant_id order by id for update;
  select * into t from dining_tables where id = p_table and restaurant_id = e.restaurant_id;
  if t.id is null then perform app.fail('NOT_FOUND', 'Mesa de destino não encontrada.'); end if;
  a := app.lock_account(e, p_account, p_session);
  if a.table_id is distinct from src then perform app.fail('CONFLICT', 'A conta mudou de mesa. Atualize e tente novamente.'); end if;
  perform app.assert_free(p_table, p_session);
  from_place := app.place(a);
  select * into b from accounts where table_id = p_table and status in ('open','partial','paid') for update;
  if b.id is null then
    update accounts set table_id = t.id, table_name = t.name, kind = t.kind where id = a.id returning * into a;
    perform app.log(e, 'transfer', a.id, 'Conta n.º ' || a.number || ' transferida de ' || from_place || ' para ' || app.place(a), a.total_cents);
    return app.account_json(a.id);
  end if;
  if not coalesce(p_merge, false) then perform app.fail('TARGET_OCCUPIED', 'A mesa ' || t.name || ' já tem uma conta aberta.'); end if;
  snap := app.account_json(a.id);
  update order_items set account_id = b.id where account_id = a.id;
  update payments set account_id = b.id where account_id = a.id;
  update print_jobs set account_id = b.id where account_id = a.id;
  update accounts set discount_cents = (b.gross_cents - b.total_cents) + (a.gross_cents - a.total_cents) where id = b.id;
  update accounts set status = 'merged', merged_into = b.id, gross_cents = 0, discount_cents = 0, total_cents = 0, paid_cents = 0 where id = a.id;
  b := app.recalc(b.id);
  perform app.log(e, 'merge', b.id, 'Conta n.º ' || a.number || ' (' || from_place || ') junta à conta n.º ' || b.number || ' (' || app.place(b) || ')', b.total_cents,
    jsonb_build_object('conta de origem', jsonb_build_object('número', a.number, 'total', app.eur(a.total_cents), 'pago', app.eur(a.paid_cents), 'desconto', app.eur(a.gross_cents - a.total_cents), 'itens', jsonb_array_length(snap -> 'items')), 'total após junção', app.eur(b.total_cents)));
  return app.account_json(b.id);
end $$;
