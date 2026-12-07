-- Controle das cobranças da Appmax (planilha de pedidos importada no Financeiro › Appmax). Não entra no lucro.
-- Guarda só números e ids da planilha (sem nome, e-mail, documento ou endereço do cliente).
create table public.fin_appmax_pedidos (
  appmax_id      text primary key,
  store          text not null references public.stores (store),
  criado_em      timestamptz,
  dia            date not null,
  pago_em        timestamptz,
  tipo           text not null,          -- cartao, pix, boleto, outro
  status         text not null,
  parcelas       int,
  venda          numeric(12, 2) not null default 0,
  desconto       numeric(12, 2) not null default 0,
  frete          numeric(12, 2) not null default 0,
  juros          numeric(12, 2) not null default 0,
  liquido        numeric(12, 2) not null default 0,
  taxa_cobrada   numeric(12, 2) not null default 0,   -- (venda − desconto + frete) − líquido
  taxa_padrao    numeric(12, 2) not null default 0,   -- tabela da Appmax sem mínimo
  minimo         numeric(12, 2) not null default 0,   -- acréscimo do mínimo (Pix R$ 1,00, cartão R$ 3,00)
  diferenca      numeric(12, 2) not null default 0,   -- cobrada − padrão − mínimo
  categoria      text not null default 'ok',          -- ok, minimo, recuperacao, outro
  pedido_venda   text,
  arquivo        text,
  importado_em   timestamptz not null default now()
);
create index on public.fin_appmax_pedidos (store, dia);

-- Cobranças que não aparecem na planilha de pedidos (mensagens de recuperação, tentativas de chargeback, saques…)
create table public.fin_appmax_extras (
  id          bigint generated always as identity primary key,
  store       text not null references public.stores (store),
  mes         date not null check (extract(day from mes) = 1),
  tipo        text not null,          -- recuperacao_pix, chargeback, carrinho, saque, outro
  descricao   text,
  quantidade  int,
  valor       numeric(12, 2) not null,
  criado_em   timestamptz not null default now()
);
create index on public.fin_appmax_extras (store, mes);

alter table public.fin_appmax_pedidos enable row level security;
alter table public.fin_appmax_extras  enable row level security;
create policy "financeiro" on public.fin_appmax_pedidos for all to authenticated using ((select public.is_financeiro())) with check ((select public.is_financeiro()));
create policy "financeiro" on public.fin_appmax_extras  for all to authenticated using ((select public.is_financeiro())) with check ((select public.is_financeiro()));
