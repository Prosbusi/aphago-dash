// Criação de produto pelo Claude (no lugar do envio ao Grok).
// Corpo: { "acao": "escrever", "id": <produtos_criacao.id> }
//          -> o Claude lê a ficha, as imagens de referência e a descrição do produto padrão de cada modelo
//             e devolve título, descrição e SEO de cada modelo (nada é gravado na Shopify).
//        { "acao": "criar", "id": ..., "textos": [{ letra, titulo, descricao_html, seo_titulo, seo_descricao }] }
//          -> para cada modelo: duplica o produto padrão (modelo_padrao), sem imagens, como NÃO LISTADO;
//             troca textos e tags (família + modelo) e deixa só os tamanhos escolhidos. Marca "Criação do produto".
// Chamada pelo site com o login do time (is_allowed). Chave da Anthropic em claude_config (só service_role lê).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const API_VERSION = "2026-07";
const STORES: Record<string, { prefix: string; shop: string }> = {
  aphago: { prefix: "", shop: "usematerne.myshopify.com" },
  abrasso: { prefix: "ABRASSO_", shop: "abrasso.myshopify.com" },
};
const CODIGO_TAG = /^(AP|AB)\d{4}(-[a-z])?$/i;
const OPCAO_TAMANHO = /tamanho|size|medida|dimens/i;

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** "40 x 60 cm" e "40x60" contam como o mesmo tamanho. */
const normTam = (s: string) => s.toLowerCase().replace(/cm/g, "").replace(/[×*]/g, "x").replace(/\s+/g, "");

// ---------- Shopify ----------
async function shopify(store: string) {
  const cfg = STORES[store];
  const id = Deno.env.get(`${cfg.prefix}SHOPIFY_CLIENT_ID`);
  const secret = Deno.env.get(`${cfg.prefix}SHOPIFY_CLIENT_SECRET`);
  const shop = Deno.env.get(`${cfg.prefix}SHOPIFY_SHOP`) ?? cfg.shop;
  if (!id || !secret) throw new Error(`Segredos da Shopify (${store}) não configurados`);
  const t = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: id, client_secret: secret, grant_type: "client_credentials" }),
  });
  if (!t.ok) throw new Error(`Token Shopify ${t.status}: ${await t.text()}`);
  const token = (await t.json()).access_token as string;
  const gql = async (query: string, variables: Record<string, unknown> = {}) => {
    for (let i = 0; i < 5; i++) {
      const r = await fetch(`https://${shop}/admin/api/${API_VERSION}/graphql.json`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
        body: JSON.stringify({ query, variables }),
      });
      const b = await r.json();
      if (r.status === 429 || b.errors?.some((e: { extensions?: { code?: string } }) => e.extensions?.code === "THROTTLED")) { await sleep(2000 * (i + 1)); continue; }
      if (b.errors) throw new Error(JSON.stringify(b.errors));
      return b.data;
    }
    throw new Error("Shopify: limite de requisições");
  };
  return { shop, gql };
}

type Base = {
  id: string; title: string; descriptionHtml: string; tags: string[]; seo: { title: string | null; description: string | null };
  options: { name: string; values: string[] }[];
  variants: { nodes: { id: string; title: string; price: string; selectedOptions: { name: string; value: string }[] }[] };
};
const BASE_Q = `query ($id: ID!) { product(id: $id) { id title descriptionHtml tags seo { title description }
  options { name values } variants(first: 250) { nodes { id title price selectedOptions { name value } } } } }`;

/** Tamanhos pedidos × tamanhos que o produto padrão tem. */
function tamanhos(base: Base, pedidos: string[]) {
  const op = base.options.find((o) => OPCAO_TAMANHO.test(o.name));
  if (!pedidos.length || !op) return { opcao: op?.name ?? null, manter: null as string[] | null, faltam: op ? [] : pedidos };
  const manter = op.values.filter((v) => pedidos.some((p) => normTam(p) === normTam(v)));
  const faltam = pedidos.filter((p) => !op.values.some((v) => normTam(v) === normTam(p)));
  return { opcao: op.name, manter, faltam };
}

// ---------- Claude ----------
async function claude(token: string, modelo: string, conteudo: unknown[]) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": token, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: modelo, max_tokens: 12000,
      system: `Você cria as páginas de produto das lojas Aphago e Abrasso (roupas, canecas e quadros personalizáveis com o Customily, Shopify, Brasil).
Para cada modelo pedido você recebe a página do PRODUTO PADRÃO daquele modelo (título e descrição em HTML) e a ficha do produto novo.
Regras:
- Mantenha a estrutura, o tom, as seções e as informações fixas da descrição padrão (tabela de medidas, tecido, cuidados, prazo, garantia, como personalizar). Troque só o que é do produto: nome, estampa/arte, para quem é, ocasião, o que o cliente personaliza.
- Siga o padrão do título do produto padrão (ex.: se o padrão é "Nome - Oversized", o novo é "Novo Nome - Oversized").
- Use só o que está na ficha e nas imagens de referência. Não invente promoções, prazos, materiais ou medidas.
- Se a ficha tiver tamanhos, a descrição cita só esses tamanhos.
- Português do Brasil, sem emojis a mais do que o padrão já usa. HTML simples (p, strong, ul, li, br, table quando o padrão tiver).
- seo_titulo até 70 caracteres; seo_descricao até 160.
Responda SOMENTE com JSON: {"modelos":[{"letra":"a","titulo":"...","descricao_html":"...","seo_titulo":"...","seo_descricao":"..."}],"observacoes":"o que o time deve conferir (curto)"}`,
      messages: [{ role: "user", content: conteudo }],
    }),
  });
  const b = await r.json();
  if (!r.ok) throw new Error(`Claude ${r.status}: ${b?.error?.message ?? JSON.stringify(b).slice(0, 300)}`);
  const texto = (b.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
  const ini = texto.indexOf("{"), fim = texto.lastIndexOf("}");
  if (ini < 0 || fim < ini) throw new Error("O Claude não devolveu o JSON esperado");
  return { dados: JSON.parse(texto.slice(ini, fim + 1)), uso: b.usage ?? {} };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    // quem chamou: tem que ser do time
    const user = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      auth: { persistSession: false }, global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: ok } = await user.rpc("is_allowed");
    if (ok !== true) return json({ erro: "Sem acesso" }, 403);
    const email = (await user.auth.getUser()).data.user?.email?.toLowerCase() ?? null;

    const { acao, id, textos } = await req.json();
    const { data: p } = await admin.from("produtos_criacao").select("*").eq("id", id).maybeSingle();
    if (!p) return json({ erro: "Produto não encontrado" }, 404);
    if (!p.codigo) return json({ erro: "Produto sem código" }, 400);
    if (p.cancelado) return json({ erro: "Produto cancelado" }, 400);
    const store = p.marca === "AP" ? "aphago" : "abrasso";
    const { data: ficha } = await admin.rpc("lancamento_ficha", { p_id: p.id });
    const pendentes = ((ficha?.modelos ?? []) as { letra: string | null; modelo: string; codigo: string; na_shopify: boolean }[])
      .filter((m) => m.letra && !m.na_shopify);
    if (!pendentes.length) return json({ erro: "Todos os modelos deste produto já estão na Shopify (ou o produto não tem modelos)." }, 400);

    const { data: padroes } = await admin.from("modelo_padrao").select("letra, product_id").eq("store", store).in("letra", pendentes.map((m) => m.letra));
    const padrao = new Map((padroes ?? []).map((x) => [x.letra, x.product_id as string]));
    const semPadrao = pendentes.filter((m) => !padrao.has(m.letra!)).map((m) => m.modelo);
    if (semPadrao.length) return json({ erro: `Sem produto padrão para: ${semPadrao.join(", ")}. Defina em Time › Criação.` }, 400);

    const sh = await shopify(store);
    const bases = new Map<string, Base>();
    for (const m of pendentes) {
      const d = await sh.gql(BASE_Q, { id: padrao.get(m.letra!) });
      if (!d?.product) return json({ erro: `O produto padrão de ${m.modelo} não existe mais na Shopify. Troque em Time › Criação.` }, 400);
      bases.set(m.letra!, d.product as Base);
    }

    if (acao === "escrever") {
      const { data: cfg } = await admin.from("claude_config").select("token, modelo").single();
      if (!cfg?.token) return json({ erro: "Falta a chave da API da Anthropic (Time › Criação)." }, 400);
      let imagens: string[] = [];
      if (p.imagens?.length) {
        const { data } = await admin.storage.from("time").createSignedUrls(p.imagens.slice(0, 5), 60 * 60);
        imagens = (data ?? []).map((d) => d.signedUrl).filter(Boolean) as string[];
      }
      const avisos: string[] = [];
      const pedido = pendentes.map((m) => {
        const b = bases.get(m.letra!)!;
        const t = tamanhos(b, p.tamanhos ?? []);
        if (t.faltam.length) avisos.push(`${m.modelo}: o padrão não tem ${t.faltam.join(", ")} (precisa de preço; criar a variante à mão ou trocar o padrão).`);
        return { letra: m.letra, modelo: m.modelo, codigo: m.codigo, padrao: { titulo: b.title, descricao_html: b.descriptionHtml, seo: b.seo }, tamanhos: t.manter ?? null };
      });
      const conteudo: unknown[] = [
        ...imagens.map((url) => ({ type: "image", source: { type: "url", url } })),
        { type: "text", text: `Ficha do produto novo:\n${JSON.stringify(ficha, null, 2)}\n\nModelos para criar (com a página do produto padrão de cada um):\n${JSON.stringify(pedido, null, 2)}${imagens.length ? "\n\nAs imagens acima são as referências do produto." : ""}` },
      ];
      const { dados, uso } = await claude(cfg.token, cfg.modelo, conteudo);
      await admin.from("criacoes_claude").insert({
        produto_id: p.id, etapa: "escrever", status: "ok", textos: dados, resultado: { avisos },
        tokens_entrada: uso.input_tokens ?? null, tokens_saida: uso.output_tokens ?? null, criado_por: email,
      });
      const nomes = Object.fromEntries(pendentes.map((m) => [m.letra, { modelo: m.modelo, codigo: m.codigo, padrao: bases.get(m.letra!)!.title }]));
      return json({ modelos: (dados.modelos ?? []).map((x: { letra: string }) => ({ ...nomes[x.letra], ...x })), observacoes: dados.observacoes ?? "", avisos });
    }

    if (acao === "criar") {
      const lista = (textos ?? []) as { letra: string; titulo: string; descricao_html: string; seo_titulo?: string; seo_descricao?: string }[];
      const criados: { letra: string; codigo: string; titulo: string; product_id: string; admin_url: string; avisos: string[] }[] = [];
      const erros: string[] = [];
      for (const m of pendentes) {
        const t = lista.find((x) => x.letra === m.letra);
        if (!t?.titulo?.trim()) { erros.push(`${m.modelo}: sem título`); continue; }
        // proteção contra clique duplo: já existe produto com a tag do modelo?
        const ja = await sh.gql(`query ($q: String!) { products(first: 1, query: $q) { nodes { id } } }`, { q: `tag:'${m.codigo}'` });
        if (ja?.products?.nodes?.length) { erros.push(`${m.codigo}: já existe na Shopify`); continue; }
        const b = bases.get(m.letra!)!;
        const dup = await sh.gql(`mutation ($id: ID!, $t: String!) { productDuplicate(productId: $id, newTitle: $t, includeImages: false, newStatus: UNLISTED, synchronous: true) {
          newProduct { id } userErrors { message } } }`, { id: b.id, t: t.titulo.trim() });
        const novo = dup?.productDuplicate?.newProduct?.id as string | undefined;
        if (!novo) { erros.push(`${m.modelo}: ${dup?.productDuplicate?.userErrors?.map((e: { message: string }) => e.message).join("; ") || "falha ao duplicar"}`); continue; }
        const tags = b.tags.filter((x) => !CODIGO_TAG.test(x)).concat([p.codigo, m.codigo]);
        const up = await sh.gql(`mutation ($p: ProductUpdateInput!) { productUpdate(product: $p) { userErrors { message } } }`, {
          p: { id: novo, descriptionHtml: t.descricao_html, tags, seo: { title: t.seo_titulo || null, description: t.seo_descricao || null } },
        });
        const av: string[] = (up?.productUpdate?.userErrors ?? []).map((e: { message: string }) => e.message);
        // tamanhos: tira as variantes de tamanhos que não foram pedidos
        const tam = tamanhos(b, p.tamanhos ?? []);
        if (tam.manter && tam.manter.length) {
          const prod = await sh.gql(`query ($id: ID!) { product(id: $id) { variants(first: 250) { nodes { id selectedOptions { name value } } } } }`, { id: novo });
          const tirar = (prod?.product?.variants?.nodes ?? []).filter((v: { selectedOptions: { name: string; value: string }[] }) =>
            !v.selectedOptions.some((o) => o.name === tam.opcao && tam.manter!.includes(o.value))).map((v: { id: string }) => v.id);
          if (tirar.length) {
            const del = await sh.gql(`mutation ($p: ID!, $v: [ID!]!) { productVariantsBulkDelete(productId: $p, variantsIds: $v) { userErrors { message } } }`, { p: novo, v: tirar });
            av.push(...(del?.productVariantsBulkDelete?.userErrors ?? []).map((e: { message: string }) => e.message));
          }
        }
        if (tam.faltam.length) av.push(`tamanhos sem variante no padrão: ${tam.faltam.join(", ")}`);
        criados.push({ letra: m.letra!, codigo: m.codigo, titulo: t.titulo.trim(), product_id: novo, avisos: av,
          admin_url: `https://${sh.shop}/admin/products/${novo.split("/").pop()}` });
      }
      if (criados.length) {
        const checks = [...new Set([...(p.checks ?? []), "shopify.product"])];
        await admin.from("produtos_criacao").update({ checks }).eq("id", p.id);
        await admin.rpc("run_sync", { fn: "sync-shopify", body: { store, mode: "products" } }); // o Pharol lê e marca as versões
      }
      await admin.from("criacoes_claude").insert({ produto_id: p.id, etapa: "criar", status: erros.length ? (criados.length ? "parcial" : "erro") : "ok", textos: lista, resultado: { criados, erros }, criado_por: email });
      return json({ criados, erros });
    }
    return json({ erro: "acao deve ser escrever ou criar" }, 400);
  } catch (e) {
    return json({ erro: e instanceof Error ? e.message : String(e) }, 500);
  }
});
