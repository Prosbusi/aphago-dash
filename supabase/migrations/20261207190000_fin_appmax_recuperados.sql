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
