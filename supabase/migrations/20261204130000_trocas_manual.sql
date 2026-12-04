-- Trocas e reenvios passam a ser feitos à mão (reembolso na INK + pedido novo criado pelo time).
-- troca_atualizar aceita o número do pedido novo (opcional), que o cliente vê na consulta do protocolo.
create or replace function public.troca_atualizar(p_id uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_email text := lower(coalesce((select auth.jwt()) ->> 'email', ''));
  t public.trocas;
  nomes jsonb := '{"nova":"Nova","analise":"Em análise","aprovada":"Aprovada","recusada":"Recusada","concluida":"Concluída"}';
  v_num text;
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
  if p ? 'itens' and jsonb_typeof(p -> 'itens') = 'array' and t.novo_pedido_id is null then
    update public.trocas set itens = p -> 'itens' where id = p_id;
  end if;
  update public.trocas set atualizado_em = now(), atualizado_por = v_email where id = p_id;
end;
$$;
