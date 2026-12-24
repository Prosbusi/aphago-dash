-- Imposto do Meta (13,82%) só a partir de 01/01/2026, quando a Meta passou a repassar PIS/Cofins e ISS.
-- Aplicado em 24/12/2026 no banco por bloco DO (replace no texto das funções):
--   marketing_diario: imposto_meta = meta × imposto_meta_taxa(dia); total usa meta × (1 + taxa)
--   custos_operacao: imposto estimado desconta mk.imposto_meta (antes meta × 0,1382)
--   _painel_inicio_core: imposto_meta = soma de marketing_diario.imposto_meta
--   fin_canais: imposto_meta = soma(gasto × taxa do dia)
create or replace function public.imposto_meta_taxa(p_dia date)
returns numeric language sql immutable set search_path = '' as $$
  select case when p_dia >= date '2026-01-01' then 0.1382 else 0 end::numeric;
$$;

-- Projeção roda com o login de quem vê e ia_custo_loja_dia não tem regra de leitura: o custo de IA saía zero ali.
alter function public.ia_custo_periodo(text, date, date) security definer;
