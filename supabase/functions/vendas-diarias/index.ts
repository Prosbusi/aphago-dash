// Vendas e custo de produto por dia (tabela vendas_diarias), direto da Shopify, para a projeção diária.
// Venda = valor original do pedido pago (pago, parcialmente reembolsado ou reembolsado), no dia do pedido (São Paulo).
// Estorno = cada reembolso, no dia em que foi feito (tabela estornos), como no relatório de vendas da Shopify.
// Custo = custo atual da variante na Shopify (inventoryItem.unitCost) × quantidade atual da linha.
// Também grava, para o Financeiro: fin_pedido_fornecedor (custo e frete cobrado por pedido × fornecedor),
// fin_pedido_pagamento (taxa da Appmax por pedido) e fin_itens_sem_custo (itens sem custo na Shopify).
// Corpo: { store, mode }
//   mode "recente" (padrão): hoje e os 2 dias anteriores, por consulta paginada.
//   mode "historico": { desde, ate, restart? } — operações em massa (bulk) em blocos de 5 dias, do mais recente para trás; chame de novo até "concluido".
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const API_VERSION = "2026-07";
const STORES: Record<string, { prefix: string; shop: string }> = {
  aphago: { prefix: "", shop: "usematerne.myshopify.com" },
  abrasso: { prefix: "ABRASSO_", shop: "abrasso.myshopify.com" },
};
const PAGO = new Set(["PAID", "PARTIALLY_REFUNDED", "REFUNDED"]);

const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const diaSP = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(iso));
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const money = (s?: { shopMoney?: { amount?: string } } | null) => Number(s?.shopMoney?.amount ?? 0) || 0;

async function conexao(store: string) {
  const cfg = STORES[store];
  if (!cfg) throw new Error(`loja desconhecida: ${store}`);
  const shop = Deno.env.get(`${cfg.prefix}SHOPIFY_SHOP`) ?? cfg.shop;
  const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: Deno.env.get(`${cfg.prefix}SHOPIFY_CLIENT_ID`),
      client_secret: Deno.env.get(`${cfg.prefix}SHOPIFY_CLIENT_SECRET`),
      grant_type: "client_credentials",
    }),
  });
  if (!res.ok) throw new Error(`token Shopify ${res.status}`);
  const token = (await res.json()).access_token as string;
  const gql = async (query: string, variables: Record<string, unknown> = {}) => {
    for (let t = 0; t < 5; t++) {
      const r = await fetch(`https://${shop}/admin/api/${API_VERSION}/graphql.json`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
        body: JSON.stringify({ query, variables }),
      });
      const b = await r.json();
      if (r.status === 429 || b.errors?.some((e: { extensions?: { code?: string } }) => e.extensions?.code === "THROTTLED")) { await sleep(2000 * (t + 1)); continue; }
      if (b.errors) throw new Error(JSON.stringify(b.errors));
      const th = b.extensions?.cost?.throttleStatus;
      if (th && th.currentlyAvailable < 500) await sleep(((500 - th.currentlyAvailable) / th.restoreRate) * 1000);
      return b.data;
    }
    throw new Error("Shopify: limite de requisições");
  };
  return gql;
}

type Dia = { vendas: number; pedidos: number; unidades: number; custo_linhas: number; receita_com_custo: number; receita_sem_custo: number };
const vazio = (): Dia => ({ vendas: 0, pedidos: 0, unidades: 0, custo_linhas: 0, receita_com_custo: 0, receita_sem_custo: 0 });

function somarLinha(d: Dia, qtd: number, receita: number, custoUnit: number | null) {
  d.unidades += qtd;
  if (custoUnit != null && custoUnit > 0) { d.custo_linhas += custoUnit * qtd; d.receita_com_custo += receita; }
  else d.receita_sem_custo += receita;
}

// Custo congelado: meses já fechados guardam o custo com que foram gravados; refazer o histórico
// atualiza vendas, estornos e pagamentos, mas não muda mais o custo (mudança de custo na Shopify vale daqui para frente).
async function gravar(store: string, desde: string, ate: string, dias: Map<string, Dia>, congelar = false) {
  const antigos = new Map<string, { custo_linhas: number; receita_com_custo: number; receita_sem_custo: number }>();
  if (congelar) {
    const { data } = await supabase.from("vendas_diarias").select("dia,custo_linhas,receita_com_custo,receita_sem_custo").eq("store", store).gte("dia", desde).lte("dia", ate);
    for (const r of data ?? []) antigos.set(r.dia, { custo_linhas: Number(r.custo_linhas), receita_com_custo: Number(r.receita_com_custo), receita_sem_custo: Number(r.receita_sem_custo) });
  }
  const rows = [];
  for (let d = desde; d <= ate; d = addDays(d, 1)) {
    const v = dias.get(d) ?? vazio();
    const r2 = (n: number) => Math.round(n * 100) / 100;
    rows.push({
      store, dia: d, vendas: r2(v.vendas), pedidos: v.pedidos, unidades: v.unidades, custo_linhas: r2(v.custo_linhas),
      receita_com_custo: r2(v.receita_com_custo), receita_sem_custo: r2(v.receita_sem_custo), atualizado_em: new Date().toISOString(),
      ...(antigos.get(d) ?? {}),
    });
  }
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await supabase.from("vendas_diarias").upsert(rows.slice(i, i + 500), { onConflict: "store,dia" });
    if (error) throw new Error(`vendas_diarias: ${error.message}`);
  }
  return rows.length;
}

// Financeiro: custo e frete cobrado por pedido × fornecedor (tabela fin_pedido_fornecedor).
// O frete cobrado do cliente é dividido entre os fornecedores do pedido pela receita de cada um.
type PF = { store: string; order_id: string; pedido: string | null; dia: string; vendor: string; itens: number; receita: number; custo: number; receita_sem_custo: number; itens_sem_custo: number; frete_cobrado: number };
type PedidoPF = { store: string; order_id: string; pedido: string | null; dia: string; frete: number; porVendor: Map<string, PF> };
function novoPedidoPF(store: string, o: { id: string; name?: string; createdAt: string; totalShippingPriceSet?: unknown }): PedidoPF {
  // deno-lint-ignore no-explicit-any
  return { store, order_id: o.id, pedido: o.name ? o.name.replace(/^#/, "").toUpperCase() : null, dia: diaSP(o.createdAt), frete: money(o.totalShippingPriceSet as any), porVendor: new Map() };
}
// Variante que é kit ("2 Canecas (Casal)"): cada unidade vendida conta como N itens do fornecedor.
// O custo da variante na Shopify já é o do kit, então o custo continua custo × quantidade.
function unidadesPorVariante(variante: string | null | undefined): number {
  const m = (variante ?? "").match(/(\d+)\s*canecas?\b/i);
  const n = m ? Number(m[1]) : 1;
  return n >= 1 && n <= 20 ? n : 1;
}
function linhaPF(p: PedidoPF, vendor: string, qtdLinha: number, receita: number, custoUnit: number | null, variante?: string | null) {
  const v = vendor ?? "";
  const qtd = qtdLinha * unidadesPorVariante(variante);
  const r = p.porVendor.get(v) ?? { store: p.store, order_id: p.order_id, pedido: p.pedido, dia: p.dia, vendor: v, itens: 0, receita: 0, custo: 0, receita_sem_custo: 0, itens_sem_custo: 0, frete_cobrado: 0 };
  r.itens += qtd;
  r.receita += receita;
  if (custoUnit != null && custoUnit > 0) r.custo += custoUnit * qtdLinha;
  else if (qtd > 0) { r.receita_sem_custo += receita; r.itens_sem_custo += qtd; }
  p.porVendor.set(v, r);
}
function fecharPF(p: PedidoPF): PF[] {
  const linhas = [...p.porVendor.values()].filter((r) => r.itens > 0 || r.receita > 0);
  const totR = linhas.reduce((a, r) => a + r.receita, 0);
  const totI = linhas.reduce((a, r) => a + r.itens, 0);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  for (const r of linhas) {
    const parte = totR > 0 ? r.receita / totR : totI > 0 ? r.itens / totI : 1 / linhas.length;
    r.frete_cobrado = r2(p.frete * parte);
    r.receita = r2(r.receita); r.custo = r2(r.custo); r.receita_sem_custo = r2(r.receita_sem_custo);
  }
  return linhas;
}
async function gravarPF(store: string, desde: string, ate: string, linhas: PF[], congelar = false) {
  if (congelar) {
    const antigos = new Map<string, { custo: number; receita_sem_custo: number; itens_sem_custo: number }>();
    for (let de = 0; ; de += 1000) {
      const { data } = await supabase.from("fin_pedido_fornecedor").select("order_id,vendor,custo,receita_sem_custo,itens_sem_custo")
        .eq("store", store).gte("dia", desde).lte("dia", ate).range(de, de + 999);
      for (const r of data ?? []) antigos.set(`${r.order_id}|${r.vendor}`, { custo: Number(r.custo), receita_sem_custo: Number(r.receita_sem_custo), itens_sem_custo: r.itens_sem_custo });
      if (!data || data.length < 1000) break;
    }
    for (const l of linhas) Object.assign(l, antigos.get(`${l.order_id}|${l.vendor}`) ?? {});
  }
  const { error: e1 } = await supabase.from("fin_pedido_fornecedor").delete().eq("store", store).gte("dia", desde).lte("dia", ate);
  if (e1) throw new Error(`fin_pedido_fornecedor: ${e1.message}`);
  const agora = new Date().toISOString();
  const rows = linhas.map((l) => ({ ...l, atualizado_em: agora }));
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await supabase.from("fin_pedido_fornecedor").upsert(rows.slice(i, i + 500), { onConflict: "store,order_id,vendor" });
    if (error) throw new Error(`fin_pedido_fornecedor: ${error.message}`);
  }
}

// Financeiro: taxa da Appmax por pedido (fin_pedido_pagamento) e itens vendidos sem custo na Shopify (fin_itens_sem_custo).
// Taxas da Appmax (conferidas na planilha de pedidos de maio/26):
//   cartão: 3,49% sobre o valor cobrado do cliente (total + juros do parcelamento) + R$ 0,99 por venda aprovada;
//           os juros (1,99% ao mês, tabela Price) são pagos pelo cliente, então a taxa por parcela fica 3,49% × (1 + juros);
//   Pix: 0,98% (sem o R$ 0,99); boleto: R$ 3,49 + R$ 0,99. Mínimos: Pix R$ 1,00 e cartão R$ 3,00 por venda.
//   Fica de fora a AppMarketing (20% da venda recuperada pela Appmax), que a Shopify não mostra.
const JUROS_MES = 0.0199;
const jurosParcelas = (p: number) => (p > 1 ? (p * JUROS_MES) / (1 - Math.pow(1 + JUROS_MES, -p)) - 1 : 0);
type Pag = { store: string; order_id: string; pedido: string | null; dia: string; total: number; metodo: string; parcelas: number | null; gateway: string; taxa: number; appmax_id: string | null };
// deno-lint-ignore no-explicit-any
function pagamento(store: string, o: any): Pag {
  const attrs = new Map<string, string>(((o.customAttributes ?? []) as { key: string; value: string }[]).map((a) => [a.key, a.value]));
  const gateway = ((o.paymentGatewayNames ?? []) as string[]).join(", ");
  const tipo = (attrs.get("payment_type") ?? "").toLowerCase();
  const g = gateway.toLowerCase();
  const metodo = /pix/.test(tipo) || /pix/.test(g) ? "pix"
    : /boleto|billet|bank_slip/.test(tipo) || /boleto/.test(g) ? "boleto"
    : /credit|card|cart/.test(tipo) || /cart|card|cr[eé]dito/.test(g) ? "cartao" : "outro";
  const parc = Number(attrs.get("payment_installment") ?? "");
  const parcelas = metodo === "cartao" ? (Number.isFinite(parc) && parc >= 1 ? Math.min(12, Math.round(parc)) : 1) : null;
  const total = money(o.totalPriceSet);
  let taxa = 0;
  if (total > 0) {
    taxa = metodo === "pix" ? Math.max(total * 0.0098, 1)
      : metodo === "boleto" ? 3.49 + 0.99
      : Math.max(total * (1 + jurosParcelas(parcelas ?? 1)) * 0.0349 + 0.99, 3);
  }
  return { store, order_id: o.id, pedido: o.name ? o.name.replace(/^#/, "").toUpperCase() : null, dia: diaSP(o.createdAt), total, metodo, parcelas, gateway, taxa: Math.round(taxa * 100) / 100, appmax_id: attrs.get("appmax_order_id") ?? null };
}
type SemCusto = { store: string; order_id: string; line_id: string; pedido: string | null; dia: string; product_id: string | null; titulo: string; variante: string | null; sku: string | null; vendor: string; qtd: number; receita: number };
// deno-lint-ignore no-explicit-any
function semCusto(store: string, o: { id: string; name?: string; createdAt: string }, li: any): SemCusto | null {
  const custo = li.variant?.inventoryItem?.unitCost?.amount;
  const qtd = li.currentQuantity ?? 0;
  if (qtd <= 0 || (custo != null && Number(custo) > 0)) return null;
  return {
    store, order_id: o.id, line_id: li.id, pedido: o.name ? o.name.replace(/^#/, "").toUpperCase() : null, dia: diaSP(o.createdAt),
    product_id: li.product?.id ?? null, titulo: li.title ?? "", variante: li.variantTitle ?? null, sku: li.sku ?? null,
    vendor: li.product?.vendor ?? "", qtd, receita: Math.round(money(li.discountedTotalSet) * 100) / 100,
  };
}
async function regravar(tabela: string, conflito: string, store: string, desde: string, ate: string, linhas: Record<string, unknown>[]) {
  const { error: e1 } = await supabase.from(tabela).delete().eq("store", store).gte("dia", desde).lte("dia", ate);
  if (e1) throw new Error(`${tabela}: ${e1.message}`);
  for (let i = 0; i < linhas.length; i += 500) {
    const { error } = await supabase.from(tabela).upsert(linhas.slice(i, i + 500), { onConflict: conflito });
    if (error) throw new Error(`${tabela}: ${error.message}`);
  }
}
async function gravarExtras(store: string, desde: string, ate: string, pags: Pag[], sem: SemCusto[], congelar = false) {
  await regravar("fin_pedido_pagamento", "store,order_id", store, desde, ate, pags);
  if (!congelar) await regravar("fin_itens_sem_custo", "store,order_id,line_id", store, desde, ate, sem);
}

type Estorno = { refund_id: string; store: string; order_id: string; pedido: string | null; pedido_dia: string; dia: string; valor: number; cancelado: boolean; atualizado_em: string };
// deno-lint-ignore no-explicit-any
function estornosDoPedido(store: string, o: any): Estorno[] {
  return (o.refunds ?? [])
    // deno-lint-ignore no-explicit-any
    .map((r: any) => ({
      refund_id: r.id, store, order_id: o.id, pedido: o.name ?? null, pedido_dia: diaSP(o.createdAt), dia: diaSP(r.createdAt),
      valor: Math.round(money(r.totalRefundedSet) * 100) / 100, cancelado: !!o.cancelledAt, atualizado_em: new Date().toISOString(),
    }))
    .filter((e: Estorno) => e.valor > 0);
}
async function gravarEstornos(todos: Estorno[]) {
  // o mesmo pedido pode vir nas duas buscas (criados e alterados recentemente): um reembolso só uma vez
  const lista = [...new Map(todos.map((e) => [e.refund_id, e])).values()];
  for (let i = 0; i < lista.length; i += 500) {
    const { error } = await supabase.from("estornos").upsert(lista.slice(i, i + 500), { onConflict: "refund_id" });
    if (error) throw new Error(`estornos: ${error.message}`);
  }
}

const filtro = (desde: string, ate: string) => `created_at:>='${desde}T00:00:00-03:00' AND created_at:<'${addDays(ate, 1)}T00:00:00-03:00'`;

const PAGINADA = `
query ($after: String, $q: String!) {
  orders(first: 10, after: $after, query: $q) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id name createdAt cancelledAt displayFinancialStatus paymentGatewayNames customAttributes { key value }
      totalPriceSet { shopMoney { amount } }
      totalShippingPriceSet { shopMoney { amount } }
      refunds(first: 10) { id createdAt totalRefundedSet { shopMoney { amount } } }
      lineItems(first: 25) { nodes { id title variantTitle sku currentQuantity discountedTotalSet { shopMoney { amount } } product { id vendor } variant { inventoryItem { unitCost { amount } } } } }
    }
  }
}`;

const ESTORNOS = `
query ($after: String, $q: String!) {
  orders(first: 50, after: $after, query: $q) {
    pageInfo { hasNextPage endCursor }
    nodes { id name createdAt cancelledAt refunds(first: 10) { id createdAt totalRefundedSet { shopMoney { amount } } } }
  }
}`;

async function recente(store: string) {
  const gql = await conexao(store);
  const ate = diaSP(new Date().toISOString());
  const desde = addDays(ate, -2);
  const dias = new Map<string, Dia>();
  const estornos: Estorno[] = [];
  const pfs: PF[] = [];
  const pags: Pag[] = [];
  const sem: SemCusto[] = [];
  let after: string | null = null;
  do {
    const data = await gql(PAGINADA, { after, q: filtro(desde, ate) });
    // deno-lint-ignore no-explicit-any
    for (const o of data.orders.nodes as any[]) {
      estornos.push(...estornosDoPedido(store, o));
      if (!PAGO.has(o.displayFinancialStatus)) continue;
      const dia = diaSP(o.createdAt);
      const d = dias.get(dia) ?? vazio();
      d.vendas += money(o.totalPriceSet);
      d.pedidos += 1;
      const pf = novoPedidoPF(store, o);
      pags.push(pagamento(store, o));
      for (const li of o.lineItems.nodes) {
        const sc = semCusto(store, o, li);
        if (sc) sem.push(sc);
        const custo = li.variant?.inventoryItem?.unitCost?.amount;
        const c = custo != null ? Number(custo) : null;
        somarLinha(d, li.currentQuantity ?? 0, money(li.discountedTotalSet), c);
        linhaPF(pf, li.product?.vendor ?? "", li.currentQuantity ?? 0, money(li.discountedTotalSet), c, li.variantTitle);
      }
      pfs.push(...fecharPF(pf));
      dias.set(dia, d);
    }
    after = data.orders.pageInfo.hasNextPage ? data.orders.pageInfo.endCursor : null;
  } while (after);
  // reembolsos feitos nestes dias em pedidos mais antigos (o pedido é atualizado quando recebe o reembolso)
  after = null;
  do {
    const data = await gql(ESTORNOS, { after, q: `updated_at:>='${desde}T00:00:00-03:00' AND (financial_status:refunded OR financial_status:partially_refunded)` });
    // deno-lint-ignore no-explicit-any
    for (const o of data.orders.nodes as any[]) estornos.push(...estornosDoPedido(store, o));
    after = data.orders.pageInfo.hasNextPage ? data.orders.pageInfo.endCursor : null;
  } while (after);
  // vendas primeiro: um problema nos estornos não pode deixar a venda do dia parada
  const gravados = await gravar(store, desde, ate, dias);
  await gravarEstornos(estornos);
  try { await gravarPF(store, desde, ate, pfs); } catch (e) { console.error(e); }
  try { await gravarExtras(store, desde, ate, pags, sem); } catch (e) { console.error(e); }
  return { desde, ate, dias: gravados, estornos: estornos.length, pedidos_fornecedor: pfs.length, pagamentos: pags.length, sem_custo: sem.length };
}

// Operação em massa (bulk) de um intervalo: devolve o id da operação.
async function abrirBulk(gql: Awaited<ReturnType<typeof conexao>>, desde: string, ate: string): Promise<string> {
  const consulta = `{
    orders(query: "${filtro(desde, ate)}") {
      edges { node {
        id name createdAt cancelledAt displayFinancialStatus paymentGatewayNames customAttributes { key value }
        totalPriceSet { shopMoney { amount } }
        totalShippingPriceSet { shopMoney { amount } }
        refunds { id createdAt totalRefundedSet { shopMoney { amount } } }
        lineItems { edges { node { id title variantTitle sku currentQuantity discountedTotalSet { shopMoney { amount } } product { id vendor } variant { inventoryItem { unitCost { amount } } } } } }
      } }
    }
  }`;
  const data = await gql(
    `mutation ($q: String!) { bulkOperationRunQuery(query: $q) { bulkOperation { id status } userErrors { field message } } }`,
    { q: consulta },
  );
  const r = data.bulkOperationRunQuery;
  if (r.userErrors?.length) throw new Error(JSON.stringify(r.userErrors));
  return r.bulkOperation.id;
}

// Lê o resultado de uma operação em massa concluída e soma por dia.
async function lerBulk(store: string, url: string | null) {
  const dias = new Map<string, Dia>();
  const estornos: Estorno[] = [];
  const pedidos = new Map<string, Dia | null>();
  const pfMap = new Map<string, PedidoPF>();
  const pags: Pag[] = [];
  const sem: SemCusto[] = [];
  const pedidoInfo = new Map<string, { id: string; name?: string; createdAt: string }>();
  const fechar = () => [...pfMap.values()].flatMap(fecharPF);
  if (!url) return { dias, estornos, pfs: [] as PF[], pags, sem };
  const res = await fetch(url);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let resto = "";
  const linha = (l: string) => {
    if (!l) return;
    const o = JSON.parse(l);
    if (o.__parentId) {
      const d = pedidos.get(o.__parentId);
      if (!d) return;
      const custo = o.variant?.inventoryItem?.unitCost?.amount;
      const c = custo != null ? Number(custo) : null;
      somarLinha(d, o.currentQuantity ?? 0, money(o.discountedTotalSet), c);
      const pf = pfMap.get(o.__parentId);
      if (pf) linhaPF(pf, o.product?.vendor ?? "", o.currentQuantity ?? 0, money(o.discountedTotalSet), c, o.variantTitle);
      const info = pedidoInfo.get(o.__parentId);
      const sc = info ? semCusto(store, info, o) : null;
      if (sc) sem.push(sc);
      return;
    }
    estornos.push(...estornosDoPedido(store, o));
    if (!PAGO.has(o.displayFinancialStatus)) { pedidos.set(o.id, null); return; }
    const dia = diaSP(o.createdAt);
    const d = dias.get(dia) ?? vazio();
    d.vendas += money(o.totalPriceSet);
    d.pedidos += 1;
    dias.set(dia, d);
    pedidos.set(o.id, d);
    pfMap.set(o.id, novoPedidoPF(store, o));
    pedidoInfo.set(o.id, { id: o.id, name: o.name, createdAt: o.createdAt });
    pags.push(pagamento(store, o));
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    resto += value;
    const partes = resto.split("\n");
    resto = partes.pop() ?? "";
    for (const p of partes) linha(p);
  }
  linha(resto);
  return { dias, estornos, pfs: fechar(), pags, sem };
}

const fimDoMes = (mes: string) => addDays(`${addMes(mes, 1)}-01`, -1);
function addMes(mes: string, n: number) {
  const [a, m] = mes.split("-").map(Number);
  const d = new Date(Date.UTC(a, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

// Histórico em blocos de 5 dias (1–5, 6–10, … 26–fim), do mês atual para trás: um mês inteiro (ou meio) de julho
// ou Black Friday estoura o limite de processamento da função. Cada chamada coleta o bloco pronto e abre o anterior.
type Estado = { mes: string; parte?: number; primeiro: string; op: string | null; concluido?: string; recalcular_custo?: boolean };
const BLOCO = 5;
const partes = (mes: string) => Math.ceil(Number(fimDoMes(mes).slice(8, 10)) / BLOCO);
function faixa(e: Estado, hoje: string) {
  const n = partes(e.mes);
  const parte = Math.min(e.parte ?? n, n);
  const ini = `${e.mes}-${String((parte - 1) * BLOCO + 1).padStart(2, "0")}`;
  const fim = parte === n ? fimDoMes(e.mes) : `${e.mes}-${String(parte * BLOCO).padStart(2, "0")}`;
  return { ini, fim: [fim, hoje].sort()[0], fimBulk: fim };
}
function anterior(e: Estado): Estado {
  const parte = Math.min(e.parte ?? partes(e.mes), partes(e.mes));
  if (parte > 1) return { ...e, parte: parte - 1, op: null };
  const mes = addMes(e.mes, -1);
  return { ...e, mes, parte: partes(mes), op: null };
}
async function historico(store: string, body: { desde?: string; ate?: string; restart?: boolean; recalcular_custo?: boolean }) {
  const chave = `vendas_diarias_hist:${store}`;
  const { data: st } = await supabase.from("sync_state").select("cursor").eq("source", chave).maybeSingle();
  const hoje = diaSP(new Date().toISOString());
  let estado: Estado =
    st?.cursor && !body.restart ? JSON.parse(st.cursor) : { mes: (body.ate ?? hoje).slice(0, 7), parte: partes((body.ate ?? hoje).slice(0, 7)), primeiro: (body.desde ?? "2025-01-01").slice(0, 7), op: null, recalcular_custo: !!body.recalcular_custo };
  if (estado.concluido === "sim") return { status: "concluido" };
  const gql = await conexao(store);
  let gravados = 0;
  if (estado.op) {
    const data = await gql(`query ($id: ID!) { node(id: $id) { ... on BulkOperation { status errorCode url } } }`, { id: estado.op });
    const op = data.node;
    if (op.status === "CREATED" || op.status === "RUNNING") return { status: "rodando", mes: estado.mes, parte: estado.parte };
    if (op.status !== "COMPLETED") throw new Error(`operação ${op.status} ${op.errorCode ?? ""} no mês ${estado.mes}`);
    const { ini, fim } = faixa(estado, hoje);
    const lido = await lerBulk(store, op.url);
    // mês fechado (antes do mês atual): mantém o custo já gravado; "recalcular_custo": true no cursor refaz o custo
    const congelar = estado.mes < hoje.slice(0, 7) && !estado.recalcular_custo;
    await gravarEstornos(lido.estornos);
    gravados = await gravar(store, ini, fim, lido.dias, congelar);
    try { await gravarPF(store, ini, fim, lido.pfs, congelar); } catch (e) { console.error(e); }
    try { await gravarExtras(store, ini, fim, lido.pags, lido.sem, congelar); } catch (e) { console.error(e); }
    estado = anterior(estado);
  }
  if (estado.mes >= estado.primeiro) {
    const { ini, fimBulk } = faixa(estado, hoje);
    estado.op = await abrirBulk(gql, ini, fimBulk);
  } else estado.concluido = "sim";
  await supabase.from("sync_state").upsert({ source: chave, cursor: JSON.stringify(estado), last_run_at: new Date().toISOString() });
  return { status: estado.concluido ? "concluido" : "proximo", mes: estado.mes, parte: estado.parte, dias_gravados: gravados };
}

async function authorized(req: Request): Promise<boolean> {
  const key = req.headers.get("x-sync-key");
  if (!key) return false;
  const { data, error } = await supabase.rpc("check_sync_key", { k: key });
  return !error && data === true;
}

Deno.serve(async (req) => {
  if (!(await authorized(req))) return new Response("unauthorized", { status: 401 });
  const body = await req.json().catch(() => ({}));
  const store: string = body.store ?? "aphago";
  const mode: string = body.mode ?? "recente";
  try {
    const r = mode === "historico" ? await historico(store, body) : await recente(store);
    await supabase.from("sync_log").insert({ source: `vendas_diarias:${store}`, rows_read: 0, status: "ok" });
    return Response.json({ store, mode, ...r });
  } catch (e) {
    await supabase.from("sync_log").insert({ source: `vendas_diarias:${store}`, rows_read: 0, status: "erro", error: String(e) });
    return Response.json({ store, mode, error: String(e) }, { status: 500 });
  }
});
