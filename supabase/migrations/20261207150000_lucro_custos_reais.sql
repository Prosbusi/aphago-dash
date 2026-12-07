-- Lucro com os custos reais do Financeiro (gateway, apps e imposto).
-- Gateway: taxa da Appmax calculada pedido a pedido (fin_pedido_pagamento, gravada pela coleta vendas-diarias)
--   + lançamentos da seção Gateways de Pagamento (saques, chargebacks…), divididos pelos dias pelas vendas.
--   Dias sem pedido coletado ainda usam a estimativa de 3,5% das vendas.
-- Apps: lançamentos da seção Apps Shopify e Afins (divididos igualmente pelos dias do mês); sem lançamento no mês, 5% das vendas.
-- Imposto: lançamentos da seção Impostos (divididos pelos dias pelas vendas); sem lançamento no mês, 14% do lucro bruto.
-- IA segue separada (tela Gastos com IA).

-- Taxa do gateway por pedido pago (Appmax: cartão por parcela + R$ 0,99; Pix 0,98% + R$ 0,99; boleto R$ 3,49 + R$ 0,99)
create table public.fin_pedido_pagamento (
  store         text not null references public.stores (store),
  order_id      text not null,
  pedido        text,
  dia           date not null,
  total         numeric(12, 2) not null default 0,
  metodo        text not null,
  parcelas      int,
  gateway       text,
  taxa          numeric(12, 2) not null default 0,
  primary key (store, order_id)
);
create index on public.fin_pedido_pagamento (store, dia);
alter table public.fin_pedido_pagamento enable row level security;
create policy "financeiro le" on public.fin_pedido_pagamento for select to authenticated using ((select public.is_financeiro()));

-- Itens vendidos sem custo cadastrado na variante da Shopify
create table public.fin_itens_sem_custo (
  store       text not null references public.stores (store),
  order_id    text not null,
  line_id     text not null,
  pedido      text,
  dia         date not null,
  product_id  text,
  titulo      text not null default '',
  variante    text,
  sku         text,
  vendor      text not null default '',
  qtd         int not null default 0,
  receita     numeric(12, 2) not null default 0,
  primary key (store, order_id, line_id)
);
create index on public.fin_itens_sem_custo (store, dia);
alter table public.fin_itens_sem_custo enable row level security;
create policy "financeiro le" on public.fin_itens_sem_custo for select to authenticated using ((select public.is_financeiro()));

create or replace function public.fin_sem_custo(p_mes date)
returns table (store text, product_id text, titulo text, fornecedor text, itens bigint, pedidos bigint, receita numeric, variantes text[], skus text[], ultimo date)
language sql stable security definer set search_path = '' as $$
  select i.store, i.product_id, max(i.titulo), public.fin_fornecedor(max(i.vendor)), sum(i.qtd), count(distinct i.order_id), round(sum(i.receita), 2),
         (array_agg(distinct i.variante) filter (where i.variante is not null))[1:6], (array_agg(distinct i.sku) filter (where i.sku is not null and i.sku <> ''))[1:6], max(i.dia)
  from public.fin_itens_sem_custo i
  where public.is_financeiro() and i.dia >= date_trunc('month', p_mes)::date and i.dia < (date_trunc('month', p_mes) + interval '1 month')::date
  group by i.store, i.product_id
  order by 5 desc;
$$;
revoke execute on function public.fin_sem_custo(date) from anon, public;
grant execute on function public.fin_sem_custo(date) to authenticated;

-- Financeiro › Geral: taxa da Appmax por método e estimativa dos dias ainda sem pedido coletado
do $do$
declare d text;
begin
  d := pg_get_functiondef('public.fin_mes(date)'::regprocedure);
  d := replace(d, $x$'frete_cobrado', (select$x$, $x$'appmax', (select coalesce(jsonb_agg(a order by a.taxa desc), '[]'::jsonb) from (
          select pp.metodo, count(*) as pedidos, round(sum(pp.total), 2) as volume, round(sum(pp.taxa), 2) as taxa
          from public.fin_pedido_pagamento pp where pp.store = s.store and pp.dia between ini and fim group by 1) a),
      'gateway_estimado', (select round(coalesce(sum(0.035 * (v.vendas - coalesce((select sum(e.valor) from public.estornos e where e.store = s.store and e.dia = v.dia), 0))), 0), 2)
          from public.vendas_diarias v where v.store = s.store and v.dia between ini and fim and v.vendas > 0
            and not exists (select 1 from public.fin_pedido_pagamento pp where pp.store = s.store and pp.dia = v.dia)),
      'frete_cobrado', (select$x$);
  if position('gateway_estimado' in d) = 0 then raise exception 'fin_mes: trecho não encontrado'; end if;
  execute d;
end
$do$;

-- Cotação do dólar usada nos lançamentos em US$ (a tela Financeiro grava)
create table if not exists public.fin_config (
  chave         text primary key,
  valor         numeric not null,
  atualizado_em timestamptz not null default now()
);
alter table public.fin_config enable row level security;
create policy "financeiro" on public.fin_config for all to authenticated using ((select public.is_financeiro())) with check ((select public.is_financeiro()));

-- Lançamentos que valem no mês (mesma regra da tela: exceção do mês vence; senão, a versão recorrente vigente)
create or replace function public.fin_vigentes(p_store text, p_mes date)
returns setof public.fin_lancamentos language sql stable security definer set search_path = '' as $$
  with m as (select date_trunc('month', p_mes)::date as mes),
  excecoes as (select l.* from public.fin_lancamentos l, m where l.store = p_store and not l.recorrente and l.mes = m.mes),
  versoes as (
    select distinct on (l.grupo) l.* from public.fin_lancamentos l, m
    where l.store = p_store and l.recorrente and l.mes <= m.mes and (l.ate is null or l.ate >= m.mes)
      and not exists (select 1 from excecoes e where e.grupo = l.grupo)
    order by l.grupo, l.mes desc, l.atualizado_em desc
  )
  select * from excecoes where not excluido
  union all
  select * from versoes where not excluido;
$$;
revoke execute on function public.fin_vigentes(text, date) from anon, public, authenticated;

-- Gateway, apps e imposto de um período: real onde o Financeiro tem lançamento, estimativa nos outros dias.
create or replace function public.custos_operacao(p_store text, p_inicio date, p_fim date)
returns table (gateway numeric, apps numeric, imposto numeric, gateway_real boolean, apps_real boolean, imposto_real boolean)
language sql stable security definer set search_path = '' as $$
  with dias as (select g::date as dia, date_trunc('month', g)::date as mes from generate_series(p_inicio, p_fim, interval '1 day') g),
  usd as (select coalesce((select c.valor from public.fin_config c where c.chave = 'usd'), 5.5) as v),
  meses as (select distinct mes from dias),
  reais as (
    select ms.mes,
      sum(l.valor * case when l.moeda = 'USD' then u.v else 1 end) filter (where l.secao = 'gateways') as gateway,
      sum(l.valor * case when l.moeda = 'USD' then u.v else 1 end) filter (where l.secao = 'apps_shopify') as apps,
      sum(l.valor * case when l.moeda = 'USD' then u.v else 1 end) filter (where l.secao = 'impostos') as imposto
    from meses ms cross join usd u cross join lateral public.fin_vigentes(p_store, ms.mes) l
    group by ms.mes
  ),
  vendas_mes as (
    select ms.mes,
      coalesce((select sum(v.vendas) from public.vendas_diarias v where v.store = p_store and date_trunc('month', v.dia) = ms.mes), 0)
      - coalesce((select sum(e.valor) from public.estornos e where e.store = p_store and date_trunc('month', e.dia) = ms.mes), 0) as vendas,
      extract(day from (ms.mes + interval '1 month - 1 day'))::int as n_dias
    from meses ms
  ),
  mk as (select m.dia, m.total, m.meta from public.marketing_diario(p_store, p_inicio, p_fim) m),
  base as (
    select d.dia, d.mes,
      coalesce(v.vendas, 0) - coalesce((select sum(e.valor) from public.estornos e where e.store = p_store and e.dia = d.dia), 0) as vendas,
      coalesce(public.custo_produto_dia(v), 0) as custo,
      coalesce(mk.total, 0) as marketing, coalesce(mk.meta, 0) as meta,
      r.gateway as g_real, r.apps as a_real, r.imposto as i_real, vm.vendas as vendas_mes, vm.n_dias,
      pg.taxa as g_appmax
    from dias d
    left join public.vendas_diarias v on v.store = p_store and v.dia = d.dia
    left join mk on mk.dia = d.dia
    left join reais r on r.mes = d.mes
    left join vendas_mes vm on vm.mes = d.mes
    left join (select pp.dia, sum(pp.taxa) as taxa from public.fin_pedido_pagamento pp where pp.store = p_store and pp.dia between p_inicio and p_fim group by 1) pg on pg.dia = d.dia
  ),
  calc as (
    select b.*,
      coalesce(b.g_appmax, 0.035 * b.vendas)
        + case when b.g_real is null then 0 when b.vendas_mes > 0 then b.g_real * b.vendas / b.vendas_mes else b.g_real / b.n_dias end as g,
      case when b.a_real is not null then b.a_real / b.n_dias else 0.05 * b.vendas end as a,
      case when b.i_real is not null
        then case when b.vendas_mes > 0 then b.i_real * b.vendas / b.vendas_mes else b.i_real / b.n_dias end
        -- estimativa: 14% do lucro bruto do dia (precisa da IA só aqui)
        else 0.14 * (b.vendas - b.custo - (b.marketing - b.meta * 0.1382) - public.ia_custo_periodo(p_store, b.dia, b.dia)) end as i
    from base b
  )
  select round(coalesce(sum(c.g), 0), 2), round(coalesce(sum(c.a), 0), 2), round(coalesce(sum(c.i), 0), 2),
         bool_or(c.g_real is not null or c.g_appmax is not null), bool_or(c.a_real is not null), bool_or(c.i_real is not null)
  from calc c;
$$;
revoke execute on function public.custos_operacao(text, date, date) from anon, public;
grant execute on function public.custos_operacao(text, date, date) to authenticated;

-- Fórmula única do lucro: tudo que sai das vendas. Gateway, apps e imposto vêm de custos_operacao.
create or replace function public.lucro_calc(p_vendas numeric, p_custo numeric, p_marketing numeric, p_ia numeric,
                                             p_gateway numeric, p_apps numeric, p_imposto numeric)
 returns numeric language sql immutable set search_path to ''
as $function$
  select p_vendas - p_custo - p_marketing - p_ia - p_gateway - p_apps - p_imposto;
$function$;

-- Início
do $do$
declare d text;
begin
  d := pg_get_functiondef('public.painel_inicio(date, date, date, date)'::regprocedure);
  d := replace(d, 'ia as (select public.ia_custo_periodo(s.store, periodo.i, periodo.f) as ia),',
                  'ia as (select public.ia_custo_periodo(s.store, periodo.i, periodo.f) as ia),
        co as (select * from public.custos_operacao(s.store, periodo.i, periodo.f)),');
  d := replace(d, 'from vd, es, mk, ia)', 'from vd, es, mk, ia, co)');
  d := replace(d, 'mk.push, ia.ia from', 'mk.push, ia.ia, co.gateway, co.apps, co.imposto, co.gateway_real, co.apps_real, co.imposto_real from');
  d := replace(d, '''lucro'', round(public.lucro_calc(t.vendas, t.custo, t.marketing, t.meta, t.ia), 2)',
                  '''gateway'', t.gateway, ''apps'', t.apps, ''imposto'', t.imposto,
          ''reais'', jsonb_build_object(''gateway'', t.gateway_real, ''apps'', t.apps_real, ''imposto'', t.imposto_real),
          ''lucro'', round(public.lucro_calc(t.vendas, t.custo, t.marketing, t.ia, t.gateway, t.apps, t.imposto), 2)');
  if position('custos_operacao' in d) = 0 or position('t.imposto), 2)' in d) = 0 or position('ia, co)' in d) = 0 then
    raise exception 'painel_inicio: trecho não encontrado';
  end if;
  execute d;
end
$do$;

-- Projeção (dia a dia; o ano anterior não tem lançamentos, então fica na estimativa)
do $do$
declare d text;
begin
  d := pg_get_functiondef('public.projecao_diaria(text, date)'::regprocedure);
  d := replace(d, 'public.lucro_calc(l.vendas, l.custo, l.marketing, l.meta, l.ia) as lucro,',
                  'public.lucro_calc(l.vendas, l.custo, l.marketing, l.ia, co.gateway, co.apps, co.imposto) as lucro,');
  d := replace(d, 'public.lucro_calc(l.vendas_ant, l.custo_ant, l.marketing_ant, l.meta_ant, 0) as lucro_ant',
                  'public.lucro_calc(l.vendas_ant, l.custo_ant, l.marketing_ant, 0, ca.gateway, ca.apps, ca.imposto) as lucro_ant');
  d := replace(d, 'from linha l', 'from linha l
    cross join lateral public.custos_operacao(p_store, l.dia, l.dia) co
    cross join lateral public.custos_operacao(p_store, l.dia_ant, l.dia_ant) ca');
  if position('co.imposto) as lucro,' in d) = 0 or position('ca.imposto) as lucro_ant' in d) = 0 or position('custos_operacao(p_store, l.dia_ant' in d) = 0 then
    raise exception 'projecao_diaria: trecho não encontrado';
  end if;
  execute d;
end
$do$;

drop function if exists public.lucro_calc(numeric, numeric, numeric, numeric, numeric);
