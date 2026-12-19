-- Dois prazos: troca/reenvio (prazo_dias, 30) e devolução/reembolso/vale (prazo_devolucao_dias, 7).
alter table public.trocas_config add column if not exists prazo_devolucao_dias int not null default 7;

create or replace function public.trocas_config_salvar(p_store text, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.cupons_pode_ver(p_store) then raise exception 'sem acesso a esta loja'; end if;
  update public.trocas_config set
    ativo = coalesce((p ->> 'ativo')::boolean, ativo),
    prazo_dias = coalesce((p ->> 'prazo_dias')::int, prazo_dias),
    prazo_devolucao_dias = coalesce((p ->> 'prazo_devolucao_dias')::int, prazo_devolucao_dias),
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

update public.trocas_config set texto_intro = 'Conta pra gente o que aconteceu com o seu pedido.';
