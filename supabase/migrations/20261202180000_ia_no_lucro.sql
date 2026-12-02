-- Custo de IA no lucro do Início.
-- Custo do dia por loja = gerações com sucesso da loja × custo por geração do dia (mesma conta da tela Gastos com IA).
-- Hoje é calculado na hora; dias fechados ficam gravados em ia_custo_loja_dia e não mudam mais.

create table if not exists public.ia_custo_loja_dia (
  store text not null,
  dia date not null,
  geracoes int not null,
  custo_unit numeric,
  custo numeric not null,
  atualizado_em timestamptz not null default now(),
  primary key (store, dia)
);
alter table public.ia_custo_loja_dia enable row level security;

-- custo de IA de uma loja num dia, calculado agora
create or replace function public.ia_custo_loja_calc(p_store text, p_dia date)
 returns table (geracoes int, custo_unit numeric, custo numeric)
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  with g as (
    select count(*)::int as n from public.v_ia_eventos e
    where e.store = p_store and e.evento = 'geracao' and e.conta and e.ok
      and e.ts >= (p_dia::timestamp at time zone 'America/Sao_Paulo')
      and e.ts < ((p_dia + 1)::timestamp at time zone 'America/Sao_Paulo')
  ), u as (select public.ia_custo_unitario_dia(p_dia) as unit)
  select g.n, u.unit, round(g.n * coalesce(u.unit, 0), 2) from g, u;
$function$;

-- grava os dias que já fecharam e ainda não estão na tabela (roda a cada 10 min; dia gravado não muda)
create or replace function public.ia_custo_loja_fechar()
 returns int
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_inicio date;
  n int := 0;
  s record; d date;
begin
  select coalesce((min(e.ts) at time zone 'America/Sao_Paulo')::date, v_hoje) into v_inicio from public.ia_eventos e;
  for s in select store from public.stores loop
    for d in select x::date from generate_series(v_inicio::timestamp, (v_hoje - 1)::timestamp, interval '1 day') x loop
      if not exists (select 1 from public.ia_custo_loja_dia c where c.store = s.store and c.dia = d) then
        insert into public.ia_custo_loja_dia (store, dia, geracoes, custo_unit, custo)
        select s.store, d, k.geracoes, k.custo_unit, k.custo from public.ia_custo_loja_calc(s.store, d) k;
        n := n + 1;
      end if;
    end loop;
  end loop;
  return n;
end;
$function$;

select public.ia_custo_loja_fechar();
select cron.schedule('ia-custo-fechar-dia', '*/10 * * * *', $$select public.ia_custo_loja_fechar();$$);

-- custo de IA de uma loja num período: dias fechados gravados + hoje ao vivo
create or replace function public.ia_custo_periodo(p_store text, p_inicio date, p_fim date)
 returns numeric
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  with hoje as (select (now() at time zone 'America/Sao_Paulo')::date as d)
  select coalesce((select sum(c.custo) from public.ia_custo_loja_dia c, hoje
                   where c.store = p_store and c.dia between p_inicio and least(p_fim, hoje.d - 1)), 0)
       + coalesce((select k.custo from hoje, public.ia_custo_loja_calc(p_store, hoje.d) k
                   where hoje.d between p_inicio and p_fim), 0)
       -- dia fechado que o agendamento ainda não gravou
       + coalesce((select sum(k.custo) from hoje, generate_series(p_inicio::timestamp, least(p_fim, hoje.d - 1)::timestamp, interval '1 day') x
                   cross join lateral public.ia_custo_loja_calc(p_store, x::date) k
                   where not exists (select 1 from public.ia_custo_loja_dia c where c.store = p_store and c.dia = x::date)
                     and x::date >= (select coalesce((min(e.ts) at time zone 'America/Sao_Paulo')::date, hoje.d) from public.ia_eventos e)), 0);
$function$;

create or replace function public.painel_inicio(p_inicio date, p_fim date, p_ant_inicio date, p_ant_fim date)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  r jsonb := '[]'::jsonb;
  s record;
  periodo record;
  v jsonb;
begin
  if not public.is_admin() then raise exception 'só administradores'; end if;
  for s in select store, nome from public.stores order by store desc loop
    v := jsonb_build_object('store', s.store, 'nome', s.nome);
    for periodo in select 'atual' as k, p_inicio as i, p_fim as f union all select 'anterior', p_ant_inicio, p_ant_fim loop
      v := v || jsonb_build_object(periodo.k, (
        with vd as (
          select coalesce(sum(x.vendas), 0) as bruto, coalesce(sum(x.pedidos), 0) as pedidos, coalesce(sum(x.unidades), 0) as itens,
                 coalesce(sum(public.custo_produto_dia(x)), 0) as custo
          from public.vendas_diarias x where x.store = s.store and x.dia between periodo.i and periodo.f
        ),
        es as (select coalesce(sum(e.valor), 0) as estornos from public.estornos e where e.store = s.store and e.dia between periodo.i and periodo.f),
        mk as (select coalesce(sum(m.total), 0) as total, coalesce(sum(m.meta), 0) as meta, coalesce(sum(m.google), 0) as google, coalesce(sum(m.email), 0) as email, coalesce(sum(m.push + m.outros + m.outras_plataformas), 0) as push from public.marketing_diario(s.store, periodo.i, periodo.f) m),
        ia as (select public.ia_custo_periodo(s.store, periodo.i, periodo.f) as ia),
        t as (select vd.bruto - es.estornos as vendas, vd.*, es.estornos, mk.total as marketing, mk.meta, mk.google, mk.email, mk.push, ia.ia from vd, es, mk, ia)
        select jsonb_build_object(
          'vendas', round(t.vendas, 2), 'estornos', round(t.estornos, 2), 'pedidos', t.pedidos, 'itens', t.itens,
          'custo', round(t.custo, 2), 'marketing', round(t.marketing, 2), 'meta', round(t.meta, 2), 'imposto_meta', round(t.meta * 0.1382, 2), 'google', round(t.google, 2), 'email', round(t.email, 2), 'push', round(t.push, 2),
          'ia', round(t.ia, 2),
          'lucro', round(t.vendas - t.custo - t.marketing - t.ia - t.vendas * 0.035 - t.vendas * 0.05
                         - 0.14 * (t.vendas - t.custo - (t.marketing - t.meta * 0.1382) - t.ia), 2)
        ) from t
      ));
    end loop;
    r := r || jsonb_build_array(v);
  end loop;
  return jsonb_build_object('lojas', r, 'atualizado_em', (select max(atualizado_em) from public.vendas_diarias));
end;
$function$;
