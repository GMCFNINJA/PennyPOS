-- PennyPOS 1/6 — tabelas, relações, índices e imutabilidade.
-- Todos os montantes são inteiros em cêntimos.

create schema if not exists app;
revoke all on schema app from public;

create table public.restaurants (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 80),
  logo_url text check (logo_url is null or logo_url ~* '^https?://'),
  logo_bitmap jsonb,                       -- versão 1-bit do logótipo para impressoras térmicas
  phone text, contact_email text, address text,
  timezone text not null default 'Europe/Lisbon',
  idle_minutes int not null default 10 check (idle_minutes between 1 and 240),
  account_counter bigint not null default 0,
  catalog_imported_at timestamptz,
  catalog_synced_at timestamptz,
  created_by uuid not null unique references auth.users(id),
  created_at timestamptz not null default now()
);

create table public.employees (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id),
  user_id uuid not null unique references auth.users(id),
  login_email text not null,
  name text not null check (length(btrim(name)) between 1 and 60),
  role text not null check (role in ('ADM2','ADM3')),
  active boolean not null default true,
  overrides jsonb not null default '{}',   -- {"permissão": true|false}
  created_at timestamptz not null default now()
);
create index on public.employees (restaurant_id);

create table public.role_permissions (
  restaurant_id uuid not null references public.restaurants(id),
  role text not null check (role in ('ADM2','ADM3')),
  permissions text[] not null,
  primary key (restaurant_id, role)
);

create table public.devices (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id),
  kind text not null check (kind in ('pos','bridge')),
  name text not null,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at timestamptz
);
create index on public.devices (restaurant_id);

create table public.pairing_codes (
  code_hash text primary key,
  restaurant_id uuid not null references public.restaurants(id),
  kind text not null check (kind in ('pos','bridge')),
  expires_at timestamptz not null
);

create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id),
  name text not null check (length(btrim(name)) between 1 and 40),
  position int not null default 0
);
create unique index on public.rooms (restaurant_id, lower(name));

create table public.dining_tables (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id),
  room_id uuid not null references public.rooms(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 30),
  kind text not null check (kind in ('physical','takeaway')),
  x numeric(5,2) not null default 0 check (x between 0 and 100),
  y numeric(5,2) not null default 0 check (y between 0 and 100)
);
create unique index on public.dining_tables (restaurant_id, lower(name));
create index on public.dining_tables (room_id);

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id),
  name text not null check (length(btrim(name)) between 1 and 40),
  position int not null default 0,
  is_ola boolean not null default false
);
create unique index on public.categories (restaurant_id, lower(name));
create unique index on public.categories (restaurant_id) where is_ola;

create table public.products (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id),
  category_id uuid not null references public.categories(id),
  name text not null check (length(btrim(name)) between 1 and 80),
  price_cents int not null check (price_cents between 0 and 10000000),
  image_url text check (image_url is null or image_url ~* '^https?://'),
  kitchen boolean not null default false,
  options jsonb not null default '{"sections":null,"groups":[]}'
);
create index on public.products (restaurant_id);
create index on public.products (category_id);

-- Cópia de referência do catálogo Olá: a criação de um restaurante não depende de HTTP.
create table public.catalog_reference (
  ref_key text primary key, name text not null, price_cents int not null, image_url text, position int not null
);

-- Registo da importação por restaurante. A chave primária impede duplicações,
-- mesmo que o produto tenha sido entretanto apagado ou renomeado.
create table public.catalog_imports (
  restaurant_id uuid not null references public.restaurants(id),
  ref_key text not null,
  product_id uuid references public.products(id) on delete set null,
  ref_name text not null, ref_price_cents int not null, ref_image_url text,
  imported_at timestamptz not null default now(),
  primary key (restaurant_id, ref_key)
);
create index on public.catalog_imports (product_id);

create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id),
  number bigint not null,
  table_id uuid references public.dining_tables(id) on delete set null,
  table_name text not null,
  kind text not null check (kind in ('physical','takeaway')),
  status text not null default 'open' check (status in ('open','partial','paid','finalized','merged')),
  gross_cents bigint not null default 0 check (gross_cents >= 0),
  discount_cents bigint not null default 0 check (discount_cents >= 0),
  total_cents bigint not null default 0 check (total_cents >= 0),
  paid_cents bigint not null default 0 check (paid_cents >= 0),
  merged_into uuid references public.accounts(id),
  opened_at timestamptz not null default now(),
  opened_by uuid references public.employees(id),
  finalized_at timestamptz,
  finalized_by uuid references public.employees(id),
  unique (restaurant_id, number),
  check (status <> 'finalized' or paid_cents = total_cents)
);
-- Garante uma única conta aberta por mesa.
create unique index accounts_one_open_per_table on public.accounts (table_id) where status in ('open','partial','paid');
create index on public.accounts (restaurant_id, opened_at);

create table public.edit_locks (
  table_id uuid primary key references public.dining_tables(id) on delete cascade,
  restaurant_id uuid not null references public.restaurants(id),
  session_id uuid not null,
  employee_id uuid not null references public.employees(id),
  employee_name text not null,
  expires_at timestamptz not null
);

create table public.print_jobs (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id),
  account_id uuid references public.accounts(id),
  kind text not null check (kind in ('kitchen','cancellation','document','test')),
  target text not null check (target in ('kitchen','counter')),
  payload jsonb not null,
  status text not null default 'created' check (status in ('created','queued','sent','confirmed','failed','repeated')),
  attempts int not null default 0,
  last_error text,
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (restaurant_id, dedupe_key)
);
create index on public.print_jobs (restaurant_id, status);
create index on public.print_jobs (restaurant_id, created_at desc);
create index on public.print_jobs (account_id);

create table public.print_attempts (
  job_id uuid not null references public.print_jobs(id),
  attempt int not null,
  restaurant_id uuid not null references public.restaurants(id),
  reprint boolean not null,
  status text not null default 'sent' check (status in ('sent','confirmed','failed')),
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  primary key (job_id, attempt)
);

create table public.printers (
  restaurant_id uuid not null references public.restaurants(id),
  target text not null check (target in ('kitchen','counter')),
  connection text not null check (connection in ('network','windows')),
  address text not null check (length(btrim(address)) between 1 and 200),
  columns int not null default 42 check (columns between 24 and 64),
  primary key (restaurant_id, target)
);

create table public.order_batches (
  id uuid primary key,                      -- chave de idempotência gerada no dispositivo
  restaurant_id uuid not null references public.restaurants(id),
  account_id uuid not null references public.accounts(id),
  employee_id uuid not null references public.employees(id),
  print_job_id uuid references public.print_jobs(id),
  created_at timestamptz not null default now()
);

create table public.order_items (
  id uuid primary key,
  seq bigint generated always as identity,  -- ordem exata de inserção
  restaurant_id uuid not null references public.restaurants(id),
  account_id uuid not null references public.accounts(id),
  origin_account_id uuid not null references public.accounts(id),
  batch_id uuid not null references public.order_batches(id) deferrable initially deferred,
  product_id uuid references public.products(id) on delete set null,
  name text not null,
  category_name text not null,
  qty int not null check (qty between 1 and 999),
  cancelled_qty int not null default 0,
  catalog_price_cents int not null,         -- preço base do catálogo no momento
  original_unit_cents int not null,         -- base + acréscimos no momento
  unit_cents int not null check (unit_cents >= 0),
  options jsonb not null,                   -- cópia das personalizações escolhidas
  notes text,
  kitchen boolean not null,
  print_job_id uuid references public.print_jobs(id),
  status text not null default 'saved' check (status in ('saved','cancelled')),
  created_at timestamptz not null default now(),
  created_by uuid not null references public.employees(id),
  check (cancelled_qty between 0 and qty),
  check ((status = 'cancelled') = (cancelled_qty = qty))
);
create index on public.order_items (account_id, seq);
create index on public.order_items (batch_id);
create index on public.order_items (product_id);

create table public.item_cancellations (
  id uuid primary key,
  restaurant_id uuid not null references public.restaurants(id),
  item_id uuid not null references public.order_items(id),
  qty int not null check (qty > 0),
  reason text,
  print_job_id uuid references public.print_jobs(id),
  created_at timestamptz not null default now(),
  created_by uuid not null references public.employees(id)
);
create index on public.item_cancellations (item_id);

create table public.price_changes (
  id uuid primary key,
  restaurant_id uuid not null references public.restaurants(id),
  item_id uuid not null references public.order_items(id),
  old_unit_cents int not null, new_unit_cents int not null,
  reason text,
  created_at timestamptz not null default now(),
  created_by uuid not null references public.employees(id)
);
create index on public.price_changes (item_id);

create table public.payments (
  id uuid primary key,                      -- chave de idempotência gerada no dispositivo
  seq bigint generated always as identity,
  restaurant_id uuid not null references public.restaurants(id),
  account_id uuid not null references public.accounts(id),
  origin_account_id uuid not null references public.accounts(id),
  kind text not null default 'payment' check (kind in ('payment','refund')),
  method text not null check (method in ('cash','card')),
  mode text not null check (mode in ('total','amount','people','items','refund')),
  amount_cents bigint not null check (amount_cents > 0),
  balance_after_cents bigint not null,
  created_at timestamptz not null default now(),
  created_by uuid not null references public.employees(id)
);
create index on public.payments (account_id, seq);
create index on public.payments (restaurant_id, created_at);

create table public.payment_items (
  payment_id uuid not null references public.payments(id),
  item_id uuid not null references public.order_items(id),
  restaurant_id uuid not null references public.restaurants(id),
  qty int not null check (qty > 0),
  amount_cents bigint not null check (amount_cents >= 0),
  primary key (payment_id, item_id)
);
create index on public.payment_items (item_id);

create table public.events (
  id bigint generated always as identity primary key,
  restaurant_id uuid not null references public.restaurants(id),
  at timestamptz not null default now(),
  type text not null,
  account_id uuid references public.accounts(id),
  employee_name text,
  summary text not null,
  amount_cents bigint,
  details jsonb not null default '{}'
);
create index on public.events (restaurant_id, at desc);
create index on public.events (account_id);

-- Imutabilidade -----------------------------------------------------------
-- TG_ARGV lista as únicas colunas que podem mudar (nenhuma = registo totalmente imutável).
create function app.guard_immutable() returns trigger language plpgsql as $$
declare o jsonb; n jsonb; allowed text[] := coalesce(tg_argv, '{}');  -- tg_argv é NULL sem argumentos
begin
  if tg_op = 'DELETE' then
    raise exception 'Os registos históricos não podem ser apagados.' using hint = 'IMMUTABLE';
  end if;
  o := to_jsonb(old) - allowed; n := to_jsonb(new) - allowed;
  if o is distinct from n then
    raise exception 'Os registos históricos não podem ser alterados.' using hint = 'IMMUTABLE';
  end if;
  return new;
end $$;

create trigger immutable before update or delete on public.events             for each row execute function app.guard_immutable();
create trigger immutable before update or delete on public.item_cancellations for each row execute function app.guard_immutable();
create trigger immutable before update or delete on public.price_changes      for each row execute function app.guard_immutable();
create trigger immutable before update or delete on public.payment_items      for each row execute function app.guard_immutable();
create trigger immutable before update or delete on public.payments           for each row execute function app.guard_immutable('account_id');
create trigger immutable before update or delete on public.order_items        for each row execute function app.guard_immutable('account_id','unit_cents','cancelled_qty','status','print_job_id','product_id');
create trigger immutable before update or delete on public.print_jobs         for each row execute function app.guard_immutable('account_id','status','attempts','last_error','updated_at');

-- Uma conta finalizada ou junta não volta a mudar (exceto se a mesa for apagada).
create function app.guard_account() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'As contas não podem ser apagadas.' using hint = 'IMMUTABLE';
  end if;
  if old.status in ('finalized','merged') and (to_jsonb(old) - 'table_id') is distinct from (to_jsonb(new) - 'table_id') then
    raise exception 'Esta conta já está fechada.' using hint = 'ACCOUNT_CLOSED';
  end if;
  return new;
end $$;
create trigger guard before update or delete on public.accounts for each row execute function app.guard_account();
