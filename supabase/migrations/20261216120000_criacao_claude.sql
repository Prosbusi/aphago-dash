-- Criação de produto pelo Claude (substitui o envio ao Grok no "Lançar").
-- Fluxo: o Claude escreve título e descrição de cada modelo a partir da ficha; o Pharol duplica o produto
-- PADRÃO daquele modelo na Shopify, troca textos e tags e deixa "não listado".

-- Produto padrão de cada modelo, por loja (de onde a cópia herda variantes, preços e opções).
create table public.modelo_padrao (
  store text not null,
  letra text not null references public.produto_letras(letra),
  product_id text not null,
  titulo text,
  atualizado_por text,
  updated_at timestamptz not null default now(),
  primary key (store, letra)
);
comment on table public.modelo_padrao is 'Produto da Shopify usado como base para criar cada modelo (letra) de um produto novo.';
alter table public.modelo_padrao enable row level security;
grant select, insert, update, delete on public.modelo_padrao to authenticated;
create policy "time le" on public.modelo_padrao for select to authenticated using ((select public.is_allowed()));
create policy "admin edita" on public.modelo_padrao for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

-- Ponto de partida: o produto ativo mais vendido de cada modelo nos últimos 90 dias (o admin troca na tela).
insert into public.modelo_padrao (store, letra, product_id, titulo, atualizado_por)
select store, letra, product_id, title, 'sugestão automática' from (
  select c.store, c.letra, c.product_id, p.title,
         row_number() over (partition by c.store, c.letra order by coalesce(sum(i.quantity), 0) desc, c.product_id) n
  from public.produto_codigos c
  join public.products p using (product_id)
  left join public.order_items i on i.product_id = c.product_id
    and i.order_id in (select o.order_id from public.orders o where o.store = c.store and o.created_at > now() - interval '90 days')
  where p.status = 'ACTIVE'
  group by c.store, c.letra, c.product_id, p.title
) x where n = 1
on conflict do nothing;

-- Tamanhos (quadros, pôsteres…): padrões da loja + o que o time digitar no produto.
create table public.tamanhos_padrao (
  id uuid primary key default gen_random_uuid(),
  nome text not null unique,
  posicao int not null default 100,
  created_at timestamptz not null default now()
);
alter table public.tamanhos_padrao enable row level security;
grant select, insert, update, delete on public.tamanhos_padrao to authenticated;
create policy "time le" on public.tamanhos_padrao for select to authenticated using ((select public.is_allowed()));
create policy "admin edita" on public.tamanhos_padrao for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

alter table public.produtos_criacao add column tamanhos text[] not null default '{}';
comment on column public.produtos_criacao.tamanhos is 'Tamanhos do produto (padrões ou personalizados, ex.: 40x60).';

-- Chave da API da Anthropic: só o admin grava; o site nunca lê a chave, só o final dela.
create table public.claude_config (
  id boolean primary key default true check (id),
  token text,
  modelo text not null default 'claude-sonnet-5-5',
  atualizado_por text,
  updated_at timestamptz not null default now()
);
alter table public.claude_config enable row level security; -- sem política: só service_role lê
insert into public.claude_config (id) values (true) on conflict do nothing;

create or replace function public.claude_config_status()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('tem_chave', c.token is not null, 'final', right(c.token, 4), 'modelo', c.modelo, 'atualizado_em', c.updated_at)
  from public.claude_config c where c.id and public.is_allowed();
$$;

create or replace function public.claude_config_salvar(p_token text default null, p_modelo text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public._exige_admin();
  update public.claude_config set
    token = coalesce(nullif(trim(p_token), ''), token),
    modelo = coalesce(nullif(trim(p_modelo), ''), modelo),
    atualizado_por = lower(coalesce((select auth.jwt()) ->> 'email', '')),
    updated_at = now()
  where id;
end $$;
revoke all on function public.claude_config_status() from public, anon;
revoke all on function public.claude_config_salvar(text, text) from public, anon;
grant execute on function public.claude_config_status() to authenticated;
grant execute on function public.claude_config_salvar(text, text) to authenticated;

-- Registro de cada criação: textos que o Claude escreveu, o que foi criado e o custo em tokens.
create table public.criacoes_claude (
  id uuid primary key default gen_random_uuid(),
  produto_id uuid not null references public.produtos_criacao(id) on delete cascade,
  etapa text not null check (etapa in ('escrever', 'criar')),
  status text not null,
  textos jsonb,
  resultado jsonb,
  tokens_entrada int,
  tokens_saida int,
  criado_por text,
  created_at timestamptz not null default now()
);
alter table public.criacoes_claude enable row level security;
grant select on public.criacoes_claude to authenticated;
create policy "time le" on public.criacoes_claude for select to authenticated using ((select public.is_allowed()));

-- Ficha passa a levar os tamanhos.
create or replace function public.lancamento_ficha(p_id uuid)
 returns jsonb language sql stable set search_path to '' as $function$
  select jsonb_build_object(
    'codigo', pc.codigo,
    'loja', case pc.marca when 'AP' then 'Aphago' else 'Abrasso' end,
    'nome', pc.nome,
    'descricao', pc.descricao,
    'cores', to_jsonb(pc.cores),
    'tamanhos', to_jsonb(pc.tamanhos),
    'prazo', pc.prazo,
    'colecao', (select c.nome from public.colecoes c where c.id = pc.colecao_id),
    'cancelado', pc.cancelado,
    'modelos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'modelo', m.nome, 'letra', m.letra,
        'codigo', case when m.letra is not null then pc.codigo || '-' || m.letra end,
        'tags_shopify', case when m.letra is not null then jsonb_build_array(pc.codigo, pc.codigo || '-' || m.letra) end,
        'na_shopify', exists (select 1 from public.products p where p.tags @> array[pc.codigo || '-' || m.letra])
      ) order by m.posicao)
      from public.modelos m where m.id = any (pc.modelos)), '[]'::jsonb),
    'checklist', to_jsonb(pc.checks),
    'imagens', jsonb_array_length(to_jsonb(pc.imagens)),
    'regras', 'Cada modelo é um produto na Shopify com as duas tags (família e modelo). Não alterar o SKU. '
              || 'Anúncios com o código da família entre parênteses no nome, ex.: Criativo 03 (' || pc.codigo || ').'
  )
  from public.produtos_criacao pc where pc.id = p_id;
$function$;

-- Ponto de partida dos tamanhos padrão: os do quadro que as lojas já vendem (o admin edita na tela).
insert into public.tamanhos_padrao (nome, posicao) values
  ('20x30cm', 1), ('30x45cm', 2), ('40x60cm', 3), ('60x90cm', 4), ('80x120cm', 5), ('100x150cm', 6)
on conflict (nome) do nothing;
