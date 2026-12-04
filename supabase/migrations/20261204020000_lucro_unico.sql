-- Uma só fórmula de lucro para o Pharol inteiro (Início, Projeção e o que vier).
-- Mudou um custo? Muda aqui e vale em todas as telas.
-- lucro = vendas − custo − marketing (com imposto do Meta) − IA − gateway 3,5% − apps 5%
--         − 14% × (vendas − custo − (marketing − imposto do Meta) − IA)
create or replace function public.lucro_calc(p_vendas numeric, p_custo numeric, p_marketing numeric, p_meta numeric, p_ia numeric)
 returns numeric
 language sql
 immutable
 set search_path to ''
as $function$
  select p_vendas - p_custo - p_marketing - p_ia - p_vendas * 0.035 - p_vendas * 0.05
         - 0.14 * (p_vendas - p_custo - (p_marketing - p_meta * 0.1382) - p_ia);
$function$;

-- Início usa a fórmula única
do $do$
declare d text;
begin
  d := pg_get_functiondef('public.painel_inicio(date, date, date, date)'::regprocedure);
  d := replace(d, '''lucro'', round(t.vendas - t.custo - t.marketing - t.ia - t.vendas * 0.035 - t.vendas * 0.05
                         - 0.14 * (t.vendas - t.custo - (t.marketing - t.meta * 0.1382) - t.ia), 2)',
                  '''lucro'', round(public.lucro_calc(t.vendas, t.custo, t.marketing, t.meta, t.ia), 2)');
  if position('lucro_calc' in d) = 0 then raise exception 'painel_inicio: trecho não encontrado'; end if;
  execute d;
end
$do$;

-- Projeção: custo de IA por dia (mesma regra do Início) e a fórmula única
create or replace function public.projecao_diaria(p_store text, p_hoje date default null)
 returns jsonb
 language sql
 stable
 set search_path to ''
as $function$
  with base as (select coalesce(p_hoje, (now() at time zone 'America/Sao_Paulo')::date) as hoje),
  dias as (
    select (b.hoje + i) as dia, (b.hoje + i - interval '1 year')::date as dia_ant, i
    from base b, generate_series(-7, 7) i
  ),
  mk as (
    select * from public.marketing_diario(p_store, (select hoje - 7 from base), (select hoje + 7 from base))
    union all
    select * from public.marketing_diario(p_store, (select (hoje - 7 - interval '1 year')::date from base), (select (hoje + 7 - interval '1 year')::date from base))
  ),
  est as (
    select e.dia, sum(e.valor) as valor,
           jsonb_agg(jsonb_build_object('pedido', e.pedido, 'pedido_dia', e.pedido_dia, 'valor', e.valor, 'cancelado', e.cancelado) order by e.valor desc) as itens
    from public.estornos e
    where e.store = p_store
      and (e.dia between (select hoje - 7 from base) and (select hoje + 7 from base)
        or e.dia between (select (hoje - 7 - interval '1 year')::date from base) and (select (hoje + 7 - interval '1 year')::date from base))
    group by e.dia
  ),
  v as (
    select vd.dia, vd.vendas, vd.pedidos, public.custo_produto_dia(vd) as custo
    from public.vendas_diarias vd
    where vd.store = p_store
      and (vd.dia between (select hoje - 7 from base) and (select hoje + 7 from base)
        or vd.dia between (select (hoje - 7 - interval '1 year')::date from base) and (select (hoje + 7 - interval '1 year')::date from base))
  ),
  ia as (
    select d.dia, public.ia_custo_periodo(p_store, d.dia, d.dia) as custo
    from dias d, base b where d.dia <= b.hoje
  ),
  linha as (
    select d.dia, d.dia_ant, d.i,
      coalesce(va.vendas, 0) as bruto, coalesce(ea.valor, 0) as estornos, ea.itens as estornos_itens,
      coalesce(va.vendas, 0) - coalesce(ea.valor, 0) as vendas,
      coalesce(va.pedidos, 0) as pedidos, coalesce(va.custo, 0) as custo,
      coalesce(ma.total, 0) as marketing, coalesce(ma.meta, 0) as meta, coalesce(ia.custo, 0) as ia,
      coalesce(vb.vendas, 0) - coalesce(eb.valor, 0) as vendas_ant, coalesce(eb.valor, 0) as estornos_ant, eb.itens as estornos_ant_itens,
      coalesce(vb.pedidos, 0) as pedidos_ant, coalesce(vb.custo, 0) as custo_ant,
      coalesce(mb.total, 0) as marketing_ant, coalesce(mb.meta, 0) as meta_ant,
      vb.dia is not null as tem_vendas_ant
    from dias d
    left join v va on va.dia = d.dia
    left join v vb on vb.dia = d.dia_ant
    left join est ea on ea.dia = d.dia
    left join est eb on eb.dia = d.dia_ant
    left join mk ma on ma.dia = d.dia
    left join mk mb on mb.dia = d.dia_ant
    left join ia on ia.dia = d.dia
  ),
  calc as (
    select l.*,
      public.lucro_calc(l.vendas, l.custo, l.marketing, l.meta, l.ia) as lucro,
      -- ano anterior: ainda não havia geração por IA
      public.lucro_calc(l.vendas_ant, l.custo_ant, l.marketing_ant, l.meta_ant, 0) as lucro_ant
    from linha l
  )
  select jsonb_build_object(
    'hoje', (select hoje from base),
    'atualizado_em', (select max(atualizado_em) from public.vendas_diarias where store = p_store),
    'historico_desde', (select min(dia) from public.vendas_diarias where store = p_store),
    'dias', coalesce((select jsonb_agg(jsonb_build_object(
        'dia', c.dia, 'dia_ant', c.dia_ant, 'offset', c.i,
        'bruto', round(c.bruto, 2), 'estornos', round(c.estornos, 2), 'estornos_itens', c.estornos_itens,
        'vendas', round(c.vendas, 2), 'pedidos', c.pedidos, 'custo', round(c.custo, 2), 'marketing', round(c.marketing, 2),
        'ia', round(c.ia, 2), 'lucro', round(c.lucro, 2),
        'vendas_ant', round(c.vendas_ant, 2), 'estornos_ant', round(c.estornos_ant, 2), 'estornos_ant_itens', c.estornos_ant_itens,
        'pedidos_ant', c.pedidos_ant, 'custo_ant', round(c.custo_ant, 2), 'marketing_ant', round(c.marketing_ant, 2),
        'lucro_ant', round(c.lucro_ant, 2), 'tem_vendas_ant', c.tem_vendas_ant
      ) order by c.dia) from calc c), '[]'::jsonb)
  );
$function$;
