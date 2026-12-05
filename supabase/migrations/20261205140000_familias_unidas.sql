-- Famílias unidas: dois códigos que são o mesmo produto (ex.: AP0214 e AP0227) passam a somar
-- vendas, anúncios e investimento numa linha só, sem apagar nenhum código.
-- Diferente de familia_juntar (que apaga a família de origem): aqui as tags da Shopify e os nomes
-- de anúncio com qualquer um dos dois códigos continuam valendo.

alter table public.produto_familias
  add column unida_a text references public.produto_familias(familia) on delete set null;
comment on column public.produto_familias.unida_a is
  'Família principal com que esta foi unida (mesmo produto). Os números desta somam na principal.';

-- Código que conta nos números (o próprio, ou o principal se estiver unida).
create or replace function public.familia_principal(p_familia text)
returns text language sql stable set search_path = '' as $$
  select coalesce((select f.unida_a from public.produto_familias f where f.familia = p_familia), p_familia);
$$;

create or replace function public.familia_unir(p_de text, p_para text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public._exige_admin();
  if p_de = p_para then raise exception 'Escolha duas famílias diferentes'; end if;
  if (select store from public.produto_familias where familia = p_de) is distinct from
     (select store from public.produto_familias where familia = p_para) then
    raise exception 'As duas famílias precisam ser da mesma loja';
  end if;
  if (select unida_a from public.produto_familias where familia = p_para) is not null then
    raise exception 'A família % já está unida a outra; use a principal', p_para;
  end if;
  -- quem já estava unida a p_de passa a apontar para a nova principal
  update public.produto_familias set unida_a = p_para, updated_at = now() where unida_a = p_de;
  update public.produto_familias set unida_a = p_para, updated_at = now() where familia = p_de;
end $$;

create or replace function public.familia_separar(p_familia text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public._exige_admin();
  update public.produto_familias set unida_a = null, updated_at = now() where familia = p_familia;
end $$;

revoke all on function public.familia_unir(text, text) from public, anon;
revoke all on function public.familia_separar(text) from public, anon;
grant execute on function public.familia_unir(text, text) to authenticated;
grant execute on function public.familia_separar(text) to authenticated;

-- Anúncios: o nome "(AP0227)" passa a contar para a principal.
create or replace function public.familia_do_anuncio(p_store text, p_nome text)
returns text language sql stable set search_path = '' as $function$
  select public.familia_principal(coalesce(
    (select f.familia from public.produto_familias f
     where f.store = p_store and f.familia = substring(upper(coalesce(p_nome, '')) from '\(((?:AP|AB)\d{4})(?:-[A-Z])?\)')),
    (select t.familia from public.anuncio_tag_familia t
     where t.store = p_store and t.tag = substring(upper(coalesce(p_nome, '')) from '\(([A-Z]{3})\)')),
    case when upper(coalesce(p_nome, '')) ~ '\(ALL\)' then 'ALL' end
  ));
$function$;

create or replace function public.familia_do_anuncio(p_store text, p_nome text, p_ad_id text)
returns text language sql stable set search_path = '' as $function$
  select public.familia_principal(coalesce(
    (select f.familia from public.produto_familias f
     where f.store = p_store and f.familia = substring(upper(coalesce(p_nome, '')) from '\(((?:AP|AB)\d{4})(?:-[A-Z])?\)')),
    (select c.familia from public.meta_anuncios m
       join public.products p on p.store = p_store and p.handle = m.handle
       join public.produto_codigos c using (product_id)
     where m.ad_id = p_ad_id and m.handle is not null limit 1),
    public.familia_do_anuncio(p_store, p_nome),
    (select 'ALL' from public.meta_anuncios m
     where m.ad_id = p_ad_id and m.link is not null and m.handle is null
       and m.link ~* '^https?://[^/]+(/(pages/[^/]+|collections(/[^/?#]*)?)?)?/?([?#].*)?$')
  ));
$function$;

-- Vendas: itens de produtos da família unida contam na principal.
create or replace view public.v_itens_familia with (security_invoker = true) as
 WITH base AS (
         SELECT i.line_id, i.order_id, i.store, i.product_id, i.quantity, i.current_quantity, i.amount,
            regexp_replace(o.order_number, '\D'::text, ''::text, 'g'::text) AS num_pedido,
            "substring"(i.product_title, '^\s*#?(\d{7,9})(?:\s|$)'::text) AS num_item,
            COALESCE(pf.unida_a, c.familia) AS familia,
            c.letra,
            (EXISTS ( SELECT 1 FROM public.trocas t WHERE (t.novo_pedido_id = i.order_id))) AS de_troca
           FROM ((public.order_items i
             JOIN public.orders o USING (order_id))
             LEFT JOIN public.produto_codigos c ON ((c.product_id = i.product_id)))
             LEFT JOIN public.produto_familias pf ON ((pf.familia = c.familia))
        ), origem AS (
         SELECT DISTINCT ON (x.order_id) x.order_id, x.product_id, x.familia, x.letra
           FROM ( SELECT b_1.order_id, b_1.product_id, b_1.familia, b_1.letra,
                    count(*) OVER (PARTITION BY b_1.order_id, b_1.familia) AS n
                   FROM base b_1
                  WHERE (b_1.familia IS NOT NULL)) x
          ORDER BY x.order_id, x.n DESC, x.familia
        )
 SELECT b.line_id, b.order_id, b.store,
        CASE WHEN b.de_troca THEN NULL::text WHEN (b.familia IS NOT NULL) THEN b.product_id
             WHEN (b.num_item = b.num_pedido) THEN og.product_id ELSE NULL::text END AS product_id,
        CASE WHEN b.de_troca THEN NULL::text
             ELSE COALESCE(b.familia, CASE WHEN (b.num_item = b.num_pedido) THEN og.familia ELSE NULL::text END) END AS familia,
        CASE WHEN b.de_troca THEN NULL::text
             ELSE COALESCE(b.letra, CASE WHEN (b.num_item = b.num_pedido) THEN og.letra ELSE NULL::text END) END AS letra,
    COALESCE(b.current_quantity, b.quantity) AS quantidade,
        CASE WHEN (COALESCE(b.current_quantity, b.quantity) = 0) THEN (0)::numeric
             WHEN (b.quantity > 0) THEN round(((b.amount * (COALESCE(b.current_quantity, b.quantity))::numeric) / (b.quantity)::numeric), 2)
             ELSE b.amount END AS valor,
        CASE WHEN b.de_troca THEN 'troca'::text WHEN (b.num_item IS NULL) THEN 'normal'::text
             WHEN (b.num_item = b.num_pedido) THEN 'correcao'::text ELSE 'troca'::text END AS tipo
   FROM (base b LEFT JOIN origem og ON ((og.order_id = b.order_id)));

-- Catálogo: uma linha por família principal, com todos os códigos unidos (codigos) e imagem/modelos de todos.
create or replace function public.catalogo_familias(p_store text, p_inicio date, p_fim date)
 returns jsonb language sql stable set search_path to '' as $function$
with bruto as materialized (
  select a.ad_id, a.ad_name, a.day, a.spend, a.clicks, a.impressions, a.platform_purchases, a.platform_revenue
  from public.ad_spend a
  where a.store = p_store and a.platform = 'meta' and a.day between p_inicio and p_fim
),
anuncio as materialized (
  select x.ad_id, x.ad_name, public.familia_do_anuncio(p_store, x.ad_name, x.ad_id) as familia
  from (select distinct ad_id, ad_name from bruto) x
),
gasto as materialized (
  select n.familia, b.day as dia, b.ad_id, b.spend, b.clicks, b.impressions, b.platform_purchases, b.platform_revenue
  from bruto b join anuncio n on n.ad_id = b.ad_id and n.ad_name is not distinct from b.ad_name
),
venda as materialized (
  select i.familia, i.letra, i.product_id, (o.created_at at time zone 'America/Sao_Paulo')::date as dia, i.order_id, i.quantidade as quantity, i.valor as amount,
         o.customer_order_index = 1 as novo
  from public.v_itens_familia i
  join public.orders o using (order_id)
  where o.store = p_store and o.cancelled_at is null and o.financial_status in ('PAID', 'PARTIALLY_REFUNDED')
    and (o.created_at at time zone 'America/Sao_Paulo')::date between p_inicio and p_fim
    and i.familia is not null and i.quantidade > 0
),
fam as (
  select f.familia, f.nome, m.codigos,
         (select p.image_url from public.produto_codigos c join public.products p using (product_id)
          where c.familia = any(m.codigos) and p.image_url is not null order by (p.status = 'ACTIVE') desc, c.familia <> f.familia, c.letra limit 1) as imagem,
         (select string_agg(distinct c.letra, '' order by c.letra) from public.produto_codigos c where c.familia = any(m.codigos)) as modelos
  from public.produto_familias f
  cross join lateral (
    select array_agg(x.familia order by x.familia <> f.familia, x.familia) as codigos
    from public.produto_familias x where x.familia = f.familia or x.unida_a = f.familia
  ) m
  where f.store = p_store and f.unida_a is null
),
g as (
  select familia, count(distinct ad_id) filter (where spend > 0) as anuncios, sum(spend) as gasto, sum(clicks) as cliques,
         sum(impressions) as impressoes, sum(platform_purchases) as compras_meta, sum(platform_revenue) as receita_meta
  from gasto where familia is not null and familia <> 'ALL' group by familia
),
lig as (
  select public.familia_do_anuncio(p_store, m.nome, m.ad_id) as familia, count(*) as ligados
  from public.meta_anuncios m where m.store = p_store and m.ligado group by 1
),
v as (
  select familia, sum(quantity) as unidades, sum(amount) as receita, count(distinct order_id) as pedidos,
         count(distinct order_id) filter (where novo) as pedidos_novos
  from venda group by familia
),
linhas as materialized (
  select f.familia, f.nome, f.codigos, f.imagem, f.modelos, coalesce(g.anuncios, 0) as anuncios, coalesce(g.gasto, 0) as gasto,
         coalesce(g.cliques, 0) as cliques, coalesce(g.impressoes, 0) as impressoes, coalesce(g.compras_meta, 0) as compras_meta,
         coalesce(g.receita_meta, 0) as receita_meta, coalesce(v.unidades, 0) as unidades, coalesce(v.receita, 0) as receita,
         coalesce(v.pedidos, 0) as pedidos, coalesce(v.pedidos_novos, 0) as pedidos_novos,
         coalesce(lig.ligados, 0) as anuncios_ligados
  from fam f left join g using (familia) left join v using (familia) left join lig using (familia)
  where coalesce(g.gasto, 0) > 0 or coalesce(v.receita, 0) > 0 or coalesce(lig.ligados, 0) > 0
),
top as (select familia from linhas order by receita + gasto desc limit 8),
vd as (select familia, dia, sum(amount) as receita from venda group by familia, dia),
gd as (select familia, dia, sum(spend) as gasto from gasto group by familia, dia)
select jsonb_build_object(
  'totais', jsonb_build_object(
    'gasto_meta', (select coalesce(sum(spend), 0) from gasto),
    'gasto_familia', (select coalesce(sum(spend), 0) from gasto where familia is not null and familia <> 'ALL'),
    'gasto_all', (select coalesce(sum(spend), 0) from gasto where familia = 'ALL'),
    'gasto_sem_familia', (select coalesce(sum(spend), 0) from gasto where familia is null),
    'receita', (select coalesce(sum(amount), 0) from venda),
    'unidades', (select coalesce(sum(quantity), 0) from venda),
    'pedidos', (select count(distinct order_id) from venda),
    'gasto_google', (select coalesce(sum(spend), 0) from public.ad_spend where store = p_store and platform = 'google' and day between p_inicio and p_fim)
  ),
  'familias', coalesce((select jsonb_agg(l order by l.receita desc) from linhas l), '[]'::jsonb),
  'modelos', coalesce((
    select jsonb_agg(x order by x.receita desc) from (
      select v.letra, pl.modelo, sum(v.quantity) as unidades, sum(v.amount) as receita
      from venda v join public.produto_letras pl using (letra) group by v.letra, pl.modelo
    ) x), '[]'::jsonb),
  'produtos', coalesce((
    select jsonb_agg(x order by x.familia, x.unidades desc, x.receita desc) from (
      select v.familia, v.product_id, p.title, p.online_url, p.image_url, sum(v.quantity) as unidades, sum(v.amount) as receita,
             count(distinct v.order_id) as pedidos
      from venda v join public.products p using (product_id) group by v.familia, v.product_id, p.title, p.online_url, p.image_url
    ) x), '[]'::jsonb),
  'familia_modelos', coalesce((
    select jsonb_agg(x) from (
      select familia, letra, sum(quantity) as unidades, sum(amount) as receita from venda group by familia, letra
    ) x), '[]'::jsonb),
  'dias', coalesce((
    select jsonb_agg(x order by x.dia) from (
      select d::date as dia, t.familia, coalesce(vd.receita, 0) as receita, coalesce(gd.gasto, 0) as gasto
      from generate_series(p_inicio, p_fim, interval '1 day') d
      cross join top t
      left join vd on vd.familia = t.familia and vd.dia = d::date
      left join gd on gd.familia = t.familia and gd.dia = d::date
    ) x), '[]'::jsonb),
  'canais', coalesce((
    select jsonb_agg(x) from (
      select v.familia, a.canal, a.grupo, sum(v.amount * a.peso) as valor
      from venda v join public.atribuicao a on a.order_id = v.order_id and a.modelo = 'linear'
      group by v.familia, a.canal, a.grupo
    ) x), '[]'::jsonb)
);
$function$;
