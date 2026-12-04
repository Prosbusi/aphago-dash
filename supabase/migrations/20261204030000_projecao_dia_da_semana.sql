-- Projeção compara com o mesmo dia da semana do ano anterior (52 semanas = 364 dias antes), não com a mesma data.
do $do$
declare d text;
begin
  d := pg_get_functiondef('public.projecao_diaria(text, date)'::regprocedure);
  d := replace(d, '- interval ''1 year'')::date', '- 364)::date');
  if position('interval ''1 year''' in d) > 0 or position('- 364)::date' in d) = 0 then raise exception 'projecao_diaria: trecho não encontrado'; end if;
  execute d;
end
$do$;
