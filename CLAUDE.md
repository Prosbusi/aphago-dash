
## Lucro
- Uma só fórmula: `public.lucro_calc(vendas, custo, marketing, ia, gateway, apps, imposto)` no banco. Início (`painel_inicio`) e Projeção (`projecao_diaria`) usam ela.
- Gateway, apps e imposto vêm de `public.custos_operacao(store, inicio, fim)`: lançamento do Financeiro no mês (seções gateways, apps_shopify, impostos) ou, sem lançamento, a estimativa (3,5% e 5% das vendas, 14% do lucro bruto).
- Novo custo ou mudança na conta: altere `lucro_calc` e os textos de explicação (Início e Projeção), nunca uma tela só.
