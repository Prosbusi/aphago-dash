-- Financeiro (só para lpitelli@gmail.com): lançamentos do mês, custo e frete por fornecedor,
-- gastos por canal e conciliação com extrato da conta e fatura do cartão.

create or replace function public.is_financeiro()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.is_allowed() and lower(coalesce((select auth.jwt()) ->> 'email', '')) = 'lpitelli@gmail.com';
$$;
revoke execute on function public.is_financeiro() from anon, public;
grant execute on function public.is_financeiro() to authenticated;

-- Nome padrão do fornecedor a partir do "vendor" da Shopify (Reserva Ink, reserva ink, 21million… = Reserva INK)
create or replace function public.fin_fornecedor(p_vendor text)
returns text language sql immutable set search_path = '' as $$
  select case
    when k like 'reservaink%' or k = '21million' then 'Reserva INK'
    when k = '3print' then '3Print'
    when k = 'cramos' then 'Cramos'
    when k = 'youdraw' then 'Youdraw'
    when k = 'skinbag' then 'Skinbag'
    when k = '' then 'Sem fornecedor'
    else 'Outros'
  end
  from (select regexp_replace(lower(coalesce(p_vendor, '')), '[^a-z0-9]', '', 'g') as k) x;
$$;

-- Lançamentos (como o financeiro do Pitify): um por mês, ou recorrente (vale de "desde" até "ate").
-- Exceção de um mês para um recorrente: linha não recorrente com o mesmo grupo (excluido = some só naquele mês).
create table public.fin_lancamentos (
  id               uuid primary key default gen_random_uuid(),
  store            text not null references public.stores (store),
  mes              date not null check (extract(day from mes) = 1),
  secao            text not null check (secao in ('pessoas_empresas','marketing','produtos','apps_shopify','comissoes','impostos','gastos_extras','gateways','frete')),
  descricao        text not null check (length(trim(descricao)) between 1 and 200),
  valor            numeric(12, 2) not null default 0,
  moeda            text not null default 'BRL' check (moeda in ('BRL', 'USD')),
  dia              int check (dia between 1 and 31),
  recorrente       boolean not null default false,
  grupo            uuid not null default gen_random_uuid(),
  ate              date,
  excluido         boolean not null default false,
  nao_dedutivel    boolean not null default false,
  pagamento        text check (pagamento in ('cartao', 'conta', 'sem')),
  fornecedor       text,
  canal            text,
  obs              text check (length(obs) <= 500),
  origem           text not null default 'manual' check (origem in ('manual', 'extrato')),
  criado_em        timestamptz not null default now(),
  atualizado_em    timestamptz not null default now(),
  check (ate is null or ate >= mes)
);
create index on public.fin_lancamentos (store, mes);
create index on public.fin_lancamentos (grupo);

-- Frete que o fornecedor cobrou, pedido a pedido (planilha da Reserva INK / 3Print; depois, API)
create table public.fin_fretes_pagos (
  id            bigint generated always as identity primary key,
  fornecedor    text not null,
  pedido        text not null,                 -- número do pedido normalizado (26128037, AB4823)
  store         text references public.stores (store),
  order_id      text,
  dia           date not null,                 -- dia do pedido (ou o da planilha quando o pedido não é achado)
  valor         numeric(12, 2) not null,
  origem        text not null default 'planilha' check (origem in ('planilha', 'manual', 'api')),
  arquivo       text,
  importado_em  timestamptz not null default now(),
  unique (fornecedor, pedido)
);
create index on public.fin_fretes_pagos (dia);

-- Custo e frete cobrado por pedido × fornecedor (gravado pela coleta vendas-diarias, só pedidos pagos)
create table public.fin_pedido_fornecedor (
  store             text not null references public.stores (store),
  order_id          text not null,
  pedido            text,
  dia               date not null,
  vendor            text not null default '',
  itens             int not null default 0,
  receita           numeric(12, 2) not null default 0,
  custo             numeric(12, 2) not null default 0,
  receita_sem_custo numeric(12, 2) not null default 0,
  itens_sem_custo   int not null default 0,
  frete_cobrado     numeric(12, 2) not null default 0,
  atualizado_em     timestamptz not null default now(),
  primary key (store, order_id, vendor)
);
create index on public.fin_pedido_fornecedor (store, dia);
create index on public.fin_pedido_fornecedor (pedido);

-- Extrato da conta e fatura do cartão importados, para achar o que não foi lançado
create table public.fin_extrato (
  id            bigint generated always as identity primary key,
  conta         text not null check (conta in ('conta', 'cartao')),
  dia           date not null,
  descricao     text not null,
  valor         numeric(12, 2) not null,       -- saída positiva; entradas não são importadas
  chave         text not null unique,          -- evita importar a mesma linha duas vezes
  status        text not null default 'pendente' check (status in ('pendente', 'lancado', 'automatico', 'ignorado')),
  lancamento_id uuid references public.fin_lancamentos (id) on delete set null,
  nota          text,
  arquivo       text,
  importado_em  timestamptz not null default now()
);
create index on public.fin_extrato (dia);

-- Regras: "toda linha com FACEBK é Meta (automático)", "IFOOD ignorar", "FRENET = frete da Cramos"…
create table public.fin_regras (
  id          bigint generated always as identity primary key,
  padrao      text not null check (length(trim(padrao)) >= 2),
  acao        text not null check (acao in ('automatico', 'ignorar', 'lancar')),
  secao       text,
  descricao   text,
  store       text references public.stores (store),
  fornecedor  text,
  canal       text,
  criado_em   timestamptz not null default now()
);

alter table public.fin_lancamentos       enable row level security;
alter table public.fin_fretes_pagos      enable row level security;
alter table public.fin_pedido_fornecedor enable row level security;
alter table public.fin_extrato           enable row level security;
alter table public.fin_regras            enable row level security;

create policy "financeiro" on public.fin_lancamentos  for all to authenticated using ((select public.is_financeiro())) with check ((select public.is_financeiro()));
create policy "financeiro" on public.fin_fretes_pagos for all to authenticated using ((select public.is_financeiro())) with check ((select public.is_financeiro()));
create policy "financeiro" on public.fin_extrato      for all to authenticated using ((select public.is_financeiro())) with check ((select public.is_financeiro()));
create policy "financeiro" on public.fin_regras       for all to authenticated using ((select public.is_financeiro())) with check ((select public.is_financeiro()));
create policy "financeiro le" on public.fin_pedido_fornecedor for select to authenticated using ((select public.is_financeiro()));

-- Regras iniciais (dá para mudar na tela)
insert into public.fin_regras (padrao, acao, secao, descricao, canal, fornecedor) values
  ('FACEBK', 'automatico', 'marketing', 'Meta Ads (já entra automático)', 'meta', null),
  ('FACEBOOK', 'automatico', 'marketing', 'Meta Ads (já entra automático)', 'meta', null),
  ('GOOGLE ADS', 'automatico', 'marketing', 'Google Ads (já entra automático)', 'google', null),
  ('GOOGLE*ADS', 'automatico', 'marketing', 'Google Ads (já entra automático)', 'google', null),
  ('RESERVA', 'automatico', 'produtos', 'Reserva INK (custo do produto já entra automático)', null, 'Reserva INK'),
  ('FRENET', 'lancar', 'frete', 'Recarga Frenet (frete da Cramos)', null, 'Cramos'),
  ('SHOPIFY', 'lancar', 'apps_shopify', 'Shopify', null, null);

-- Resumo do mês para o Financeiro: vendas, custo, marketing por origem, IA e frete cobrado, por loja.
create or replace function public.fin_mes(p_mes date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  ini date := date_trunc('month', p_mes)::date;
  fim date := (date_trunc('month', p_mes) + interval '1 month - 1 day')::date;
  ant_ini date := (date_trunc('month', p_mes) - interval '1 month')::date;
  ant_fim date := (date_trunc('month', p_mes) - interval '1 day')::date;
  out jsonb := '[]'::jsonb;
  s record;
begin
  if not public.is_financeiro() then raise exception 'sem acesso ao financeiro'; end if;
  for s in select st.store, st.nome from public.stores st order by st.store = 'abrasso', st.store loop
    out := out || jsonb_build_array(jsonb_build_object(
      'store', s.store, 'nome', s.nome,
      'vendas', (select coalesce(sum(v.vendas), 0) from public.vendas_diarias v where v.store = s.store and v.dia between ini and fim),
      'pedidos', (select coalesce(sum(v.pedidos), 0) from public.vendas_diarias v where v.store = s.store and v.dia between ini and fim),
      'unidades', (select coalesce(sum(v.unidades), 0) from public.vendas_diarias v where v.store = s.store and v.dia between ini and fim),
      'custo', (select round(coalesce(sum(public.custo_produto_dia(v)), 0), 2) from public.vendas_diarias v where v.store = s.store and v.dia between ini and fim),
      'estornos', (select coalesce(sum(e.valor), 0) from public.estornos e where e.store = s.store and e.dia between ini and fim),
      'vendas_ant', (select coalesce(sum(v.vendas), 0) from public.vendas_diarias v where v.store = s.store and v.dia between ant_ini and ant_fim)
                    - (select coalesce(sum(e.valor), 0) from public.estornos e where e.store = s.store and e.dia between ant_ini and ant_fim),
      'unidades_ant', (select coalesce(sum(v.unidades), 0) from public.vendas_diarias v where v.store = s.store and v.dia between ant_ini and ant_fim),
      'ia', round(public.ia_custo_periodo(s.store, ini, fim), 2),
      'marketing', (select jsonb_build_object(
          'meta', coalesce(sum(m.meta), 0), 'imposto_meta', coalesce(sum(m.imposto_meta), 0), 'google', coalesce(sum(m.google), 0),
          'email', coalesce(sum(m.email), 0), 'push', coalesce(sum(m.push), 0), 'outros', coalesce(sum(m.outros), 0), 'total', coalesce(sum(m.total), 0))
        from public.marketing_diario(s.store, ini, fim) m),
      'plataformas', (select coalesce(jsonb_object_agg(p.platform, p.v), '{}'::jsonb) from (
          select x.platform, round(sum(x.v), 2) as v from (
            select a.platform, a.spend as v from public.ad_spend a where a.store = s.store and a.day between ini and fim
            union all
            select h.platform, h.gasto from public.gasto_historico h
            where h.store = s.store and h.dia between ini and fim
              and not exists (select 1 from public.ad_spend a where a.store = s.store and a.day = h.dia and a.platform = h.platform)
          ) x group by 1) p),
      'frete_cobrado', (select coalesce(sum(o.shipping), 0) from public.orders o
          where o.store = s.store and o.financial_status in ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED')
            and (o.created_at at time zone 'America/Sao_Paulo')::date between ini and fim),
      'pedidos_com_frete', (select count(*) from public.orders o
          where o.store = s.store and o.financial_status in ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED') and o.shipping > 0
            and (o.created_at at time zone 'America/Sao_Paulo')::date between ini and fim),
      'fornecedores', (select coalesce(jsonb_agg(f order by f.custo desc), '[]'::jsonb) from (
          select public.fin_fornecedor(pf.vendor) as fornecedor, count(distinct pf.order_id) as pedidos, sum(pf.itens) as itens,
                 round(sum(pf.custo), 2) as custo, round(sum(pf.receita), 2) as receita,
                 round(sum(pf.receita_sem_custo), 2) as receita_sem_custo, sum(pf.itens_sem_custo) as itens_sem_custo,
                 round(sum(pf.frete_cobrado), 2) as frete_cobrado
          from public.fin_pedido_fornecedor pf where pf.store = s.store and pf.dia between ini and fim group by 1) f),
      'fretes_pagos', (select coalesce(jsonb_agg(f), '[]'::jsonb) from (
          select fp.fornecedor, count(*) as pedidos, round(sum(fp.valor), 2) as valor
          from public.fin_fretes_pagos fp where fp.store = s.store and fp.dia between ini and fim group by 1) f)
    ));
  end loop;
  return jsonb_build_object(
    'mes', ini, 'lojas', out,
    'fornecedor_pronto_desde', (select min(dia) from public.fin_pedido_fornecedor),
    'fretes_sem_loja', (select coalesce(jsonb_agg(f), '[]'::jsonb) from (
        select fp.fornecedor, count(*) as pedidos, round(sum(fp.valor), 2) as valor
        from public.fin_fretes_pagos fp where fp.store is null and fp.dia between ini and fim group by 1) f)
  );
end $$;
revoke execute on function public.fin_mes(date) from anon, public;
grant execute on function public.fin_mes(date) to authenticated;

-- Frete por pedido: cobrado do cliente × pago ao fornecedor (Frete › Pedidos)
create or replace function public.fin_frete_pedidos(p_mes date)
returns table (store text, pedido text, dia date, fornecedor text, frete_cobrado numeric, frete_pago numeric, itens int)
language sql stable security definer set search_path = '' as $$
  with lim as (select date_trunc('month', p_mes)::date as ini, (date_trunc('month', p_mes) + interval '1 month - 1 day')::date as fim),
  cob as (
    select pf.store, pf.pedido, min(pf.dia) as dia, public.fin_fornecedor(pf.vendor) as fornecedor,
           sum(pf.frete_cobrado) as frete_cobrado, sum(pf.itens)::int as itens
    from public.fin_pedido_fornecedor pf, lim where pf.dia between lim.ini and lim.fim group by 1, 2, 4
  ),
  pag as (select fp.* from public.fin_fretes_pagos fp, lim where fp.dia between lim.ini and lim.fim)
  select coalesce(c.store, p.store), coalesce(c.pedido, p.pedido), coalesce(c.dia, p.dia), coalesce(c.fornecedor, p.fornecedor),
         round(coalesce(c.frete_cobrado, 0), 2), p.valor, coalesce(c.itens, 0)
  from cob c full join pag p on p.pedido = c.pedido and p.fornecedor = c.fornecedor
  where public.is_financeiro()
  order by 3 desc, 2;
$$;
revoke execute on function public.fin_frete_pedidos(date) from anon, public;
grant execute on function public.fin_frete_pedidos(date) to authenticated;

-- Pedidos para casar a planilha de frete: número normalizado → loja, id e dia
create or replace function public.fin_achar_pedidos(p_pedidos text[])
returns table (pedido text, store text, order_id text, dia date)
language sql stable security definer set search_path = '' as $$
  select upper(o.order_number), o.store, o.order_id, (o.created_at at time zone 'America/Sao_Paulo')::date
  from public.orders o
  where public.is_financeiro() and upper(o.order_number) = any (p_pedidos);
$$;
revoke execute on function public.fin_achar_pedidos(text[]) from anon, public;
grant execute on function public.fin_achar_pedidos(text[]) to authenticated;

-- Gastos por canal de vendas em vários meses (tela Canal)
create or replace function public.fin_canais(p_inicio date, p_fim date)
returns table (mes date, store text, canal text, valor numeric)
language sql stable security definer set search_path = '' as $$
  with plat as (
    select a.day as dia, a.store, a.platform, a.spend as v from public.ad_spend a where a.day between p_inicio and p_fim
    union all
    select h.dia, h.store, h.platform, h.gasto from public.gasto_historico h
    where h.dia between p_inicio and p_fim
      and not exists (select 1 from public.ad_spend a where a.store = h.store and a.day = h.dia and a.platform = h.platform)
  ),
  base as (
    select date_trunc('month', dia)::date as mes, store, platform as canal, sum(v) as valor from plat group by 1, 2, 3
    union all
    select date_trunc('month', dia)::date, store, 'imposto_meta', sum(v) * 0.1382 from plat where platform = 'meta' group by 1, 2
    union all
    select date_trunc('month', d.dia)::date, c.store, c.tipo,
           sum(c.valor_mensal / extract(day from (date_trunc('month', d.dia) + interval '1 month - 1 day')))
    from (select g::date as dia from generate_series(p_inicio, p_fim, interval '1 day') g) d
    join public.custos_marketing c on d.dia >= c.desde and (c.ate is null or d.dia <= c.ate)
    group by 1, 2, 3
  )
  select b.mes, b.store, b.canal, round(sum(b.valor), 2) from base b where public.is_financeiro() group by 1, 2, 3 order by 1, 2, 3;
$$;
revoke execute on function public.fin_canais(date, date) from anon, public;
grant execute on function public.fin_canais(date, date) to authenticated;
