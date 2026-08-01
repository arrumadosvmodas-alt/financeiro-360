-- Financeiro 360 - Metas Mensais (orçamento planejado por categoria)
-- Execute este script no SQL Editor do Supabase (Dashboard > SQL Editor > New query).
-- Enquanto a tabela não existir, o app salva as metas apenas no dispositivo (LocalStorage).

create table if not exists public.monthly_budgets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  month_ref text not null, -- 'YYYY-MM'
  fixed_costs numeric not null default 0,   -- Custos Fixos planejados
  daily_spending numeric not null default 0, -- Consumo Diário planejado
  leisure numeric not null default 0,        -- Lazer planejado
  investments numeric not null default 0,    -- Reserva p/ Investimentos planejada
  created_at timestamptz not null default now(),
  unique (user_id, month_ref)
);

alter table public.monthly_budgets enable row level security;

create policy "Usuários podem ver suas próprias metas mensais"
  on public.monthly_budgets for select
  using (auth.uid() = user_id);

create policy "Usuários podem criar suas próprias metas mensais"
  on public.monthly_budgets for insert
  with check (auth.uid() = user_id);

create policy "Usuários podem atualizar suas próprias metas mensais"
  on public.monthly_budgets for update
  using (auth.uid() = user_id);

create policy "Usuários podem remover suas próprias metas mensais"
  on public.monthly_budgets for delete
  using (auth.uid() = user_id);
