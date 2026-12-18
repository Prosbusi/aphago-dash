-- Planilhas dos fornecedores trazem o número do pedido sem o prefixo do ano que a Aphago usa
-- (Shopify "26127393", Reserva INK "127393"). Acha pelo número exato e, sem ele, pelo número com 2 dígitos na frente
-- (o mais recente, se houver mais de um).
create or replace function public.fin_achar_pedidos(p_pedidos text[])
returns table (pedido text, store text, order_id text, dia date)
language sql stable security definer set search_path = '' as $$
  select distinct on (p.p) p.p, o.store, o.order_id, (o.created_at at time zone 'America/Sao_Paulo')::date
  from unnest(p_pedidos) as p(p)
  join public.orders o
    on upper(o.order_number) = p.p
    or (upper(o.order_number) ~ '^[0-9]{2}' and substr(upper(o.order_number), 3) = p.p and p.p ~ '^[0-9]{5,}$')
  where public.is_financeiro()
  order by p.p, (upper(o.order_number) = p.p) desc, o.created_at desc;
$$;

-- fretes já importados que ficaram sem loja
update public.fin_fretes_pagos f
set store = o.store, order_id = o.order_id, dia = (o.created_at at time zone 'America/Sao_Paulo')::date
from (
  select distinct on (f2.fornecedor, f2.pedido) f2.fornecedor, f2.pedido, o.store, o.order_id, o.created_at
  from public.fin_fretes_pagos f2
  join public.orders o
    on upper(o.order_number) = f2.pedido
    or (upper(o.order_number) ~ '^[0-9]{2}' and substr(upper(o.order_number), 3) = f2.pedido and f2.pedido ~ '^[0-9]{5,}$')
  where f2.store is null
  order by f2.fornecedor, f2.pedido, (upper(o.order_number) = f2.pedido) desc, o.created_at desc
) o
where f.fornecedor = o.fornecedor and f.pedido = o.pedido and f.store is null;
