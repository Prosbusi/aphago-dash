-- Vale-compras: quando o cliente escolhe reembolso, a página oferece um vale no valor dos itens + bônus.
-- Se ele aceita, a solução vira 'vale'. O time emite o vale à mão (cartão-presente na Shopify) e registra o código.
alter table public.trocas drop constraint if exists trocas_solucao_check;
alter table public.trocas drop constraint if exists trocas_solucao_pedida_check;
alter table public.trocas add constraint trocas_solucao_check check (solucao in ('troca', 'reenvio', 'reembolso', 'vale'));
alter table public.trocas add constraint trocas_solucao_pedida_check check (solucao_pedida in ('troca', 'reenvio', 'reembolso', 'vale'));

alter table public.trocas
  add column if not exists vale_oferecido boolean not null default false,  -- a página ofereceu o vale (cliente tinha escolhido reembolso)
  add column if not exists vale_valor numeric(12,2),                       -- itens + bônus, calculado no servidor
  add column if not exists vale_codigo text;                               -- código do cartão-presente emitido pelo time

alter table public.trocas_config
  add column if not exists vale_ativo boolean not null default true,
  add column if not exists vale_bonus numeric(12,2) not null default 25;

-- troca_criar grava a oferta do vale
create or replace function public.troca_criar(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_store text := p ->> 'store';
  c public.trocas_config;
  v_id uuid;
  v_prot text;
begin
  if (select auth.role()) <> 'service_role' then raise exception 'sem acesso'; end if;
  select * into c from public.trocas_config where store = v_store for update;
  if not found then raise exception 'loja sem configuração de trocas'; end if;
  v_prot := c.prefixo || '-' || lpad(c.proximo_numero::text, 4, '0');
  update public.trocas_config set proximo_numero = proximo_numero + 1 where store = v_store;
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

-- troca_atualizar aceita o código do vale (o cliente vê na consulta do protocolo)
create or replace function public.troca_atualizar(p_id uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_email text := lower(coalesce((select auth.jwt()) ->> 'email', ''));
  t public.trocas;
  nomes jsonb := '{"nova":"Nova","analise":"Em análise","aprovada":"Aprovada","recusada":"Recusada","concluida":"Concluída"}';
  v_num text;
  v_cod text;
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

-- p: { ativo?, prazo_dias?, motivos?, texto_intro?, discord_canal?, vale_ativo?, vale_bonus? }
create or replace function public.trocas_config_salvar(p_store text, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.cupons_pode_ver(p_store) then raise exception 'sem acesso a esta loja'; end if;
  update public.trocas_config set
    ativo = coalesce((p ->> 'ativo')::boolean, ativo),
    prazo_dias = coalesce((p ->> 'prazo_dias')::int, prazo_dias),
    motivos = case when jsonb_typeof(p -> 'motivos') = 'array' then p -> 'motivos' else motivos end,
    texto_intro = coalesce(p ->> 'texto_intro', texto_intro),
    discord_canal = case when p ? 'discord_canal' then nullif(trim(p ->> 'discord_canal'), '') else discord_canal end,
    vale_ativo = coalesce((p ->> 'vale_ativo')::boolean, vale_ativo),
    vale_bonus = greatest(0, coalesce((p ->> 'vale_bonus')::numeric, vale_bonus)),
    atualizado_por = lower(coalesce((select auth.jwt()) ->> 'email', '')),
    atualizado_em = now()
  where store = p_store;
end;
$$;

-- Indicadores: acrescenta a oferta de vale (quantas vezes ofereceu e quantas o cliente aceitou)
create or replace function public.trocas_resumo(p_store text, p_inicio date, p_fim date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r jsonb;
begin
  if not public.cupons_pode_ver(p_store) then raise exception 'sem acesso a esta loja'; end if;
  with t as (
    select * from public.trocas
    where store = p_store and (criado_em at time zone 'America/Sao_Paulo')::date between p_inicio and p_fim
  ),
  it as (
    select t.id, t.motivo, (i ->> 'product_id') as product_id, coalesce((i ->> 'quantidade')::int, 1) as qtd
    from t cross join lateral jsonb_array_elements(t.itens) i
  ),
  vendidos as (
    select coalesce(sum(i.quantidade), 0) as qtd
    from public.v_itens_familia i join public.orders o using (order_id)
    where o.store = p_store and o.cancelled_at is null and i.familia is not null and i.quantidade > 0
      and (o.created_at at time zone 'America/Sao_Paulo')::date between p_inicio and p_fim
  ),
  fam as (
    select coalesce(c.familia, 'Sem código') as familia,
           (select f.nome from public.produto_familias f where f.familia = c.familia limit 1) as nome,
           sum(it.qtd) as qtd, count(distinct it.id) as solicitacoes
    from it left join public.produto_codigos c on c.product_id = it.product_id
    group by 1, 2
  )
  select jsonb_build_object(
    'total', (select count(*) from t),
    'itens', (select coalesce(sum(qtd), 0) from it),
    'itens_vendidos', (select qtd from vendidos),
    'abertas', (select count(*) from public.trocas where store = p_store and status in ('nova', 'analise', 'aprovada')),
    'novas', (select count(*) from public.trocas where store = p_store and status = 'nova'),
    'por_status', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from t group by status) x),
    'por_solucao', (select coalesce(jsonb_object_agg(s, n), '{}'::jsonb) from (select coalesce(solucao, solucao_pedida) s, count(*) n from t group by 1) x),
    'por_motivo', (select coalesce(jsonb_agg(jsonb_build_object('motivo', motivo, 'n', n) order by n desc), '[]'::jsonb)
                   from (select motivo, count(*) n from t group by motivo) x),
    'por_familia', (select coalesce(jsonb_agg(jsonb_build_object('familia', familia, 'nome', nome, 'qtd', qtd, 'solicitacoes', solicitacoes) order by qtd desc), '[]'::jsonb)
                    from (select * from fam order by qtd desc limit 15) x),
    'reembolsado', (select coalesce(sum(reembolso_valor), 0) from t),
    'vale_oferecido', (select count(*) from t where vale_oferecido),
    'vale_aceito', (select count(*) from t where vale_oferecido and solucao_pedida = 'vale'),
    'vale_total', (select coalesce(sum(vale_valor), 0) from t where coalesce(solucao, solucao_pedida) = 'vale'),
    'tempo_medio_h', (select round(avg(extract(epoch from concluido_em - criado_em) / 3600)::numeric, 1) from t where concluido_em is not null)
  ) into r;
  return r;
end;
$$;
