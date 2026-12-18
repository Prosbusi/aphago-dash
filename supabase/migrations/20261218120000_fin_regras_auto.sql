-- Extrato: regras que lançam sozinhas e loja de cada movimento.
-- auto = ao importar (ou ao abrir o mês), o movimento que casa com a regra vira lançamento sem passar pela tela.
alter table public.fin_regras add column if not exists auto boolean not null default false;
-- loja do arquivo importado (a fatura do Nubank não diz o cartão); a loja da regra, quando houver, tem prioridade
alter table public.fin_extrato add column if not exists store text references public.stores (store);

update public.fin_regras set secao = 'comissoes', descricao = 'Shopify', auto = true where padrao = 'SHOPIFY';

insert into public.fin_regras (padrao, acao, secao, descricao, store, fornecedor, auto) values
  ('OPENAI', 'lancar', 'apps_shopify', 'OpenAI', null, null, true),
  ('ANTHROPIC', 'lancar', 'apps_shopify', 'Claude (Anthropic)', null, null, true),
  ('MANYCHAT', 'lancar', 'apps_shopify', 'Manychat', null, null, true),
  ('GROK', 'lancar', 'apps_shopify', 'Grok (xAI)', null, null, true),
  ('YOUDRAW', 'lancar', 'apps_shopify', 'Youdraw', null, null, true),
  ('ETIQUETAFRETE', 'lancar', 'produtos', 'Frete Caneca', 'aphago', 'Cramos', true),
  -- Gemini: a fatura do Google Cloud já entra no lucro como custo de IA (Gastos com IA)
  ('GOOGLE CLOUD', 'automatico', 'apps_shopify', 'Google Cloud (Gemini, já entra em Gastos com IA)', null, null, false),
  -- cartão 4121 (Pitelli Bot), fora das lojas
  ('SUNO', 'ignorar', null, 'Suno (cartão Pitelli Bot, fora das lojas)', null, null, false),
  ('NUTAG', 'lancar', 'gastos_extras', 'NuTag', 'abrasso', null, true);
