-- Sessões de robôs (rastreadores, pré-visualização de links, navegadores automatizados) não entram no Pharol.
-- O pixel envia "ua" (navigator.userAgent) e "webdriver" (navigator.webdriver); sessão de robô é descartada.
create or replace function public.eh_robo(p_ua text, p_webdriver text)
 returns boolean
 language sql
 immutable
 set search_path to ''
as $function$
  select coalesce(lower(p_webdriver) = 'true', false)
      or coalesce(p_ua ~* '(bot|crawl|spider|slurp|headless|lighthouse|pagespeed|gtmetrix|adsbot|mediapartners|apis-google|google-inspectiontool|googleother|facebookexternalhit|facebookcatalog|meta-externalagent|bingpreview|preview|python|curl|wget|httpclient|okhttp|axios|node-fetch|go-http|java/|phantom|puppeteer|playwright|selenium|chrome-lighthouse|ahrefs|semrush|mj12|dotbot|petalbot|bytespider|gptbot|claudebot|perplexity|amazonbot|applebot|yandex|baidu|duckduck|whatsapp/|telegrambot|discordbot|slackbot|twitterbot|linkedinbot|pinterestbot|embedly|quora link|vkshare|w3c_validator)', false);
$function$;

do $do$
declare d text;
begin
  d := pg_get_functiondef('public.costura_registrar(jsonb)'::regprocedure);
  d := replace(d, '  if coalesce(v_aid, '''') = '''' or not exists (select 1 from public.stores where store = v_store) then return; end if;',
                  '  if coalesce(v_aid, '''') = '''' or not exists (select 1 from public.stores where store = v_store) then return; end if;
  -- robô: não registra sessão nem identidade
  if public.eh_robo(p ->> ''ua'', p ->> ''webdriver'') then return; end if;');
  if position('eh_robo' in d) = 0 then raise exception 'costura_registrar: trecho não encontrado'; end if;
  execute d;
end
$do$;
