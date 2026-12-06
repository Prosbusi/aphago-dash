-- Nome de anúncio no padrão novo ("C17 | AP0214 | Papai Pertence | Post 02 | TOFU") não era reconhecido:
-- só valia o código entre parênteses "(AP0214)". Agora também vale o código solto, separado por espaço, | , - etc.
-- Os parênteses continuam com prioridade.
create or replace function public.familia_do_anuncio(p_store text, p_nome text)
returns text language sql stable set search_path = '' as $function$
  select public.familia_principal(coalesce(
    (select f.familia from public.produto_familias f
     where f.store = p_store and f.familia = substring(upper(coalesce(p_nome, '')) from '\(((?:AP|AB)\d{4})(?:-[A-Z])?\)')),
    (select f.familia from public.produto_familias f
     where f.store = p_store and f.familia = substring(upper(coalesce(p_nome, '')) from '(?:^|[^A-Z0-9])((?:AP|AB)\d{4})(?:-[A-Z])?(?:[^A-Z0-9]|$)')),
    (select t.familia from public.anuncio_tag_familia t
     where t.store = p_store and t.tag = substring(upper(coalesce(p_nome, '')) from '\(([A-Z]{3})\)')),
    case when upper(coalesce(p_nome, '')) ~ '\(ALL\)' then 'ALL' end
  ));
$function$;

-- Na versão com ad_id, o código no nome (com ou sem parênteses) vem antes do link do anúncio.
create or replace function public.familia_do_anuncio(p_store text, p_nome text, p_ad_id text)
returns text language sql stable set search_path = '' as $function$
  select public.familia_principal(coalesce(
    (select f.familia from public.produto_familias f
     where f.store = p_store and f.familia = substring(upper(coalesce(p_nome, '')) from '\(((?:AP|AB)\d{4})(?:-[A-Z])?\)')),
    (select f.familia from public.produto_familias f
     where f.store = p_store and f.familia = substring(upper(coalesce(p_nome, '')) from '(?:^|[^A-Z0-9])((?:AP|AB)\d{4})(?:-[A-Z])?(?:[^A-Z0-9]|$)')),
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
