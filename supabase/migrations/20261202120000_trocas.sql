-- Trocas e devoluções (substitui o TroqueCommerce).
-- O cliente abre a solicitação na página de trocas da loja (Edge Function trocas-portal, sem login).
-- O time analisa na tela Trocas do Pharol e resolve com um botão (Edge Function trocas-shopify):
--   troca / reenvio = pedido novo de R$ 0 na Shopify com o mesmo item e a mesma personalização;
--   reembolso       = estorno total ou parcial do pedido original.
-- Sem logística reversa: a peça fica com o cliente.

-- Política de cada loja
create table if not exists public.trocas_config (
  store text primary key references public.stores(store),
  ativo boolean not null default true,
  prefixo text not null,                 -- protocolo: AP-0001, AB-0001
  proximo_numero int not null default 1,
  prazo_dias int not null default 30,    -- contados da entrega (ou do pedido, se a Shopify não tiver a data de entrega)
  motivos jsonb not null default '[]'::jsonb,  -- [{ "nome": "...", "foto": true, "solucoes": ["troca","reenvio","reembolso"] }]
  texto_intro text not null default '',
  discord_canal text,                    -- canal do Discord que recebe as solicitações novas (vazio = sem aviso)
  atualizado_por text,
  atualizado_em timestamptz not null default now()
);
alter table public.trocas_config enable row level security;

insert into public.trocas_config (store, prefixo, motivos, texto_intro) values
  ('aphago', 'AP',
   '[{"nome":"Tamanho não serviu","foto":false,"solucoes":["troca","reembolso"]},
     {"nome":"Defeito na peça","foto":true,"solucoes":["reenvio","reembolso"]},
     {"nome":"Erro na personalização ou impressão","foto":true,"solucoes":["reenvio","reembolso"]},
     {"nome":"Produto diferente do pedido","foto":true,"solucoes":["reenvio","troca","reembolso"]},
     {"nome":"Chegou danificado","foto":true,"solucoes":["reenvio","reembolso"]},
     {"nome":"Desisti da compra","foto":false,"solucoes":["reembolso"]},
     {"nome":"Outro motivo","foto":false,"solucoes":["troca","reenvio","reembolso"]}]'::jsonb,
   'Conta pra gente o que aconteceu com o seu pedido. A gente responde por e-mail em até 2 dias úteis.'),
  ('abrasso', 'AB',
   '[{"nome":"Tamanho não serviu","foto":false,"solucoes":["troca","reembolso"]},
     {"nome":"Defeito na peça","foto":true,"solucoes":["reenvio","reembolso"]},
     {"nome":"Erro na personalização ou impressão","foto":true,"solucoes":["reenvio","reembolso"]},
     {"nome":"Produto diferente do pedido","foto":true,"solucoes":["reenvio","troca","reembolso"]},
     {"nome":"Chegou danificado","foto":true,"solucoes":["reenvio","reembolso"]},
     {"nome":"Desisti da compra","foto":false,"solucoes":["reembolso"]},
     {"nome":"Outro motivo","foto":false,"solucoes":["troca","reenvio","reembolso"]}]'::jsonb,
   'Conta pra gente o que aconteceu com o seu pedido. A gente responde por e-mail em até 2 dias úteis.')
on conflict (store) do nothing;

-- Solicitações
create table if not exists public.trocas (
  id uuid primary key default gen_random_uuid(),
  store text not null references public.stores(store),
  protocolo text not null unique,
  order_id text not null,                -- GID do pedido original
  order_number text not null,
  pedido_em timestamptz,
  entregue_em timestamptz,
  cliente_nome text,
  email text not null,                   -- minúsculo
  telefone text,
  motivo text not null,
  descricao text not null default '',
  solucao_pedida text not null check (solucao_pedida in ('troca', 'reenvio', 'reembolso')),
  solucao text check (solucao in ('troca', 'reenvio', 'reembolso')),   -- decidida pelo time
  status text not null default 'nova' check (status in ('nova', 'analise', 'aprovada', 'recusada', 'concluida')),
  -- [{ line_id, product_id, variant_id, titulo, variante, quantidade, qtd_pedido, valor_unit, imagem,
  --    propriedades: [{key, value}], nova_variante_id, nova_variante }]
  itens jsonb not null default '[]'::jsonb,
  fotos text[] not null default '{}',    -- caminhos no bucket trocas: <loja>/<id>/<n>.jpg
  endereco jsonb,                        -- endereço de entrega do pedido original (para o pedido de troca)
  resposta_cliente text not null default '',  -- recado que o cliente vê na consulta
  novo_pedido_id text,
  novo_pedido_numero text,
  reembolso_valor numeric(12,2),
  reembolso_id text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  atualizado_por text,
  concluido_em timestamptz
);
create index if not exists trocas_loja_status on public.trocas (store, status, criado_em desc);
create index if not exists trocas_pedido on public.trocas (order_id);
create index if not exists trocas_novo_pedido on public.trocas (novo_pedido_id) where novo_pedido_id is not null;
alter table public.trocas enable row level security;
-- leitura igual à dos pedidos (as views de vendas consultam esta tabela para tirar os pedidos de troca)
drop policy if exists "trocas leitura" on public.trocas;
create policy "trocas leitura" on public.trocas for select to authenticated
  using ((select public.is_allowed()) and store = any ((select public.lojas_permitidas())::text[]));

-- Histórico: mudanças, notas internas e o que o cliente vê
create table if not exists public.trocas_eventos (
  id bigint generated always as identity primary key,
  troca_id uuid not null references public.trocas(id) on delete cascade,
  em timestamptz not null default now(),
  quem text,
  tipo text not null check (tipo in ('criada', 'status', 'nota', 'resposta', 'pedido', 'reembolso', 'edicao', 'erro')),
  texto text not null default '',
  publico boolean not null default false  -- aparece para o cliente na consulta
);
create index if not exists trocas_eventos_troca on public.trocas_eventos (troca_id, em);
alter table public.trocas_eventos enable row level security;

-- Fotos (privadas). O portal grava com a chave de serviço; o time lê as das lojas liberadas.
insert into storage.buckets (id, name, public) values ('trocas', 'trocas', false) on conflict (id) do nothing;
drop policy if exists "trocas le fotos" on storage.objects;
create policy "trocas le fotos" on storage.objects for select to authenticated
  using (bucket_id = 'trocas' and (select public.is_allowed())
         and (storage.foldername(name))[1] = any (coalesce((select public.lojas_permitidas()), '{}')));

-- ---------------------------------------------------------------------------------------------
-- Criação pelo portal (só a chave de serviço chama): numera o protocolo da loja.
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
                             motivo, descricao, solucao_pedida, itens, endereco)
  values (v_store, v_prot, p ->> 'order_id', p ->> 'order_number', (p ->> 'pedido_em')::timestamptz, (p ->> 'entregue_em')::timestamptz,
          p ->> 'cliente_nome', lower(p ->> 'email'), p ->> 'telefone', p ->> 'motivo', coalesce(p ->> 'descricao', ''),
          p ->> 'solucao_pedida', coalesce(p -> 'itens', '[]'::jsonb), p -> 'endereco')
  returning id into v_id;
  insert into public.trocas_eventos (troca_id, quem, tipo, texto, publico)
  values (v_id, 'cliente', 'criada', 'Solicitação recebida', true);
  return jsonb_build_object('id', v_id, 'protocolo', v_prot);
end;
$$;
revoke all on function public.troca_criar(jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Tela Trocas

create or replace function public.trocas_lista(p_store text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r jsonb;
begin
  if not public.cupons_pode_ver(p_store) then raise exception 'sem acesso a esta loja'; end if;
  select coalesce(jsonb_agg(to_jsonb(t) order by t.criado_em desc), '[]'::jsonb) into r
  from (select * from public.trocas where store = p_store order by criado_em desc limit 1000) t;
  return r;
end;
$$;

create or replace function public.troca_eventos(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_store text; r jsonb;
begin
  select store into v_store from public.trocas where id = p_id;
  if v_store is null or not public.cupons_pode_ver(v_store) then raise exception 'sem acesso'; end if;
  select coalesce(jsonb_agg(to_jsonb(e) order by e.em), '[]'::jsonb) into r from public.trocas_eventos e where e.troca_id = p_id;
  return r;
end;
$$;

-- Muda status, solução, recado para o cliente e a variante nova dos itens.
-- p: { status?, solucao?, resposta_cliente?, itens? }
create or replace function public.troca_atualizar(p_id uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_email text := lower(coalesce((select auth.jwt()) ->> 'email', ''));
  t public.trocas;
  nomes jsonb := '{"nova":"Nova","analise":"Em análise","aprovada":"Aprovada","recusada":"Recusada","concluida":"Concluída"}';
begin
  select * into t from public.trocas where id = p_id for update;
  if not found or not public.cupons_pode_ver(t.store) then raise exception 'sem acesso'; end if;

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

create or replace function public.troca_nota(p_id uuid, p_texto text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_store text;
begin
  select store into v_store from public.trocas where id = p_id;
  if v_store is null or not public.cupons_pode_ver(v_store) then raise exception 'sem acesso'; end if;
  if coalesce(trim(p_texto), '') = '' then return; end if;
  insert into public.trocas_eventos (troca_id, quem, tipo, texto)
  values (p_id, lower(coalesce((select auth.jwt()) ->> 'email', '')), 'nota', trim(p_texto));
end;
$$;

-- Indicadores do período (pela data da solicitação). Taxa = itens com solicitação ÷ itens vendidos no período.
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
    'tempo_medio_h', (select round(avg(extract(epoch from concluido_em - criado_em) / 3600)::numeric, 1) from t where concluido_em is not null)
  ) into r;
  return r;
end;
$$;

create or replace function public.trocas_config_ler(p_store text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r jsonb;
begin
  if not public.cupons_pode_ver(p_store) then raise exception 'sem acesso a esta loja'; end if;
  select to_jsonb(c) into r from public.trocas_config c where store = p_store;
  return r;
end;
$$;

-- p: { ativo?, prazo_dias?, motivos?, texto_intro?, discord_canal? }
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
    atualizado_por = lower(coalesce((select auth.jwt()) ->> 'email', '')),
    atualizado_em = now()
  where store = p_store;
end;
$$;

grant execute on function public.trocas_lista(text), public.troca_eventos(uuid), public.troca_atualizar(uuid, jsonb),
  public.troca_nota(uuid, text), public.trocas_resumo(text, date, date), public.trocas_config_ler(text),
  public.trocas_config_salvar(text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Pedidos de troca criados pelo Pharol (R$ 0) não contam como venda: saem de v_orders e o item
-- vira tipo 'troca' em v_itens_familia (fora do catálogo).
do $do$
declare d text;
begin
  d := pg_get_viewdef('public.v_orders'::regclass);
  if position('trocas' in d) = 0 then
    d := regexp_replace(d, ';\s*$', '');
    d := d || ' AND NOT (EXISTS ( SELECT 1 FROM public.trocas t WHERE t.novo_pedido_id = o.order_id))';
    execute 'create or replace view public.v_orders with (security_invoker = true) as ' || d;
  end if;
end
$do$;

create or replace view public.v_itens_familia with (security_invoker = true) as
with base as (
  select i.line_id, i.order_id, i.store, i.product_id, i.quantity, i.current_quantity, i.amount,
         regexp_replace(o.order_number, '\D', '', 'g') as num_pedido,
         substring(i.product_title from '^\s*#?(\d{7,9})(?:\s|$)') as num_item,
         c.familia, c.letra,
         exists (select 1 from public.trocas t where t.novo_pedido_id = i.order_id) as de_troca
  from public.order_items i
  join public.orders o using (order_id)
  left join public.produto_codigos c on c.product_id = i.product_id
),
origem as (
  select distinct on (x.order_id) x.order_id, x.product_id, x.familia, x.letra
  from (select b.order_id, b.product_id, b.familia, b.letra, count(*) over (partition by b.order_id, b.familia) as n
        from base b where b.familia is not null) x
  order by x.order_id, x.n desc, x.familia
)
select b.line_id, b.order_id, b.store,
  case when b.de_troca then null when b.familia is not null then b.product_id when b.num_item = b.num_pedido then og.product_id end as product_id,
  case when b.de_troca then null else coalesce(b.familia, case when b.num_item = b.num_pedido then og.familia end) end as familia,
  case when b.de_troca then null else coalesce(b.letra, case when b.num_item = b.num_pedido then og.letra end) end as letra,
  coalesce(b.current_quantity, b.quantity) as quantidade,
  case when coalesce(b.current_quantity, b.quantity) = 0 then 0
       when b.quantity > 0 then round(b.amount * coalesce(b.current_quantity, b.quantity) / b.quantity, 2)
       else b.amount end as valor,
  case when b.de_troca then 'troca' when b.num_item is null then 'normal' when b.num_item = b.num_pedido then 'correcao' else 'troca' end as tipo
from base b
left join origem og on og.order_id = b.order_id;

grant select on public.v_itens_familia to authenticated;
