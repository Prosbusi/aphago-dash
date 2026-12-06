-- Registro (já aplicado em 06/12/2026): AP0227 ("Esse vovô pertence a") juntada de vez na AP0214
-- ("Esse papai pertence a"), a pedido do Leandro. O código AP0227 ficou vago.
-- Tags da Shopify regravadas pela função codigos-shopify; anúncios do Meta renomeados pela função meta-renomear
-- (5 anúncios + 407 linhas do histórico de ad_spend).
update public.produto_familias set unida_a = null where familia = 'AP0227';
update public.produto_codigos set familia = 'AP0214', origem = case when origem = 'existente' then 'corrigido' else origem end, updated_at = now() where familia = 'AP0227';
update public.anuncio_tag_familia set familia = 'AP0214' where familia = 'AP0227';
delete from public.produto_familias where familia = 'AP0227';
