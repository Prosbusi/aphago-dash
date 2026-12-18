-- fin_achar_pedidos estourava o tempo com 400+ pedidos (comparava o número com cada pedido da loja).
-- Agora monta os candidatos (número exato e com 20..29 na frente) e usa índice.
create index if not exists orders_order_number_upper_idx on public.orders (upper(order_number));
create index if not exists fin_pedido_fornecedor_order_idx on public.fin_pedido_fornecedor (order_id);

create or replace function public.fin_achar_pedidos(p_pedidos text[])
returns table (pedido text, store text, order_id text, dia date)
language sql stable security definer set search_path = '' as $$
  with cand as (
    select p.p, p.p as numero, true as exato from unnest(p_pedidos) as p(p)
    union all
    select p.p, y::text || p.p, false from unnest(p_pedidos) as p(p), generate_series(20, 29) y where p.p ~ '^[0-9]{5,}$'
  )
  select distinct on (c.p) c.p, o.store, o.order_id, (o.created_at at time zone 'America/Sao_Paulo')::date
  from cand c
  join public.orders o on upper(o.order_number) = c.numero
  where public.is_financeiro()
  order by c.p, c.exato desc, o.created_at desc;
$$;
