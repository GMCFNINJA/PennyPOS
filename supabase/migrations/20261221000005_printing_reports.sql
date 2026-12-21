-- PennyPOS 5/6 — impressão, documentos, histórico, relatórios e exportação.

create function app.stamp(p_tz text) returns jsonb language sql stable as $$
  select jsonb_build_object('date', to_char(now() at time zone p_tz, 'DD/MM/YYYY'), 'time', to_char(now() at time zone p_tz, 'HH24:MI:SS')) $$;

-- Impressoras -------------------------------------------------------------------
create function app.store_printers(p_restaurant uuid, p jsonb) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
begin
  delete from printers where restaurant_id = p_restaurant;
  insert into printers (restaurant_id, target, connection, address, columns)
  select p_restaurant, x.target, x.connection, btrim(x.address), coalesce(x.columns, 42)
  from jsonb_to_recordset(p) x(target text, connection text, address text, columns int) where app.blank(x.address) is not null;
end $$;

create function public.save_printers(p jsonb) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('printers.manage');
begin
  perform app.store_printers(e.restaurant_id, p);
  perform app.log(e, 'settings', null, 'Impressoras alteradas', null, jsonb_build_object('impressoras', p));
end $$;

create function public.load_printers() returns jsonb language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('printers.manage');
begin
  return jsonb_build_object(
    'printers', (select coalesce(jsonb_agg(to_jsonb(p) - 'restaurant_id'), '[]') from printers p where restaurant_id = e.restaurant_id),
    'bridge_seen_at', (select max(last_seen_at) from devices where restaurant_id = e.restaurant_id and kind = 'bridge' and revoked_at is null));
end $$;

-- Trabalhos ----------------------------------------------------------------------
-- 'created' = registado, sem impressora configurada; 'queued' = à espera da ponte de impressão.
create function app.new_print_job(p_restaurant uuid, p_account uuid, p_kind text, p_target text, p_key text, p_payload jsonb) returns uuid language plpgsql security definer set search_path = public, app, pg_temp as $$
declare i uuid;
begin
  insert into print_jobs (restaurant_id, account_id, kind, target, dedupe_key, payload, status)
  values (p_restaurant, p_account, p_kind, p_target, p_key, p_payload,
    case when exists (select 1 from printers where restaurant_id = p_restaurant and target = p_target) then 'queued' else 'created' end)
  on conflict (restaurant_id, dedupe_key) do nothing returning id into i;
  if i is null then select id into i from print_jobs where restaurant_id = p_restaurant and dedupe_key = p_key; end if;
  return i;
end $$;

create function public.test_print(p_id uuid, p_target text) returns uuid language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('printers.manage'); tz text;
begin
  if not exists (select 1 from printers where restaurant_id = e.restaurant_id and target = p_target) then perform app.fail('NO_PRINTER', 'Configure e guarde esta impressora antes de testar.'); end if;
  select timezone into tz from restaurants where id = e.restaurant_id;
  return app.new_print_job(e.restaurant_id, null, 'test', p_target, 'test:' || p_id, jsonb_build_object('type', 'test', 'place', case p_target when 'kitchen' then 'COZINHA' else 'BALCÃO' end) || app.stamp(tz));
end $$;

create function public.list_print_jobs(p_account uuid default null) returns jsonb language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('service.use');
begin
  return (select coalesce(jsonb_agg(x order by x.created_at desc), '[]') from (
    select id, account_id, kind, target, status, attempts, last_error, created_at, updated_at,
      case when kind = 'document' and not app.can('accounts.view') then jsonb_build_object('type', 'account', 'place', payload -> 'place') else payload end as payload
    from print_jobs where restaurant_id = e.restaurant_id and (p_account is null or account_id = p_account) order by created_at desc limit 60) x);
end $$;

-- Falhado/criado → nova tentativa do mesmo talão. Enviado/confirmado → reimpressão (exige permissão).
-- Se já estiver na fila não faz nada, pelo que cliques repetidos não imprimem duas vezes.
create function public.retry_print(p_job uuid) returns text language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('service.use'); j print_jobs; s text;
begin
  select * into j from print_jobs where id = p_job and restaurant_id = e.restaurant_id for update;
  if j.id is null then perform app.fail('NOT_FOUND', 'Trabalho de impressão não encontrado.'); end if;
  if j.status in ('queued','repeated') then return j.status; end if;
  if not exists (select 1 from printers where restaurant_id = e.restaurant_id and target = j.target) then perform app.fail('NO_PRINTER', 'Não existe impressora configurada para este destino.'); end if;
  if j.status in ('sent','confirmed') then perform app.require('print.reprint'); s := 'repeated'; else s := 'queued'; end if;
  update print_jobs set status = s, last_error = null, updated_at = now() where id = j.id;
  perform app.log(e, case s when 'repeated' then 'reprint' else 'print_retry' end, j.account_id,
    case s when 'repeated' then 'Reimpressão: ' else 'Nova tentativa de impressão: ' end || case j.kind when 'kitchen' then 'talão de cozinha' when 'cancellation' then 'talão de cancelamento' when 'document' then 'documento de conta' else 'teste' end || coalesce(' — ' || (j.payload ->> 'place'), ''));
  return s;
end $$;

-- Ponte de impressão: autentica-se com o token do dispositivo, não com uma conta de utilizador.
create function public.bridge_poll(p_token text) returns jsonb language plpgsql security definer set search_path = public, app, pg_temp as $$
declare d devices := app.device(p_token, 'bridge'); out_jobs jsonb;
begin
  -- Sem resposta da ponte: o resultado é desconhecido. Marca falha em vez de repetir sozinho.
  with lost as (update print_jobs set status = 'failed', last_error = 'A ponte não confirmou o resultado. Verifique o papel antes de repetir.', updated_at = now()
    where restaurant_id = d.restaurant_id and status = 'sent' and updated_at < now() - interval '2 minutes'
      and exists (select 1 from print_attempts a where a.job_id = print_jobs.id and a.attempt = print_jobs.attempts and a.finished_at is null) returning id, attempts)
  update print_attempts a set status = 'failed', error = 'Sem resposta da ponte', finished_at = now() from lost where a.job_id = lost.id and a.attempt = lost.attempts;

  with pick as (select j.id, j.status = 'repeated' as reprint from print_jobs j join printers p on p.restaurant_id = j.restaurant_id and p.target = j.target
      where j.restaurant_id = d.restaurant_id and j.status in ('queued','repeated') order by j.created_at limit 5 for update of j skip locked),
    upd as (update print_jobs j set status = 'sent', attempts = attempts + 1, updated_at = now() from pick where j.id = pick.id returning j.*, pick.reprint),
    att as (insert into print_attempts (job_id, attempt, restaurant_id, reprint) select id, attempts, restaurant_id, reprint from upd)
  select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'attempt', u.attempts, 'reprint', u.reprint, 'payload', u.payload,
      'printer', jsonb_build_object('connection', p.connection, 'address', p.address, 'columns', p.columns),
      'logo', case when u.kind = 'document' then r.logo_bitmap end) order by u.created_at), '[]')
    into out_jobs from upd u join printers p on p.restaurant_id = u.restaurant_id and p.target = u.target join restaurants r on r.id = u.restaurant_id;
  return jsonb_build_object('jobs', out_jobs);
end $$;

create function public.bridge_report(p_token text, p_job uuid, p_attempt int, p_status text, p_error text) returns void language plpgsql security definer set search_path = public, app, pg_temp as $$
declare d devices := app.device(p_token, 'bridge');
begin
  if p_status not in ('sent','confirmed','failed') then perform app.fail('INVALID', 'Estado inválido.'); end if;
  update print_attempts set status = p_status, error = left(p_error, 300), finished_at = now()
  where job_id = p_job and attempt = p_attempt and restaurant_id = d.restaurant_id and finished_at is null;
  if found then
    update print_jobs set status = p_status, last_error = left(p_error, 300), updated_at = now() where id = p_job and attempts = p_attempt;
  end if;
end $$;

-- Documentos de conta ------------------------------------------------------------------
create function app.document(p_account uuid, p_payment uuid) returns jsonb language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare a accounts; r restaurants; p payments;
begin
  select * into a from accounts where id = p_account; select * into r from restaurants where id = a.restaurant_id;
  if p_payment is not null then
    select * into p from payments where id = p_payment and account_id = p_account;
    if p.id is null then perform app.fail('NOT_FOUND', 'Pagamento não encontrado.'); end if;
  end if;
  return jsonb_build_object('type', 'account',
    'title', case when p.kind = 'refund' then 'DOCUMENTO DE DEVOLUÇÃO' when p.id is not null then 'DOCUMENTO DE PAGAMENTO'
      when a.paid_cents = 0 then 'DOCUMENTO DE CONSULTA — NÃO COMPROVA PAGAMENTO'
      when a.paid_cents < a.total_cents then 'RESUMO DE PAGAMENTOS — SALDO POR PAGAR' else 'RESUMO DE PAGAMENTOS' end,
    'restaurant', jsonb_build_object('name', r.name, 'logo_url', r.logo_url, 'phone', r.phone, 'email', r.contact_email, 'address', r.address),
    'place', app.place(a), 'number', a.number) || app.stamp(r.timezone) || jsonb_build_object(
    'items', (select coalesce(jsonb_agg(jsonb_build_object('qty', qty - cancelled_qty, 'name', name, 'options', app.option_lines(options), 'notes', notes, 'unit_cents', unit_cents, 'subtotal_cents', (qty - cancelled_qty)::bigint * unit_cents) order by seq), '[]') from order_items where account_id = a.id and status = 'saved'),
    'gross_cents', a.gross_cents, 'discount_cents', a.gross_cents - a.total_cents, 'total_cents', a.total_cents, 'paid_cents', a.paid_cents, 'balance_cents', a.total_cents - a.paid_cents,
    'payment', case when p.id is not null then jsonb_build_object('kind', p.kind, 'method', p.method, 'amount_cents', p.amount_cents, 'time', to_char(p.created_at at time zone r.timezone, 'DD/MM/YYYY HH24:MI:SS'),
      'items', (select jsonb_agg(jsonb_build_object('qty', pi.qty, 'name', i.name, 'amount_cents', pi.amount_cents) order by i.seq) from payment_items pi join order_items i on i.id = pi.item_id where pi.payment_id = p.id)) end,
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'method', method, 'amount_cents', amount_cents, 'time', to_char(created_at at time zone r.timezone, 'DD/MM HH24:MI')) order by seq), '[]') from payments where account_id = a.id),
    'version', app.version());
end $$;

create function public.get_document(p_account uuid, p_payment uuid default null) returns jsonb language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('accounts.view');
begin
  if not exists (select 1 from accounts where id = p_account and restaurant_id = e.restaurant_id) then perform app.fail('NOT_FOUND', 'Conta não encontrada.'); end if;
  return app.document(p_account, p_payment);
end $$;

create function public.print_document(p_id uuid, p_account uuid, p_payment uuid default null) returns jsonb language plpgsql security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('accounts.view'); j uuid; d jsonb; isnew boolean;
begin
  if not exists (select 1 from accounts where id = p_account and restaurant_id = e.restaurant_id) then perform app.fail('NOT_FOUND', 'Conta não encontrada.'); end if;
  d := app.document(p_account, p_payment);
  isnew := not exists (select 1 from print_jobs where restaurant_id = e.restaurant_id and dedupe_key = 'doc:' || p_id);
  j := app.new_print_job(e.restaurant_id, p_account, 'document', 'counter', 'doc:' || p_id, d);
  if isnew then perform app.log(e, 'document', p_account, initcap(split_part(d ->> 'title', ' —', 1)) || ' — ' || (d ->> 'place'), (d ->> 'total_cents')::bigint); end if;
  return (select jsonb_build_object('id', id, 'status', status) from print_jobs where id = j);
end $$;

-- Histórico -----------------------------------------------------------------------------
create function public.list_history(p jsonb) returns jsonb language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('history.view'); tz text; srt text := coalesce(p ->> 'sort', 'at_desc');
begin
  select timezone into tz from restaurants where id = e.restaurant_id;
  return (select coalesce(jsonb_agg(to_jsonb(x) - 'rn' order by x.rn), '[]') from (
    select v.id, v.at, v.type, v.account_id, v.employee_name, v.summary, v.amount_cents, v.details, c.number as account_number, c.status as account_status,
      row_number() over (order by
        case when srt = 'at_asc' then v.id end asc, case when srt = 'amount_asc' then v.amount_cents end asc nulls last,
        case when srt = 'amount_desc' then v.amount_cents end desc nulls last, v.id desc) as rn
    from events v left join accounts a on a.id = v.account_id left join accounts c on c.id = coalesce(a.merged_into, a.id)
    where v.restaurant_id = e.restaurant_id
      and (app.blank(p ->> 'from') is null or v.at >= ((p ->> 'from')::date)::timestamp at time zone tz)
      and (app.blank(p ->> 'to') is null or v.at < ((p ->> 'to')::date + 1)::timestamp at time zone tz)
      and (app.blank(p ->> 'time_from') is null or (v.at at time zone tz)::time >= (p ->> 'time_from')::time)
      and (app.blank(p ->> 'time_to') is null or (v.at at time zone tz)::time < (p ->> 'time_to')::time + interval '1 minute' or (p ->> 'time_to') = '23:59')
      and (app.blank(p ->> 'min_cents') is null or v.amount_cents >= (p ->> 'min_cents')::bigint)
      and (app.blank(p ->> 'max_cents') is null or v.amount_cents <= (p ->> 'max_cents')::bigint)
      and (jsonb_array_length(coalesce(p -> 'types', '[]')) = 0 or (p -> 'types') ? v.type)
      and (app.blank(p ->> 'account_state') is null or (p ->> 'account_state') = 'open' and c.status in ('open','partial','paid') or c.status = p ->> 'account_state')
      and (app.blank(p ->> 'payment') is null or v.type = 'payment' and (v.details ->> 'parcial')::boolean = ((p ->> 'payment') = 'partial'))
      and (app.blank(p ->> 'account_id') is null or v.account_id = (p ->> 'account_id')::uuid)
    order by rn limit least(coalesce((p ->> 'limit')::int, 50), 5000) offset coalesce((p ->> 'offset')::int, 0)) x);
end $$;

-- Relatórios ------------------------------------------------------------------------------
-- Vendas, descontos, produtos e saldos: contas abertas no período, pelo valor atual (as juntas
-- ficam a zero porque os itens passaram para a conta de destino). Pagamentos: data do pagamento.
create function public.report(p_from date, p_to date) returns jsonb language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('reports.view'); tz text; t0 timestamptz; t1 timestamptz; hourly boolean := p_from = p_to;
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 800 then perform app.fail('INVALID', 'Intervalo de datas inválido.'); end if;
  select timezone into tz from restaurants where id = e.restaurant_id;
  t0 := p_from::timestamp at time zone tz; t1 := (p_to + 1)::timestamp at time zone tz;
  return (with a as (select * from accounts where restaurant_id = e.restaurant_id and opened_at >= t0 and opened_at < t1 and status <> 'merged'),
    i as (select o.*, (o.qty - o.cancelled_qty) as n from order_items o join a on a.id = o.account_id),
    p as (select * from payments where restaurant_id = e.restaurant_id and created_at >= t0 and created_at < t1),
    s as (select case kind when 'refund' then -amount_cents else amount_cents end as v, method, kind, balance_after_cents from p)
    select jsonb_build_object(
      'sold_cents', (select coalesce(sum(total_cents), 0) from a),
      'outstanding_cents', (select coalesce(sum(greatest(total_cents - paid_cents, 0)), 0) from a),
      'received_cents', (select coalesce(sum(v), 0) from s),
      'cash_cents', (select coalesce(sum(v), 0) from s where method = 'cash'),
      'card_cents', (select coalesce(sum(v), 0) from s where method = 'card'),
      'refund_cents', (select coalesce(-sum(v), 0) from s where kind = 'refund'),
      'accounts', (select count(*) from a), 'accounts_open', (select count(*) from a where status <> 'finalized'), 'accounts_finalized', (select count(*) from a where status = 'finalized'),
      'partial_count', (select count(*) from s where kind = 'payment' and balance_after_cents > 0), 'partial_cents', (select coalesce(sum(v), 0) from s where kind = 'payment' and balance_after_cents > 0),
      'discount_cents', (select coalesce(sum(gross_cents - total_cents), 0) from a), 'discount_count', (select count(*) from a where gross_cents > total_cents),
      'cancelled_count', (select coalesce(sum(cancelled_qty), 0) from i), 'cancelled_cents', (select coalesce(sum(cancelled_qty::bigint * unit_cents), 0) from i),
      'price_change_count', (select count(*) from price_changes c join i on i.id = c.item_id), 'price_change_cents', (select coalesce(sum(n * (unit_cents - original_unit_cents)::bigint), 0) from i),
      'products', (select coalesce(jsonb_agg(x order by x.qty desc, x.cents desc, x.name), '[]') from (select name, category_name as category, sum(n) as qty, sum(n * unit_cents::bigint) as cents from i where n > 0 group by 1, 2) x),
      'categories', (select coalesce(jsonb_agg(x order by x.cents desc), '[]') from (select category_name as name, sum(n) as qty, sum(n * unit_cents::bigint) as cents from i where n > 0 group by 1) x),
      'hourly', hourly,
      'series', (select jsonb_agg(jsonb_build_object('at', to_char(g, case when hourly then 'HH24:00' else 'YYYY-MM-DD' end),
          'sold_cents', (select coalesce(sum(total_cents), 0) from a where date_trunc(case when hourly then 'hour' else 'day' end, opened_at at time zone tz) = g),
          'received_cents', (select coalesce(sum(case kind when 'refund' then -amount_cents else amount_cents end), 0) from p where date_trunc(case when hourly then 'hour' else 'day' end, created_at at time zone tz) = g)) order by g)
        from generate_series(p_from::timestamp, (p_to + 1)::timestamp - interval '1 hour', case when hourly then interval '1 hour' else interval '1 day' end) g)));
end $$;

-- Exportação manual dos dados (não substitui uma cópia de segurança integral).
create function public.export_data(p_from date, p_to date) returns jsonb language plpgsql stable security definer set search_path = public, app, pg_temp as $$
declare e employees := app.require('reports.view'); tz text; t0 timestamptz; t1 timestamptz;
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 800 then perform app.fail('INVALID', 'Intervalo de datas inválido.'); end if;
  select timezone into tz from restaurants where id = e.restaurant_id;
  t0 := p_from::timestamp at time zone tz; t1 := (p_to + 1)::timestamp at time zone tz;
  return jsonb_build_object(
    'contas', (select coalesce(jsonb_agg(jsonb_build_object('numero', a.number, 'mesa', a.table_name, 'tipo', a.kind, 'estado', a.status, 'aberta_em', to_char(a.opened_at at time zone tz, 'YYYY-MM-DD HH24:MI:SS'), 'finalizada_em', to_char(a.finalized_at at time zone tz, 'YYYY-MM-DD HH24:MI:SS'),
        'bruto', a.gross_cents / 100.0, 'desconto', (a.gross_cents - a.total_cents) / 100.0, 'total', a.total_cents / 100.0, 'pago', a.paid_cents / 100.0, 'saldo', (a.total_cents - a.paid_cents) / 100.0, 'junta_a_conta', m.number) order by a.number), '[]')
      from accounts a left join accounts m on m.id = a.merged_into where a.restaurant_id = e.restaurant_id and a.opened_at >= t0 and a.opened_at < t1),
    'itens', (select coalesce(jsonb_agg(jsonb_build_object('conta', a.number, 'ordem', i.seq, 'data', to_char(i.created_at at time zone tz, 'YYYY-MM-DD HH24:MI:SS'), 'produto', i.name, 'categoria', i.category_name, 'quantidade', i.qty, 'cancelada', i.cancelled_qty,
        'preco_original', i.original_unit_cents / 100.0, 'preco_unitario', i.unit_cents / 100.0, 'subtotal', (i.qty - i.cancelled_qty) * i.unit_cents / 100.0,
        'personalizacoes', (select string_agg(l, '; ') from jsonb_array_elements_text(app.option_lines(i.options)) l), 'notas', i.notes) order by i.seq), '[]')
      from order_items i join accounts a on a.id = i.account_id where i.restaurant_id = e.restaurant_id and i.created_at >= t0 and i.created_at < t1),
    'pagamentos', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'conta', a.number, 'data', to_char(p.created_at at time zone tz, 'YYYY-MM-DD HH24:MI:SS'), 'tipo', case p.kind when 'refund' then 'Devolução' else 'Pagamento' end, 'metodo', case p.method when 'cash' then 'Dinheiro' else 'Cartão' end,
        'montante', case p.kind when 'refund' then -1 else 1 end * p.amount_cents / 100.0, 'saldo_apos', p.balance_after_cents / 100.0) order by p.seq), '[]')
      from payments p join accounts a on a.id = p.account_id where p.restaurant_id = e.restaurant_id and p.created_at >= t0 and p.created_at < t1),
    'produtos', (select coalesce(jsonb_agg(jsonb_build_object('produto', p.name, 'categoria', c.name, 'preco', p.price_cents / 100.0, 'cozinha', p.kitchen, 'imagem', p.image_url) order by c.position, p.name), '[]')
      from products p join categories c on c.id = p.category_id where p.restaurant_id = e.restaurant_id));
end $$;
