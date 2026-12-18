-- Frete das canecas (Cramos) é frete, não custo de produto: entra em "Ganhos e Perdas com Frete" contra o frete cobrado.
update public.fin_regras set secao = 'frete' where padrao = 'ETIQUETAFRETE';
