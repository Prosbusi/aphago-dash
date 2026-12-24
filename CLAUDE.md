
## Lucro
- Uma só fórmula: `public.lucro_calc(vendas, custo, marketing, ia, gateway, apps, imposto)` no banco. Início (`painel_inicio`) e Projeção (`projecao_diaria`) usam ela.
- Gateway, apps e imposto vêm de `public.custos_operacao(store, inicio, fim)`. Gateway = taxa da Appmax por pedido (`fin_pedido_pagamento`, gravada pela coleta vendas-diarias; dia sem pedido coletado = 3,5% das vendas) + lançamentos da seção gateways. Apps e imposto = lançamento do Financeiro no mês ou, sem lançamento, a estimativa (5% das vendas, 14% do lucro bruto).
- Taxa Appmax (conferida na planilha de maio/26): cartão 3,49% × (total + juros Price 1,99% a.m. pagos pelo cliente) + R$ 0,99; Pix 0,98% sem fixo; boleto R$ 3,49 + R$ 0,99; mínimo R$ 1,00 no Pix e R$ 3,00 no cartão. AppMarketing (20% das vendas recuperadas pela Appmax) não aparece na Shopify: lançar em Gateways.
- Custo de produto congelado nos meses fechados: o modo histórico de vendas-diarias não reescreve custo de mês anterior ao atual (só com "recalcular_custo": true no cursor).
- Imposto do Meta (13,82%) só a partir de 01/01/2026 (`imposto_meta_taxa(dia)`); em 2025 a Meta não repassava PIS/Cofins e ISS.
- Novo custo ou mudança na conta: altere `lucro_calc` e os textos de explicação (Início e Projeção), nunca uma tela só.
