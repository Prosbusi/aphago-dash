-- Custo de marketing só informativo: o Shopify Email já é pago na fatura da Shopify (lançada no Financeiro),
-- então aparece no canal (fin_canais) mas não entra no marketing do dia (marketing_diario → lucro, projeção, retorno).
alter table public.custos_marketing add column if not exists entra_no_custo boolean not null default true;
update public.custos_marketing set entra_no_custo = false where tipo = 'email';
-- marketing_diario: igual ao anterior, com "where c.entra_no_custo" no bloco fixos (aplicado em 18/12/2026).
