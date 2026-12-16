// trocas-shopify — botões da tela Trocas do Pharol (precisa de login; vale a regra de acesso por loja).
// Corpo:
//   { acao: "permissoes", store }          -> confere se o app da loja tem write_draft_orders e write_orders
//   { acao: "pedido", id }                 -> DESLIGADO: troca/reenvio são manuais (reembolso na INK antes)
//   { acao: "previa_reembolso", id }       -> quanto a Shopify sugere estornar pelos itens da solicitação
//   { acao: "reembolsar", id, valor, notificar } -> estorna o valor (até o sugerido) no pedido original
//   { acao: "rastreio", id, notificar }    -> grava o link de rastreio da troca (trocas.rastreio_url) no envio do pedido
//                                              original e, com notificar, a Shopify manda o e-mail de atualização de envio
// Pedido de troca: mesmo produto, a variante nova (se houver) e toda a personalização do item original
// (inclusive os campos ocultos do Customily), 100% de desconto, mesmo endereço, tag "troca" e o protocolo.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const API_VERSION = "2026-07";
const STORES: Record<string, { prefix: string; shop: string }> = {
  aphago: { prefix: "", shop: "usematerne.myshopify.com" },
  abrasso: { prefix: "ABRASSO_", shop: "abrasso.myshopify.com" },
};
const PERMISSOES = ["write_draft_orders", "write_orders"];
// rastreio: o envio pode ser da loja (merchant managed) ou de um app de fulfillment como a INK (third party)
const PERMISSOES_RASTREIO = ["write_merchant_managed_fulfillment_orders", "write_third_party_fulfillment_orders"];

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

async function shopify(store: string) {
  const cfg = STORES[store];
  if (!cfg) throw new Error(`loja desconhecida: ${store}`);
  const id = Deno.env.get(`${cfg.prefix}SHOPIFY_CLIENT_ID`);
  const secret = Deno.env.get(`${cfg.prefix}SHOPIFY_CLIENT_SECRET`);
  const shop = Deno.env.get(`${cfg.prefix}SHOPIFY_SHOP`) ?? cfg.shop;
  if (!id || !secret) throw new Error("loja sem credenciais da Shopify");
  const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: id, client_secret: secret, grant_type: "client_credentials" }),
  });
  if (!res.ok) throw new Error(`token Shopify ${res.status}`);
  return { shop, token: (await res.json()).access_token as string };
}

async function gql(c: { shop: string; token: string }, query: string, variables: Record<string, unknown>) {
  for (let i = 0; i < 4; i++) {
    const res = await fetch(`https://${c.shop}/admin/api/${API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": c.token },
      body: JSON.stringify({ query, variables }),
    });
    const body = await res.json();
    const throttled = body.errors?.some?.((e: { extensions?: { code?: string } }) => e.extensions?.code === "THROTTLED");
    if (res.status === 429 || throttled) { await sleep(1500 * (i + 1)); continue; }
    if (body.errors) {
      const txt = JSON.stringify(body.errors);
      if (/access denied|ACCESS_DENIED|required access/i.test(txt)) {
        throw new Error(/fulfillment/i.test(query)
          ? `O app da loja na Shopify ainda não tem permissão para mexer em envios (${PERMISSOES_RASTREIO.join(" e ")}).`
          : "O app da loja na Shopify ainda não tem permissão para isso (write_draft_orders / write_orders).");
      }
      throw new Error(txt.slice(0, 500));
    }
    return body.data;
  }
  throw new Error("Shopify ocupada, tente de novo em instantes");
}

type Item = {
  line_id: string; variant_id: string | null; titulo: string; variante: string | null; quantidade: number;
  propriedades: { key: string; value: string | null }[]; nova_variante_id: string | null; nova_variante: string | null;
};
type Troca = {
  id: string; store: string; protocolo: string; order_id: string; order_number: string; email: string; status: string;
  solucao: string | null; solucao_pedida: string; itens: Item[]; endereco: Record<string, string | null> | null;
  novo_pedido_id: string | null; reembolso_id: string | null; rastreio_url: string | null;
};

async function evento(id: string, quem: string, tipo: string, texto: string, publico = false) {
  await admin.from("trocas_eventos").insert({ troca_id: id, quem, tipo, texto, publico });
}

const ENDERECO = ["firstName", "lastName", "company", "address1", "address2", "city", "provinceCode", "zip", "countryCode", "phone"];
const endereco = (e: Record<string, string | null> | null) =>
  e ? Object.fromEntries(ENDERECO.filter((k) => e[k]).map((k) => [k, e[k]])) : undefined;

async function criarPedido(t: Troca, quem: string) {
  if (t.novo_pedido_id) throw new Error(`Esta solicitação já tem pedido de troca (${t.novo_pedido_id}).`);
  if (t.status === "recusada") throw new Error("Solicitação recusada.");
  const solucao = t.solucao ?? t.solucao_pedida;
  if (solucao === "reembolso") throw new Error("A solução desta solicitação é reembolso. Mude a solução para troca ou reenvio.");
  const semVariante = t.itens.filter((i) => !(i.nova_variante_id ?? i.variant_id));
  if (semVariante.length) throw new Error(`Produto não existe mais na loja: ${semVariante.map((i) => i.titulo).join(", ")}.`);

  const c = await shopify(t.store);
  const input = {
    email: t.email,
    shippingAddress: endereco(t.endereco),
    billingAddress: endereco(t.endereco),
    note: `${solucao === "troca" ? "Troca" : "Reenvio"} ${t.protocolo} · pedido original ${t.order_number}`,
    tags: ["troca", t.protocolo],
    customAttributes: [
      { key: "Pedido original", value: t.order_number },
      { key: "Protocolo troca", value: t.protocolo },
    ],
    lineItems: t.itens.map((i) => ({
      variantId: i.nova_variante_id ?? i.variant_id,
      quantity: i.quantidade,
      customAttributes: (i.propriedades ?? []).filter((a) => a.key && a.value != null).map((a) => ({ key: a.key, value: String(a.value) })),
      appliedDiscount: { valueType: "PERCENTAGE", value: 100, title: `Troca ${t.protocolo}` },
    })),
  };
  const d = await gql(c, `mutation ($input: DraftOrderInput!) {
    draftOrderCreate(input: $input) { draftOrder { id totalPriceSet { shopMoney { amount } } } userErrors { field message } }
  }`, { input });
  const errs = d.draftOrderCreate.userErrors;
  if (errs?.length) throw new Error(errs.map((e: { message: string }) => e.message).join("; "));
  const draftId = d.draftOrderCreate.draftOrder.id;

  const f = await gql(c, `mutation ($id: ID!) {
    draftOrderComplete(id: $id) { draftOrder { order { id name } } userErrors { field message } }
  }`, { id: draftId });
  const e2 = f.draftOrderComplete.userErrors;
  if (e2?.length) throw new Error(`Rascunho criado (${draftId}), mas não deu para finalizar: ${e2.map((e: { message: string }) => e.message).join("; ")}`);
  const order = f.draftOrderComplete.draftOrder.order as { id: string; name: string };
  const numero = order.name.replace(/^#/, "");

  await admin.from("trocas").update({
    novo_pedido_id: order.id, novo_pedido_numero: numero, solucao, status: "concluida",
    concluido_em: new Date().toISOString(), atualizado_em: new Date().toISOString(), atualizado_por: quem,
  }).eq("id", t.id);
  await evento(t.id, quem, "pedido", `Pedido de ${solucao === "troca" ? "troca" : "reenvio"} criado: ${numero}`, true);
  return { pedido: numero, order_id: order.id };
}

async function sugerido(c: { shop: string; token: string }, t: Troca) {
  const d = await gql(c, `query ($id: ID!, $itens: [RefundLineItemInput!]) {
    order(id: $id) {
      suggestedRefund(refundLineItems: $itens) {
        amountSet { shopMoney { amount } }
        suggestedTransactions { gateway kind amountSet { shopMoney { amount } } parentTransaction { id } }
      }
    }
  }`, { id: t.order_id, itens: t.itens.map((i) => ({ lineItemId: i.line_id, quantity: i.quantidade, restockType: "NO_RESTOCK" })) });
  const s = d.order?.suggestedRefund;
  if (!s) throw new Error("Pedido original não encontrado na Shopify.");
  return {
    total: Number(s.amountSet.shopMoney.amount),
    transacoes: (s.suggestedTransactions ?? []).map((x: { gateway: string; kind: string; amountSet: { shopMoney: { amount: string } }; parentTransaction: { id: string } | null }) => ({
      gateway: x.gateway, kind: x.kind, valor: Number(x.amountSet.shopMoney.amount), parentId: x.parentTransaction?.id ?? null,
    })) as { gateway: string; kind: string; valor: number; parentId: string | null }[],
  };
}

async function reembolsar(t: Troca, quem: string, valorPedido: number, notificar: boolean) {
  if (t.reembolso_id) throw new Error("Esta solicitação já foi reembolsada.");
  if (t.status === "recusada") throw new Error("Solicitação recusada.");
  const c = await shopify(t.store);
  const s = await sugerido(c, t);
  const valor = Math.round(Math.min(valorPedido > 0 ? valorPedido : s.total, s.total) * 100) / 100;
  if (!(valor > 0)) throw new Error("Não há valor a estornar para estes itens.");
  // reparte o valor entre as transações sugeridas, na ordem
  let resta = valor;
  const transactions = [];
  for (const x of s.transacoes) {
    if (resta <= 0) break;
    const v = Math.min(resta, x.valor);
    transactions.push({ orderId: t.order_id, parentId: x.parentId, gateway: x.gateway, kind: "REFUND", amount: v.toFixed(2) });
    resta = Math.round((resta - v) * 100) / 100;
  }
  if (!transactions.length) throw new Error("A Shopify não encontrou pagamento para estornar neste pedido.");

  const d = await gql(c, `mutation ($input: RefundInput!) {
    refundCreate(input: $input) { refund { id totalRefundedSet { shopMoney { amount } } } userErrors { field message } }
  }`, {
    input: {
      orderId: t.order_id, notify: notificar, note: `Troca ${t.protocolo}`,
      refundLineItems: t.itens.map((i) => ({ lineItemId: i.line_id, quantity: i.quantidade, restockType: "NO_RESTOCK" })),
      transactions,
    },
  });
  const errs = d.refundCreate.userErrors;
  if (errs?.length) throw new Error(errs.map((e: { message: string }) => e.message).join("; "));
  const r = d.refundCreate.refund as { id: string; totalRefundedSet: { shopMoney: { amount: string } } };
  const pago = Number(r.totalRefundedSet.shopMoney.amount);

  await admin.from("trocas").update({
    reembolso_id: r.id, reembolso_valor: pago, solucao: "reembolso", status: "concluida",
    concluido_em: new Date().toISOString(), atualizado_em: new Date().toISOString(), atualizado_por: quem,
  }).eq("id", t.id);
  await evento(t.id, quem, "reembolso", `Reembolso de R$ ${pago.toFixed(2).replace(".", ",")} feito no pedido ${t.order_number}`, true);
  return { valor: pago };
}

/** Troca o rastreio do envio do pedido original pelo link da troca. A Shopify avisa o cliente se notificar = true. */
async function atualizarRastreio(t: Troca, quem: string, notificar: boolean) {
  const url = (t.rastreio_url ?? "").trim();
  if (!/^https?:\/\//i.test(url)) throw new Error("Salve o link de rastreio da troca antes de atualizar na Shopify.");
  const c = await shopify(t.store);
  const d = await gql(c, `query ($id: ID!) { order(id: $id) { name fulfillments(first: 20) { id status createdAt trackingInfo { company number url } } } }`, { id: t.order_id });
  if (!d.order) throw new Error("Pedido original não encontrado na Shopify.");
  const envios = (d.order.fulfillments ?? []) as { id: string; status: string; createdAt: string; trackingInfo: { company: string | null; number: string | null; url: string | null }[] }[];
  const envio = envios.filter((f) => f.status !== "CANCELLED" && f.status !== "FAILURE").sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!envio) throw new Error(`O pedido ${t.order_number} ainda não tem envio na Shopify; não há rastreio para trocar.`);
  // código = último pedaço do link (ex.: .../tracking/11011/INK422875API)
  const ultimo = decodeURIComponent(url.split(/[?#]/)[0].replace(/\/+$/, "").split("/").pop() ?? "");
  const numero = /^[A-Za-z0-9-]{6,40}$/.test(ultimo) ? ultimo : null;
  const u = await gql(c, `mutation ($id: ID!, $info: FulfillmentTrackingInput!, $n: Boolean) {
    fulfillmentTrackingInfoUpdate(fulfillmentId: $id, trackingInfoInput: $info, notifyCustomer: $n) {
      fulfillment { trackingInfo { number url } } userErrors { field message } } }`,
    { id: envio.id, info: { url, ...(numero ? { number: numero } : {}) }, n: notificar });
  const errs = u.fulfillmentTrackingInfoUpdate.userErrors;
  if (errs?.length) throw new Error(errs.map((e: { message: string }) => e.message).join("; "));
  const antes = envio.trackingInfo.map((x) => [x.company, x.number, x.url].filter(Boolean).join(" · ")).join(" | ") || "sem rastreio";
  await admin.from("trocas").update({ rastreio_shopify_em: new Date().toISOString(), atualizado_em: new Date().toISOString(), atualizado_por: quem }).eq("id", t.id);
  await evento(t.id, quem, "rastreio", `Rastreio do pedido ${t.order_number} trocado na Shopify (antes: ${antes})`);
  await evento(t.id, quem, "rastreio", notificar ? "Rastreio atualizado no seu pedido; enviamos um e-mail com o novo link" : "Rastreio atualizado no seu pedido", true);
  return { ok: true, numero, notificado: notificar };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let trocaId: string | null = null;
  let quem = "";
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      auth: { persistSession: false },
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: u } = await db.auth.getUser();
    quem = (u.user?.email ?? "").toLowerCase();
    const b = await req.json();

    if (b.acao === "permissoes") {
      const { data: ok } = await db.rpc("cupons_pode_ver", { p_store: b.store });
      if (ok !== true) return json({ error: "Sem acesso" }, 403);
      const c = await shopify(b.store);
      const d = await gql(c, "{ currentAppInstallation { accessScopes { handle } } }", {});
      const tem = (d.currentAppInstallation.accessScopes as { handle: string }[]).map((s) => s.handle);
      return json({ faltando: PERMISSOES.filter((p) => !tem.includes(p)), rastreio_ok: PERMISSOES_RASTREIO.some((p) => tem.includes(p)),
        faltando_rastreio: PERMISSOES_RASTREIO.filter((p) => !tem.includes(p)) });
    }

    trocaId = String(b.id ?? "");
    const { data: t } = await admin.from("trocas").select("*").eq("id", trocaId).maybeSingle();
    if (!t) return json({ error: "Solicitação não encontrada" }, 404);
    const { data: ok } = await db.rpc("cupons_pode_ver", { p_store: t.store });
    if (ok !== true) return json({ error: "Sem acesso" }, 403);

    // Troca/reenvio estão manuais (o reembolso na INK vem antes do pedido novo). Para religar: return json(await criarPedido(t as Troca, quem));
    // (a versão publicada não inclui criarPedido; republicar este arquivo inteiro ao religar)
    if (b.acao === "pedido") return json({ error: "Troca e reenvio estão sendo feitos à mão por enquanto. Use \"Marcar como feito\"." }, 400);
    if (b.acao === "previa_reembolso") {
      const s = await sugerido(await shopify(t.store), t as Troca);
      return json({ total: s.total, transacoes: s.transacoes.map((x) => ({ gateway: x.gateway, valor: x.valor })) });
    }
    if (b.acao === "rastreio") return json(await atualizarRastreio(t as Troca, quem, b.notificar !== false));
    if (b.acao === "reembolsar") return json(await reembolsar(t as Troca, quem, Number(b.valor) || 0, b.notificar !== false));
    return json({ error: "Ação desconhecida" }, 400);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (trocaId) await evento(trocaId, quem, "erro", msg.slice(0, 500)).catch(() => {});
    return json({ error: msg }, 500);
  }
});
