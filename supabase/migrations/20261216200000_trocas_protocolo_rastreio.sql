-- Trocas:
-- 1. Protocolo novo = número do pedido da Shopify + "-T" (pedido AB4826 -> AB4826-T). Segunda solicitação do mesmo
--    pedido vira AB4826-T2, e assim por diante. Protocolos antigos (AB-0001…) continuam valendo na consulta.
-- 2. Link de rastreio do envio da troca/reenvio (quando o pedido é feito direto no fornecedor e não existe na Shopify).
--    O botão "Atualizar rastreio na Shopify" troca o rastreio do envio do pedido original e a Shopify avisa o cliente.

alter table public.trocas
  add column if not exists rastreio_url text,
  add column if not exists rastreio_shopify_em timestamptz;
comment on column public.trocas.rastreio_url is 'Link de rastreio do envio da troca/reenvio (informado pelo time).';
alter table public.trocas_eventos drop constraint trocas_eventos_tipo_check;
alter table public.trocas_eventos add constraint trocas_eventos_tipo_check
  check (tipo in ('criada', 'status', 'nota', 'resposta', 'pedido', 'reembolso', 'edicao', 'erro', 'rastreio'));
comment on column public.trocas.rastreio_shopify_em is 'Quando o link foi gravado no envio do pedido original na Shopify.';

create or replace function public.troca_criar(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_store text := p ->> 'store';
  c public.trocas_config;
  v_id uuid;
  v_prot text;
  v_base text;
  n int := 1;
begin
  if (select auth.role()) <> 'service_role' then raise exception 'sem acesso'; end if;
  select * into c from public.trocas_config where store = v_store for update;
  if not found then raise exception 'loja sem configuração de trocas'; end if;
  v_base := upper(regexp_replace(coalesce(p ->> 'order_number', ''), '[#\s]', '', 'g'));
  if v_base <> '' then
    v_prot := v_base || '-T';
    while exists (select 1 from public.trocas where protocolo = v_prot) loop
      n := n + 1;
      v_prot := v_base || '-T' || n;
    end loop;
  else
    -- sem número do pedido (não deveria acontecer): numeração antiga da loja
    v_prot := c.prefixo || '-' || lpad(c.proximo_numero::text, 4, '0');
    update public.trocas_config set proximo_numero = proximo_numero + 1 where store = v_store;
  end if;
  insert into public.trocas (store, protocolo, order_id, order_number, pedido_em, entregue_em, cliente_nome, email, telefone,
                             motivo, descricao, solucao_pedida, itens, endereco, vale_oferecido, vale_valor)
  values (v_store, v_prot, p ->> 'order_id', p ->> 'order_number', (p ->> 'pedido_em')::timestamptz, (p ->> 'entregue_em')::timestamptz,
          p ->> 'cliente_nome', lower(p ->> 'email'), p ->> 'telefone', p ->> 'motivo', coalesce(p ->> 'descricao', ''),
          p ->> 'solucao_pedida', coalesce(p -> 'itens', '[]'::jsonb), p -> 'endereco',
          coalesce((p ->> 'vale_oferecido')::boolean, false), (p ->> 'vale_valor')::numeric)
  returning id into v_id;
  insert into public.trocas_eventos (troca_id, quem, tipo, texto, publico)
  values (v_id, 'cliente', 'criada', 'Solicitação recebida', true);
  return jsonb_build_object('id', v_id, 'protocolo', v_prot);
end;
$$;
revoke all on function public.troca_criar(jsonb) from public, anon, authenticated;

-- troca_atualizar aceita o link de rastreio (o cliente vê no histórico da consulta do protocolo)
create or replace function public.troca_atualizar(p_id uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_email text := lower(coalesce((select auth.jwt()) ->> 'email', ''));
  t public.trocas;
  nomes jsonb := '{"nova":"Nova","analise":"Em análise","aprovada":"Aprovada","recusada":"Recusada","concluida":"Concluída"}';
  v_num text;
  v_cod text;
  v_ras text;
begin
  select * into t from public.trocas where id = p_id for update;
  if not found or not public.cupons_pode_ver(t.store) then raise exception 'sem acesso'; end if;

  if p ? 'novo_pedido_numero' and t.novo_pedido_id is null then
    v_num := nullif(regexp_replace(trim(coalesce(p ->> 'novo_pedido_numero', '')), '^#', ''), '');
    if v_num is distinct from t.novo_pedido_numero then
      update public.trocas set novo_pedido_numero = v_num where id = p_id;
      if v_num is not null then
        insert into public.trocas_eventos (troca_id, quem, tipo, texto, publico)
        values (p_id, v_email, 'pedido', 'Pedido novo: ' || v_num, true);
      end if;
    end if;
  end if;
  if p ? 'rastreio_url' then
    v_ras := nullif(trim(coalesce(p ->> 'rastreio_url', '')), '');
    if v_ras is not null and v_ras !~* '^https?://' then raise exception 'O rastreio precisa ser um link (começando com https://)'; end if;
    if v_ras is distinct from t.rastreio_url then
      update public.trocas set rastreio_url = v_ras, rastreio_shopify_em = null where id = p_id;
      if v_ras is not null then
        insert into public.trocas_eventos (troca_id, quem, tipo, texto, publico)
        values (p_id, v_email, 'rastreio', 'Rastreio do envio: ' || v_ras, true);
      end if;
    end if;
  end if;
  if p ? 'vale_codigo' then
    v_cod := nullif(trim(coalesce(p ->> 'vale_codigo', '')), '');
    if v_cod is distinct from t.vale_codigo then
      update public.trocas set vale_codigo = v_cod where id = p_id;
      if v_cod is not null then
        insert into public.trocas_eventos (troca_id, quem, tipo, texto, publico)
        values (p_id, v_email, 'edicao', 'Vale-compras enviado', true);
      end if;
    end if;
  end if;
  if p ? 'status' and p ->> 'status' is distinct from t.status then
    update public.trocas set status = p ->> 'status',
      concluido_em = case when p ->> 'status' in ('concluida', 'recusada') then now() else null end
    where id = p_id;
    insert into public.trocas_eventos (troca_id, quem, tipo, texto, publico)
    values (p_id, v_email, 'status', 'Status: ' || coalesce(nomes ->> (p ->> 'status'), p ->> 'status'), true);
  end if;
  if p ? 'solucao' and nullif(p ->> 'solucao', '') is distinct from t.solucao then
    update public.trocas set solucao = nullif(p ->> 'solucao', '') where id = p_id;
    insert into public.trocas_eventos (troca_id, quem, tipo, texto)
    values (p_id, v_email, 'edicao', 'Solução: ' || coalesce(nullif(p ->> 'solucao', ''), 'sem definição'));
  end if;
  if p ? 'resposta_cliente' and p ->> 'resposta_cliente' is distinct from t.resposta_cliente then
    update public.trocas set resposta_cliente = coalesce(p ->> 'resposta_cliente', '') where id = p_id;
    if coalesce(p ->> 'resposta_cliente', '') <> '' then
      insert into public.trocas_eventos (troca_id, quem, tipo, texto, publico) values (p_id, v_email, 'resposta', p ->> 'resposta_cliente', true);
    end if;
  end if;
  update public.trocas set atualizado_em = now(), atualizado_por = v_email where id = p_id;
end;
$$;
