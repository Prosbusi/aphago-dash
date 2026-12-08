# aphago-dash

Dashboard de vendas, canais e jornada do cliente das lojas Aphago e Abrasso.

## Arquitetura

| Camada | Onde | O que faz |
| --- | --- | --- |
| Coleta | Supabase Edge Functions (agendadas de hora em hora) | Busca Shopify, Meta Ads, Google Ads e Helena e grava o dado bruto |
| Banco | Supabase (Postgres, região São Paulo) | Dados brutos, tabelas de tradução e views para o site |
| Site | GitHub Pages (React + Vite + Tailwind) | Lê as views depois do login Google; nada de dado fica no site |

## Banco de dados

Migrações em `supabase/migrations`, aplicadas em ordem.

- **Dados brutos** (`orders`, `order_items`, `visits`, `ad_spend`, `message_sends`): escritos só pelas funções de coleta, nunca à mão.
- **Tradução** (`channel_map`, `action_map`, `campaign_alias`): editada pelo time. Corrigir aqui reclassifica todo o histórico.
- **Views** (`v_orders`, `v_visits`, `v_order_items`): o que o site lê, já com canal e ação traduzidos.
- **Acesso** (`allowed_users`): só quem está na lista vê dados. `admin` vê custos e margem.

### Regras de tradução

- Canal = `utm_source` + `utm_medium` em `channel_map` (`medium = '*'` vale para qualquer medium).
- Sem UTM, o source vira `ref:<site de origem>` (ex.: `ref:google.com`) ou `ref:direto`.
- Ação = texto antes do primeiro `_` do `utm_campaign`, normalizado (minúsculo, `+` e espaços repetidos viram um espaço). Nomes fora do padrão são mapeados em `campaign_alias`.
- O que não casa aparece como **Não classificado**.

## Links UTM (tela Links UTM)

Para canais em que a UTM é colocada à mão: WhatsApp, e-mail, push e posts orgânicos. Anúncios preenchem as UTMs pelo modelo de URL da plataforma.

- `utm_source` / `utm_medium` vêm do canal escolhido (mesmos valores de `channel_map`).
- `utm_campaign` = `<ação>_<detalhe>`, minúsculo, sem acento, `-` no lugar de espaço. A ação nova entra em `action_map` ao salvar.
- `utm_content` = a peça ou a posição do link; `utm_term` = o público (opcional).
- Os links salvos ficam em `utm_links` para o time reaproveitar.

## Lojas

- `stores` lista as lojas. Todas as tabelas brutas, ações e links têm a coluna `store`.
- A coleta roda uma vez por hora para cada loja (`{"store":"aphago"}`, `{"store":"abrasso"}`) e o catálogo a cada 6 horas (`"mode":"products"`).
- O site tem a área **Geral** (resumo das duas lojas, Links UTM, Ajustes) e uma área por loja com as análises completas.
- A tradução de canais (`channel_map`) é compartilhada; ações (`action_map`) e apelidos (`campaign_alias`) são por loja.

## Segredos

Nenhuma chave fica neste repositório. Tokens das plataformas ficam nos segredos das Edge Functions do Supabase:
`SHOPIFY_CLIENT_ID` / `SHOPIFY_CLIENT_SECRET` / `SHOPIFY_SHOP` (Aphago) e os mesmos com prefixo `ABRASSO_` (Abrasso).

## Atribuição por canal (tela Por canal)

Cada pedido divide 100% do valor entre os canais do caminho, em quatro modelos: **linear** (padrão), **inteligente** (`em_u`: pesos por etapa, editáveis na tela, padrão 40/20/40), **primeiro clique** e **último clique**.

- `canal_regras`: tabela de canais em ordem (a primeira regra que casar define o canal; `(ignorar)` tira a visita do caminho). Editar reclassifica o histórico.
- `atribuicao` (pedido × modelo × canal × campanha) e `atribuicao_pedido` (caminho do pedido): gravadas por `atribuir_pedido`, rodando a cada 10 min (`atribuir_pendentes`) e depois de cada coleta.
- Regras: janela de 30 dias, checkout e tráfego interno sem UTM fora, Direto só quando é o único canal, canal repetido conta uma vez, fatia do canal dividida entre as campanhas, pedido sem jornada = "Sem dados". O último clique usa a última visita da Shopify (bate com o relatório da Shopify).
- Botões da bio: campo `Origem bio` do pedido (blocos 27 Aphago / 18 Abrasso) detalha a fatia do Instagram orgânico; nomes em `botao_apelidos`.
- A tela lê `atribuicao_painel(loja, início, fim, modelo, hora_de, hora_até)`.
## Área Time (vinda do Fazeno)

Tarefas do time, criação de produtos (4 etapas com checklist) e chuva de ideias. Telas em `web/src/pages/time`, regras em `web/src/lib/time.ts`.

- Tabelas: `equipe`, `etiquetas`, `tarefas`, `colecoes`, `modelos`, `produtos_criacao`, `ideias`; imagens no bucket privado `time`.
- **Código dos produtos** (`AP0001`, `AB0001`…): só os que vieram do Fazeno. O banco não deixa o site criar nem mudar código; produto novo fica "Sem código" até a nomenclatura nova ser definida.
- Avisos no Discord pela Edge Function `avisar-discord` (nova tarefa, @menção em produto, botão Lançar). Segredo: `DISCORD_BOT_TOKEN`. Quem é marcado vem de `equipe.discord_id`.

## Cupons (tela Cupons, por loja)

Análise de todos os cupons, ranking de creators e comissão. Lê `cupons_painel(loja, início, fim)`; a aba Comissões (só admin) lê `cupons_comissoes(loja, mês)`.

- Base: pedidos pagos, sem cancelados. Vendas do cupom = subtotal atual (sem frete, depois do desconto e dos estornos).
- Canal de divulgação pelo começo do código (regra fixa, vale para todo o histórico): `VIP…` = Grupo VIP (WhatsApp), `APP…` = App (push). E-mail ainda sem padrão.
- `cupons`: cadastro por loja e código (tipo `vip` / `app` / `creator` / `promocao` / `pos_venda` / `interno`, nome, redes, Pix, % de comissão, início da comissão, saldo do sistema antigo). Cupom sem cadastro recebe tipo sugerido por `cupom_tipo_sugerido` (5% com nome de pessoa = creator).
- Comissão: % (padrão 10) sobre as vendas do mês; abaixo de R$ 100 acumula. `comissoes_pagas` guarda o que foi pago por mês (`comissao_pagar`, `comissao_desfazer`). Conta a partir de 01/11/2026.
- Pix e comissão só para admin; o time edita tipo, nome e redes por `cupom_salvar`.

## Gastos com IA (tela Gastos com IA, por loja)

Imagens geradas pelo Customily (Gemini) na página do produto: gerações, fotos enviadas, erros e custo estimado por produto, comparados com pedidos e receita.

- Coleta: `scripts/ia-tema.liquid` no `theme.liquid` de cada loja (logo depois de `<head>`, antes de `{{ content_for_header }}`). Ele observa as requisições de geração do widget (`GEN_PATTERN`) e o campo de upload, e envia para a Edge Function `ia-coleta`, que grava em `ia_eventos`. Para achar a URL da geração: abrir um produto com `?ai_debug=1` e ver o console.
- Custo: `ia_custos` guarda a fatura mensal do Gemini (as duas lojas) e, opcional, as requisições do mês no painel do Gemini. Custo por geração = fatura ÷ requisições (ou ÷ gerações registradas). Mês sem fatura usa o último custo lançado. Lançado na própria tela (`ia_custo_salvar`, só admin).
- A tela lê `ia_painel(loja, início, fim)`. Produtos agrupados pela família; custo só para admin.

## Trocas (tela Trocas, por loja)

Substitui o TroqueCommerce. Sem logística reversa: a peça fica com o cliente.

- **Página da loja em etapas** (pedido → produtos → motivo → solução → detalhes → vale-compras se escolheu reembolso → revisão). Sem cabeçalho e rodapé do tema: layout `scripts/layout-pharol-trocas.liquid` (salvar como `layout/pharol-trocas.liquid`) e modelo `scripts/page-trocas.json` (`templates/page.trocas.json`, com `"layout": "pharol-trocas"`).
- **Vale-compras**: quando o cliente escolhe reembolso, a página oferece vale no valor dos itens + bônus (`trocas_config.vale_bonus`). Aceito = solução `vale`, emitido à mão (cartão-presente) e o código registrado no Pharol.
- **Seção**: `scripts/pharol-trocas.liquid` (salvar como `sections/pharol-trocas.liquid` no tema e adicionar numa página, ex.: `/pages/trocas`). O cliente informa pedido + e-mail, escolhe itens, motivo e solução (troca de tamanho/modelo, reenvio ou reembolso), descreve e manda fotos. Recebe um protocolo (`AP-0001`, `AB-0001`) e acompanha na mesma página. Aceita `?pedido=…&email=…` e `?protocolo=…` no link.
- **Edge Function `trocas-portal`** (pública): lê o pedido direto da Shopify, confere o e-mail e o prazo, grava em `trocas` (`troca_criar`) e as fotos no bucket privado `trocas`. Avisa no Discord se a política tiver canal.
- **Edge Function `trocas-shopify`** (com login): pedido de troca/reenvio de R$ 0 (rascunho + finalizar, mesma variante ou a nova, toda a personalização do item, tag `troca` e o protocolo) e reembolso pelo `suggestedRefund` da Shopify. Precisa das permissões `write_draft_orders` e `write_orders` no app de cada loja.
- Tabelas: `trocas`, `trocas_eventos` (histórico; `publico` = o cliente vê), `trocas_config` (prazo, motivos, texto, canal do Discord). A tela lê `trocas_lista`, `troca_eventos`, `trocas_resumo` e grava por `troca_atualizar`, `troca_nota`, `trocas_config_salvar`.
- Pedidos de troca criados pelo Pharol saem de `v_orders` e viram tipo `troca` em `v_itens_familia` (não contam como venda).
