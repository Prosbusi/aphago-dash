-- Criação de produtos: "Concluído" tira o produto das pendências (mesmo sem as 4 etapas completas).
alter table public.produtos_criacao add column concluido_em timestamptz;
comment on column public.produtos_criacao.concluido_em is 'Quando o time marcou o produto como concluído. Vazio = pendente.';
