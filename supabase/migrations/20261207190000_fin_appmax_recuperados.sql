-- Pedido da Appmax ligado ao pedido da Shopify (atributo appmax_order_id que a Appmax grava no pedido)
alter table public.fin_pedido_pagamento add column if not exists appmax_id text;
create index if not exists fin_pedido_pagamento_appmax_idx on public.fin_pedido_pagamento (appmax_id);

-- Vendas que a Appmax cobrou como recuperadas: de onde o cliente voltou?
-- tentativa anterior = pedido do mesmo e-mail na mesma loja, não pago, até 7 dias antes.
create or replace function public.fin_appmax_recuperados(p_mes date)
returns table (
  appmax_id text, store text, dia date, tipo text, valor numeric, comissao numeric,
  pedido text, criado_em timestamptz, tentativa_em timestamptz, tentativa_status text, minutos_depois int,
  primeira_origem text, ultima_origem text, ultima_campanha text, visitas int, classe text
)
language sql stable security definer set search_path = '' as $$
  with rec as (
    select a.* from public.fin_appmax_pedidos a
    where public.is_financeiro() and a.categoria = 'recuperacao'
      and a.dia >= date_trunc('month', p_mes)::date and a.dia < (date_trunc('month', p_mes) + interval '1 month')::date
  ),
  lig as (
    select r.*, pp.order_id, o.order_number, o.created_at as o_criado, o.email, o.first_source_label, o.last_source_label, o.last_campaign, o.visits_count
    from rec r
    left join public.fin_pedido_pagamento pp on pp.appmax_id = r.appmax_id and pp.store = r.store
    left join public.orders o on o.order_id = pp.order_id and o.store = pp.store
  ),
  tent as (
    select l.appmax_id, t.created_at, t.financial_status
    from lig l
    cross join lateral (
      select o2.created_at, o2.financial_status from public.orders o2
      where l.email is not null and o2.store = l.store and lower(o2.email) = lower(l.email)
        and o2.order_id <> l.order_id and o2.created_at < l.o_criado and o2.created_at > l.o_criado - interval '7 days'
        and o2.financial_status not in ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED')
      order by o2.created_at desc limit 1
    ) t
  )
  select l.appmax_id, l.store, l.dia, l.tipo, round(l.venda - l.desconto + l.frete, 2), round(l.taxa_cobrada - l.taxa_padrao, 2),
         l.order_number, l.o_criado, t.created_at, t.financial_status,
         case when t.created_at is not null then (extract(epoch from (l.o_criado - t.created_at)) / 60)::int end,
         l.first_source_label, l.last_source_label, l.last_campaign, l.visits_count,
         case
           when l.order_id is null then 'sem_pedido'
           when t.created_at is null then 'sem_tentativa'
           when coalesce(lower(l.last_source_label), '') in ('', 'direct', 'an unknown source') or l.last_source_label ilike '%whats%' or l.last_source_label ilike '%wa.me%' then 'appmax'
           else 'outro_canal'
         end
  from lig l left join tent t on t.appmax_id = l.appmax_id
  order by l.dia, l.appmax_id;
$$;
revoke execute on function public.fin_appmax_recuperados(date) from anon, public;
grant execute on function public.fin_appmax_recuperados(date) to authenticated;

-- Origem da Appmax (API, sale_recovery_pix_abandoned, sale_recovery_cart_abandoned…) e ligação à loja do Pharol
alter table public.fin_appmax_pedidos add column if not exists origem text;
alter table public.fin_appmax_pedidos add column if not exists order_id text;

-- Liga linhas da planilha aos pedidos das lojas do Pharol (o resto é de outras lojas da conta e fica de fora).
-- 1º pelo número da Appmax gravado no pedido da Shopify; 2º pelo e-mail + valor (±15%) + data (±1 dia).
create or replace function public.fin_appmax_casar(p_linhas jsonb)
returns table (id text, store text, order_id text)
language sql stable security definer set search_path = '' as $$
  with l as (
    select x->>'id' as id, lower(nullif(x->>'email', '')) as email, (x->>'valor')::numeric as valor,
           ((x->>'criado')::timestamp at time zone 'America/Sao_Paulo') as criado
    from jsonb_array_elements(p_linhas) x
    where public.is_financeiro()
  )
  select l.id, coalesce(pp.store, o.store), coalesce(pp.order_id, o.order_id)
  from l
  left join public.fin_pedido_pagamento pp on pp.appmax_id = l.id
  left join lateral (
    select o2.store, o2.order_id from public.orders o2
    where pp.order_id is null and l.email is not null and lower(o2.email) = l.email
      and abs(o2.total - l.valor) <= greatest(0.06, l.valor * 0.15)
      and o2.created_at between l.criado - interval '1 day' and l.criado + interval '1 day'
    order by abs(extract(epoch from (o2.created_at - l.criado))), abs(o2.total - l.valor) limit 1
  ) o on true
  where coalesce(pp.store, o.store) is not null;
$$;
revoke execute on function public.fin_appmax_casar(jsonb) from anon, public;
grant execute on function public.fin_appmax_casar(jsonb) to authenticated;

-- Vendas recuperadas = origem de recuperação na própria Appmax (substitui fin_appmax_recuperados)
create or replace function public.fin_appmax_recuperacoes(p_mes date)
returns table (
  appmax_id text, store text, dia date, tipo text, origem text, valor numeric, taxa_a_mais numeric,
  pedido text, tentativa_em timestamptz, minutos_depois int,
  primeira_origem text, ultima_origem text, ultima_campanha text, visitas int, classe text
)
language sql stable security definer set search_path = '' as $$
  with rec as (
    select a.* from public.fin_appmax_pedidos a
    where public.is_financeiro() and a.origem like 'sale_recovery%' and a.status = 'Pagamento Aprovado'
      and a.dia >= date_trunc('month', p_mes)::date and a.dia < (date_trunc('month', p_mes) + interval '1 month')::date
  ),
  lig as (
    select r.*, coalesce(r.order_id, pp.order_id) as oid, o.order_number, o.created_at as o_criado, o.email,
           o.first_source_label, o.last_source_label, o.last_campaign, o.visits_count
    from rec r
    left join public.fin_pedido_pagamento pp on pp.appmax_id = r.appmax_id and pp.store = r.store
    left join public.orders o on o.order_id = coalesce(r.order_id, pp.order_id) and o.store = r.store
  ),
  tent as (
    select l.appmax_id, t.created_at
    from lig l
    cross join lateral (
      select o2.created_at from public.orders o2
      where l.email is not null and o2.store = l.store and lower(o2.email) = lower(l.email)
        and o2.order_id <> l.oid and o2.created_at < l.o_criado and o2.created_at > l.o_criado - interval '7 days'
        and o2.financial_status not in ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED')
      order by o2.created_at desc limit 1
    ) t
  )
  select l.appmax_id, l.store, l.dia, l.tipo, l.origem, round(l.venda - l.desconto + l.frete, 2), round(l.taxa_cobrada - l.taxa_padrao, 2),
         l.order_number, t.created_at,
         case when t.created_at is not null then (extract(epoch from (l.o_criado - t.created_at)) / 60)::int end,
         l.first_source_label, l.last_source_label, l.last_campaign, l.visits_count,
         case
           when l.o_criado is null then 'sem_pedido'
           when coalesce(lower(l.last_source_label), '') in ('', 'direct', 'an unknown source') or l.last_source_label ilike '%whats%' or l.last_source_label ilike '%wa.me%' then 'appmax'
           else 'outro_canal'
         end
  from lig l left join tent t on t.appmax_id = l.appmax_id
  order by l.dia, l.appmax_id;
$$;
revoke execute on function public.fin_appmax_recuperacoes(date) from anon, public;
grant execute on function public.fin_appmax_recuperacoes(date) to authenticated;
