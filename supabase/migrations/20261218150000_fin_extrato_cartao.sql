-- Final do cartão de cada movimento da fatura (vem no PDF do Nubank; o CSV não traz).
alter table public.fin_extrato add column if not exists cartao text;
