// trocas-portal — página de trocas da loja (sem login). Seção do tema: scripts/pharol-trocas.liquid.
// A loja vem do domínio myshopify (Shopify.shop) ou do site, conferidos na tabela stores.
// Ações (POST):
//   { acao: "config", shop, host }                              -> motivos, prazo, texto da página
//   { acao: "buscar", shop, host, pedido, email }               -> itens do pedido que podem entrar numa solicitação
//   multipart: dados = JSON { acao: "enviar", shop, host, pedido, email, telefone, motivo, descricao, solucao, categoria?,
//              itens: [{ line_id, quantidade, nova_variante_id? }] } + fotos (até 5 imagens)  -> protocolo
//   { acao: "consultar", shop, host, protocolo, email }         -> status e respostas do time
// O pedido é lido direto da Shopify (o Pharol só sincroniza de hora em hora) e o e-mail precisa bater com o do pedido.
// Segredos: os mesmos da coleta (SHOPIFY_CLIENT_ID/SECRET, ABRASSO_...), DISCORD_BOT_TOKEN (aviso opcional).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const API_VERSION = "2026-07";
const SITE_PHAROL = "https://pharol.aphago.com.br/#";
const STORES: Record<string, { prefix: string; shop: string }> = {
  aphago: { prefix: "", shop: "usematerne.myshopify.com" },
  abrasso: { prefix: "ABRASSO_", shop: "abrasso.myshopify.com" },
};
const SOLUCOES = ["troca", "reenvio", "reembolso", "vale"] as const;
const NOME_SOLUCAO: Record<string, string> = { troca: "Troca de tamanho/modelo", reenvio: "Reenvio da peça", reembolso: "Reembolso", vale: "Vale-compras" };
const NOME_STATUS: Record<string, string> = {
  nova: "Recebida", analise: "Em análise", aprovada: "Aprovada", recusada: "Não aprovada", concluida: "Concluída",
};
const MAX_FOTOS = 5;
// Quadro personalizado não tem troca nem devolução depois de aprovado: só avaria/defeito, com reenvio de um igual.
const MOTIVO_QUADRO = "Quadro com avaria ou defeito";
const MAX_FOTO_BYTES = 6 * 1024 * 1024;

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const erro = (msg: string, status = 400) => json({ erro: msg }, status);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const txt = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");

// limite simples por IP (por instância da função)
const acessos = new Map<string, number[]>();
function muitoRapido(ip: string, limite = 40, janelaMs = 10 * 60_000) {
  const agora = Date.now();
  const lista = (acessos.get(ip) ?? []).filter((t) => agora - t < janelaMs);
  lista.push(agora);
  acessos.set(ip, lista);
  if (acessos.size > 5000) acessos.clear();
  return lista.length > limite;
}

let lojas: { store: string; nome: string; shop_domain: string | null; site_url: string | null }[] | null = null;
async function lojaDe(shop: string, host: string) {
  if (!lojas) {
    const { data } = await sb.from("stores").select("store,nome,shop_domain,site_url");
    lojas = data ?? [];
  }
  const s = shop.toLowerCase();
  const h = host.toLowerCase().replace(/^www\./, "");
  return lojas.find((l) =>
    (s && l.shop_domain?.toLowerCase() === s) ||
    (h && l.site_url && new URL(l.site_url).hostname.replace(/^www\./, "") === h)
  ) ?? null;
}

// ---------- Shopify ----------
const tokens = new Map<string, { token: string; ate: number }>();
async function shopify(store: string) {
  const cfg = STORES[store];
  const id = Deno.env.get(`${cfg.prefix}SHOPIFY_CLIENT_ID`);
  const secret = Deno.env.get(`${cfg.prefix}SHOPIFY_CLIENT_SECRET`);
  const shop = Deno.env.get(`${cfg.prefix}SHOPIFY_SHOP`) ?? cfg.shop;
  if (!id || !secret) throw new Error("loja sem credenciais da Shopify");
  const c = tokens.get(store);
  if (c && c.ate > Date.now()) return { shop, token: c.token };
  const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: id, client_secret: secret, grant_type: "client_credentials" }),
  });
  if (!res.ok) throw new Error(`token Shopify ${res.status}`);
  const token = (await res.json()).access_token as string;
  tokens.set(store, { token, ate: Date.now() + 50 * 60_000 });
  return { shop, token };
}

async function gql(store: string, query: string, variables: Record<string, unknown>) {
  const { shop, token } = await shopify(store);
  for (let i = 0; i < 4; i++) {
    const res = await fetch(`https://${shop}/admin/api/${API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query, variables }),
    });
    const body = await res.json();
    const throttled = body.errors?.some?.((e: { extensions?: { code?: string } }) => e.extensions?.code === "THROTTLED");
    if (res.status === 429 || throttled) { await sleep(1500 * (i + 1)); continue; }
    if (body.errors) throw new Error(JSON.stringify(body.errors).slice(0, 500));
    return body.data;
  }
  throw new Error("Shopify ocupada, tente de novo em instantes");
}

const Q_PEDIDO = `query ($q: String!) {
  orders(first: 5, query: $q) {
    nodes {
      id name email phone createdAt cancelledAt
      customer { firstName lastName }
      shippingAddress { firstName lastName company address1 address2 city provinceCode zip countryCode phone }
      fulfillments(first: 10) { deliveredAt createdAt status }
      lineItems(first: 60) {
        nodes {
          id title variantTitle quantity currentQuantity
          image { url(transform: { maxWidth: 320 }) }
          customAttributes { key value }
          discountedUnitPriceAfterAllDiscountsSet { shopMoney { amount } }
          product { id productType }
          variant { id title product { variants(first: 100) { nodes { id title availableForSale } } } }
        }
      }
    }
  }
}`;

type Attr = { key: string; value: string | null };
type LinhaShopify = {
  id: string; title: string; variantTitle: string | null; quantity: number; currentQuantity: number;
  image: { url: string } | null; customAttributes: Attr[];
  discountedUnitPriceAfterAllDiscountsSet: { shopMoney: { amount: string } } | null;
  product: { id: string; productType: string | null } | null;
  variant: { id: string; title: string; product: { variants: { nodes: { id: string; title: string; availableForSale: boolean }[] } } } | null;
};
type PedidoShopify = {
  id: string; name: string; email: string | null; phone: string | null; createdAt: string; cancelledAt: string | null;
  customer: { firstName: string | null; lastName: string | null } | null;
  shippingAddress: Record<string, string | null> | null;
  fulfillments: { deliveredAt: string | null; createdAt: string; status: string }[];
  lineItems: { nodes: LinhaShopify[] };
};

const limpaPedido = (s: string) => s.replace(/[#\s]/g, "").toUpperCase().slice(0, 30);

async function acharPedido(store: string, numero: string, email: string): Promise<PedidoShopify | null> {
  const n = limpaPedido(numero);
  if (!n || !email) return null;
  const data = await gql(store, Q_PEDIDO, { q: `name:${n} OR name:#${n}` });
  const lista = (data?.orders?.nodes ?? []) as PedidoShopify[];
  const alvo = lista.find((o) => limpaPedido(o.name) === n);
  if (!alvo || (alvo.email ?? "").toLowerCase().trim() !== email.toLowerCase().trim()) return null;
  return alvo;
}

/** Personalização que o cliente vê: atributos que não começam com "_" (os ocultos ficam só no pedido de troca). */
const visiveis = (a: Attr[]) => a.filter((x) => x.key && !x.key.startsWith("_") && x.value).map((x) => ({ key: x.key, value: x.value }));

/** "quadro" pelo tipo de produto da Shopify (ou, sem tipo, pelo título/variante); o resto é roupa e outros. */
const categoria = (l: LinhaShopify) =>
  /quadro/i.test(l.product?.productType ?? "") ||
    (!l.product?.productType && (/quadro/i.test(l.title) || /moldura|canvas|filete/i.test(l.variantTitle ?? "")))
    ? "quadro" : "roupa";

const dataEntrega = (o: PedidoShopify) =>
  o.fulfillments.map((f) => f.deliveredAt).filter(Boolean).sort().pop() ?? null;

async function configDe(store: string) {
  const { data } = await sb.from("trocas_config").select("ativo,prazo_dias,prazo_devolucao_dias,motivos,texto_intro,discord_canal,vale_ativo,vale_bonus").eq("store", store).single();
  return data as { ativo: boolean; prazo_dias: number; prazo_devolucao_dias: number; motivos: { nome: string; foto: boolean; solucoes: string[] }[]; texto_intro: string; discord_canal: string | null; vale_ativo: boolean; vale_bonus: number } | null;
}

/** Data de recebimento: entrega (quando a transportadora informa), senão envio, senão compra. */
function baseDoPrazo(o: PedidoShopify) {
  const entrega = dataEntrega(o);
  if (entrega) return { base: entrega, tipo: "entrega" };
  const envio = o.fulfillments.map((f) => f.createdAt).filter(Boolean).sort().pop();
  if (envio) return { base: envio, tipo: "envio" };
  return { base: o.createdAt, tipo: "compra" };
}

function prazo(o: PedidoShopify, dias: number) {
  const { base, tipo } = baseDoPrazo(o);
  const limite = new Date(new Date(base).getTime() + dias * 86_400_000);
  return { base, tipo, limite: limite.toISOString(), dentro: Date.now() <= limite.getTime() };
}
const DEVOLUCAO = ["reembolso", "vale"];

async function solicitacoesDoPedido(orderId: string) {
  const { data } = await sb.from("trocas").select("protocolo,status,itens,criado_em").eq("order_id", orderId).order("criado_em");
  return (data ?? []) as { protocolo: string; status: string; itens: { line_id: string; quantidade: number }[]; criado_em: string }[];
}

/** Quanto de cada item já está numa solicitação que não foi recusada. */
function jaPedido(sols: Awaited<ReturnType<typeof solicitacoesDoPedido>>) {
  const m = new Map<string, number>();
  for (const s of sols) if (s.status !== "recusada") for (const i of s.itens) m.set(i.line_id, (m.get(i.line_id) ?? 0) + (i.quantidade ?? 1));
  return m;
}

async function avisarDiscord(canal: string, texto: string) {
  const token = Deno.env.get("DISCORD_BOT_TOKEN");
  if (!token || !canal) return;
  try {
    await fetch(`https://discord.com/api/v10/channels/${canal}/messages`, {
      method: "POST",
      headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ content: texto.replace(/@/g, "＠").slice(0, 1990), allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(8000),
    });
  } catch (e) {
    console.error("discord", String(e));
  }
}

// ---------- ações ----------
async function acaoConfig(store: string, nome: string) {
  const c = await configDe(store);
  if (!c) return erro("Trocas indisponíveis nesta loja.", 404);
  return json({
    loja: nome, ativo: c.ativo, prazo_dias: c.prazo_dias, texto_intro: c.texto_intro, motivos: c.motivos, solucoes: NOME_SOLUCAO,
    vale_ativo: c.vale_ativo, vale_bonus: Number(c.vale_bonus),
  });
}

async function acaoBuscar(store: string, b: Record<string, unknown>) {
  const c = await configDe(store);
  if (!c?.ativo) return erro("As solicitações de troca estão pausadas no momento. Fale com a gente pelo atendimento.");
  const o = await acharPedido(store, txt(b.pedido, 40), txt(b.email, 200));
  if (!o) {
    await sleep(600);
    return erro("Não encontramos um pedido com esse número e e-mail. Confira os dados do e-mail de confirmação da compra.", 404);
  }
  if (o.cancelledAt) return erro("Este pedido foi cancelado.");
  const p = prazo(o, c.prazo_dias);
  const pd = prazo(o, c.prazo_devolucao_dias);
  const sols = await solicitacoesDoPedido(o.id);
  const usados = jaPedido(sols);
  const itens = o.lineItems.nodes
    .filter((l) => (l.currentQuantity ?? l.quantity) > 0)
    .map((l) => {
      const qtd = l.currentQuantity ?? l.quantity;
      const livre = Math.max(0, qtd - (usados.get(l.id) ?? 0));
      return {
        line_id: l.id, titulo: l.title, variante: l.variantTitle, quantidade: qtd, disponivel: livre, categoria: categoria(l),
        valor_unit: Number(l.discountedUnitPriceAfterAllDiscountsSet?.shopMoney.amount ?? 0),
        imagem: l.image?.url ?? null, personalizacao: visiveis(l.customAttributes ?? []),
        variante_id: l.variant?.id ?? null,
        variantes: (l.variant?.product.variants.nodes ?? []).map((v) => ({ id: v.id, titulo: v.title, disponivel: v.availableForSale })),
      };
    });
  return json({
    pedido: o.name, cliente: o.customer?.firstName ?? o.shippingAddress?.firstName ?? null, data: o.createdAt, entregue_em: dataEntrega(o), prazo_ate: p.limite, dentro_do_prazo: p.dentro,
    prazo_dias: c.prazo_dias, prazo_base: p.tipo,
    devolucao_ate: pd.limite, dentro_devolucao: pd.dentro, prazo_devolucao_dias: c.prazo_devolucao_dias, itens,
    solicitacoes: sols.map((s) => ({ protocolo: s.protocolo, status: NOME_STATUS[s.status] ?? s.status, criado_em: s.criado_em })),
  });
}

async function acaoEnviar(store: string, nomeLoja: string, b: Record<string, unknown>, fotos: File[]) {
  const c = await configDe(store);
  if (!c?.ativo) return erro("As solicitações de troca estão pausadas no momento.");
  const email = txt(b.email, 200).toLowerCase();
  const o = await acharPedido(store, txt(b.pedido, 40), email);
  if (!o) return erro("Não encontramos um pedido com esse número e e-mail.", 404);
  if (o.cancelledAt) return erro("Este pedido foi cancelado.");
  if (!prazo(o, c.prazo_dias).dentro) return erro(`O prazo de ${c.prazo_dias} dias para pedir troca deste pedido já passou. Fale com a gente pelo atendimento.`);

  const quadro = b.categoria === "quadro";
  const motivo = quadro
    ? { nome: MOTIVO_QUADRO, foto: true, solucoes: ["reenvio"] }
    : c.motivos.find((m) => m.nome === txt(b.motivo, 200));
  if (!motivo) return erro("Escolha o motivo.");
  const solucao = quadro ? "reenvio" : txt(b.solucao, 20);
  // vale-compras é a oferta no lugar do reembolso: vale onde o motivo permite reembolso
  const permitida = quadro ? true : solucao === "vale" ? c.vale_ativo && (!motivo.solucoes?.length || motivo.solucoes.includes("reembolso"))
    : !motivo.solucoes?.length || motivo.solucoes.includes(solucao);
  if (!SOLUCOES.includes(solucao as typeof SOLUCOES[number]) || !permitida) {
    return erro("Escolha como prefere resolver.");
  }
  if (DEVOLUCAO.includes(solucao) && !prazo(o, c.prazo_devolucao_dias).dentro) {
    return erro(`O prazo de ${c.prazo_devolucao_dias} dias para devolução e reembolso deste pedido já passou. Ainda dá para pedir troca.`);
  }
  const descricao = txt(b.descricao, 3000);
  if (descricao.length < 5) return erro("Conte pra gente o que aconteceu.");
  if (motivo.foto && fotos.length === 0) return erro("Para este motivo, mande pelo menos uma foto.");
  if (fotos.length > MAX_FOTOS) return erro(`Mande no máximo ${MAX_FOTOS} fotos.`);
  for (const f of fotos) {
    if (!f.type.startsWith("image/")) return erro("Envie só fotos (JPG ou PNG).");
    if (f.size > MAX_FOTO_BYTES) return erro("Uma das fotos é grande demais (máximo 6 MB).");
  }

  const pedidos = Array.isArray(b.itens) ? (b.itens as Record<string, unknown>[]) : [];
  if (!pedidos.length) return erro("Escolha pelo menos um item.");
  const sols = await solicitacoesDoPedido(o.id);
  const usados = jaPedido(sols);
  const itens = [];
  for (const p of pedidos.slice(0, 60)) {
    const l = o.lineItems.nodes.find((x) => x.id === p.line_id);
    if (!l) return erro("Item não encontrado no pedido.");
    if (b.categoria && (categoria(l) === "quadro") !== quadro) {
      return erro(quadro ? `"${l.title}" não é um quadro.` : `"${l.title}" é um quadro: escolha "Quadro personalizado" no começo.`);
    }
    const qtd = l.currentQuantity ?? l.quantity;
    const livre = qtd - (usados.get(l.id) ?? 0);
    const quer = Math.max(1, Math.trunc(Number(p.quantidade) || 1));
    if (quer > livre) return erro(`"${l.title}" já tem solicitação aberta para essa quantidade.`);
    let nova: { id: string; title: string } | null = null;
    if (solucao === "troca" && p.nova_variante_id && p.nova_variante_id !== l.variant?.id) {
      nova = l.variant?.product.variants.nodes.find((v) => v.id === p.nova_variante_id) ?? null;
      if (!nova) return erro("Opção de troca inválida.");
    }
    itens.push({
      line_id: l.id, product_id: l.product?.id ?? null, variant_id: l.variant?.id ?? null,
      titulo: l.title, variante: l.variantTitle, quantidade: quer, qtd_pedido: qtd,
      valor_unit: Number(l.discountedUnitPriceAfterAllDiscountsSet?.shopMoney.amount ?? 0),
      imagem: l.image?.url ?? null, propriedades: (l.customAttributes ?? []).filter((a) => a.key),
      nova_variante_id: nova?.id ?? null, nova_variante: nova?.title ?? null,
      variantes: (l.variant?.product.variants.nodes ?? []).map((v) => ({ id: v.id, titulo: v.title, disponivel: v.availableForSale })),
    });
  }

  const valeOferecido = c.vale_ativo && (solucao === "reembolso" || solucao === "vale");
  const valeValor = solucao === "vale"
    ? Math.round((itens.reduce((s, i) => s + i.valor_unit * i.quantidade, 0) + Number(c.vale_bonus)) * 100) / 100
    : null;

  const nome = [o.customer?.firstName, o.customer?.lastName].filter(Boolean).join(" ") ||
    [o.shippingAddress?.firstName, o.shippingAddress?.lastName].filter(Boolean).join(" ") || null;
  const { data: criada, error } = await sb.rpc("troca_criar", {
    p: {
      store, order_id: o.id, order_number: o.name.replace(/^#/, ""), pedido_em: o.createdAt, entregue_em: dataEntrega(o),
      cliente_nome: nome, email, telefone: txt(b.telefone, 30) || o.phone || o.shippingAddress?.phone || null,
      motivo: motivo.nome, descricao, solucao_pedida: solucao, itens, endereco: o.shippingAddress,
      vale_oferecido: valeOferecido, vale_valor: valeValor,
    },
  });
  if (error) throw new Error(error.message);
  const { id, protocolo } = criada as { id: string; protocolo: string };

  const caminhos: string[] = [];
  for (let i = 0; i < fotos.length; i++) {
    const f = fotos[i];
    const ext = f.type === "image/png" ? "png" : f.type === "image/webp" ? "webp" : "jpg";
    const caminho = `${store}/${id}/${i + 1}.${ext}`;
    const { error: e } = await sb.storage.from("trocas").upload(caminho, f, { contentType: f.type, upsert: true });
    if (e) console.error("foto", e.message); else caminhos.push(caminho);
  }
  if (caminhos.length) await sb.from("trocas").update({ fotos: caminhos }).eq("id", id);

  if (c.discord_canal) {
    const lista = itens.map((i) => `• ${i.quantidade}× ${i.titulo}${i.variante ? ` (${i.variante})` : ""}${i.nova_variante ? ` → ${i.nova_variante}` : ""}`).join("\n");
    await avisarDiscord(c.discord_canal,
      `🔁 **Nova solicitação ${protocolo}** · ${nomeLoja}\nPedido ${o.name} · ${nome ?? email}\n**${motivo.nome}** · quer: ${NOME_SOLUCAO[solucao]}${valeValor ? ` (R$ ${valeValor.toFixed(2).replace(".", ",")})` : ""}\n${lista}\n${SITE_PHAROL}/${store}/trocas?id=${id}`);
  }
  return json({ protocolo });
}

async function acaoConsultar(store: string, b: Record<string, unknown>) {
  const prot = txt(b.protocolo, 20).toUpperCase().replace(/\s/g, "");
  const email = txt(b.email, 200).toLowerCase();
  const { data: t } = await sb.from("trocas")
    .select("id,protocolo,status,solucao,solucao_pedida,motivo,itens,resposta_cliente,novo_pedido_numero,reembolso_valor,vale_valor,vale_codigo,criado_em,order_number,email")
    .eq("store", store).eq("protocolo", prot).maybeSingle();
  if (!t || t.email !== email) { await sleep(600); return erro("Não encontramos essa solicitação. Confira o protocolo e o e-mail.", 404); }
  const { data: ev } = await sb.from("trocas_eventos").select("em,tipo,texto").eq("troca_id", t.id).eq("publico", true).order("em");
  return json({
    protocolo: t.protocolo, pedido: t.order_number, status: NOME_STATUS[t.status] ?? t.status, status_id: t.status,
    motivo: t.motivo, solucao: NOME_SOLUCAO[t.solucao ?? t.solucao_pedida], resposta: t.resposta_cliente,
    novo_pedido: t.novo_pedido_numero, reembolso: t.reembolso_valor, criado_em: t.criado_em,
    vale_valor: t.vale_valor, vale_codigo: t.vale_codigo,
    itens: (t.itens as { titulo: string; variante: string | null; quantidade: number; nova_variante: string | null }[])
      .map((i) => ({ titulo: i.titulo, variante: i.variante, quantidade: i.quantidade, nova_variante: i.nova_variante })),
    historico: ev ?? [],
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return new Response(null, { status: 405, headers: cors });
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "?";
  if (muitoRapido(ip)) return erro("Muitas tentativas. Espere alguns minutos e tente de novo.", 429);
  try {
    let b: Record<string, unknown> = {};
    let fotos: File[] = [];
    if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
      const form = await req.formData();
      b = JSON.parse(String(form.get("dados") ?? "{}"));
      fotos = form.getAll("fotos").filter((f): f is File => f instanceof File && f.size > 0);
    } else {
      const corpo = await req.text();
      if (corpo.length > 20_000) return erro("Pedido grande demais.", 413);
      b = JSON.parse(corpo || "{}");
    }
    const loja = await lojaDe(txt(b.shop, 100), txt(b.host, 200));
    if (!loja || !STORES[loja.store]) return erro("Loja não reconhecida.", 404);
    switch (b.acao) {
      case "config": return await acaoConfig(loja.store, loja.nome);
      case "buscar": return await acaoBuscar(loja.store, b);
      case "enviar": return await acaoEnviar(loja.store, loja.nome, b, fotos);
      case "consultar": return await acaoConsultar(loja.store, b);
      default: return erro("Ação desconhecida.");
    }
  } catch (e) {
    console.error("trocas-portal", String(e));
    return erro("Algo deu errado do nosso lado. Tente de novo em instantes ou fale com o atendimento.", 500);
  }
});
