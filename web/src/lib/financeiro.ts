// Financeiro (só lpitelli@gmail.com): tipos, regras de recorrência, conta do mês e leitores de arquivo.
import { supabase } from "./supabase";

export const EMAIL_FINANCEIRO = "lpitelli@gmail.com";

export type Loja = "aphago" | "abrasso";
export type LojaOuTotal = Loja | "total";

export const SECOES = [
  "pessoas_empresas",
  "marketing",
  "produtos",
  "apps_shopify",
  "comissoes",
  "impostos",
  "gastos_extras",
  "gateways",
  "frete",
] as const;
export type Secao = (typeof SECOES)[number];

export const NOME_SECAO: Record<Secao, string> = {
  pessoas_empresas: "Pessoas e Empresas",
  marketing: "Marketing",
  produtos: "Custo de Produto",
  apps_shopify: "Apps Shopify e Afins",
  comissoes: "Comissões das Plataformas",
  impostos: "Impostos",
  gastos_extras: "Gastos Extras",
  gateways: "Gateways de Pagamento",
  frete: "Ganhos e Perdas com Frete",
};

/** Seções que aparecem em "Demais gastos" (tudo menos produto, marketing e frete). */
export const SECOES_DEMAIS: Secao[] = ["pessoas_empresas", "apps_shopify", "comissoes", "impostos", "gastos_extras", "gateways"];

export const FORNECEDORES = ["Reserva INK", "3Print", "Cramos", "Youdraw", "Skinbag", "Outros"] as const;

export const CANAIS: { id: string; nome: string }[] = [
  { id: "meta", nome: "Meta Ads" },
  { id: "imposto_meta", nome: "Imposto do Meta (13,82%)" },
  { id: "google", nome: "Google Ads" },
  { id: "tiktok", nome: "TikTok Ads" },
  { id: "pinterest", nome: "Pinterest Ads" },
  { id: "chatgpt", nome: "ChatGPT Ads" },
  { id: "email", nome: "E-mail" },
  { id: "push", nome: "Push (app)" },
  { id: "vip", nome: "Grupo VIP" },
  { id: "creators", nome: "Creators e influenciadoras" },
  { id: "outro", nome: "Outros" },
];
export const nomeCanal = (id: string | null | undefined) => CANAIS.find((c) => c.id === id)?.nome ?? (id ? id : "Outros");

export type Pagamento = "cartao" | "conta" | "sem";
export const NOME_PAGAMENTO: Record<Pagamento, string> = { cartao: "Cartão de crédito", conta: "Conta corrente", sem: "Sem categoria" };

export type Lancamento = {
  id: string;
  store: Loja;
  mes: string; // YYYY-MM-01
  secao: Secao;
  descricao: string;
  valor: number;
  moeda: "BRL" | "USD";
  dia: number | null;
  recorrente: boolean;
  grupo: string;
  ate: string | null;
  excluido: boolean;
  nao_dedutivel: boolean;
  pagamento: Pagamento | null;
  fornecedor: string | null;
  canal: string | null;
  obs: string | null;
  origem: "manual" | "extrato";
  atualizado_em: string;
};

/** Linha mostrada no mês: lançamento real, eco de um recorrente ou linha automática. */
export type Linha = {
  chave: string;
  store: Loja;
  secao: Secao;
  descricao: string;
  valor: number; // em R$
  valorOriginal?: number;
  moeda?: "BRL" | "USD";
  dia?: number | null;
  pagamento: Pagamento;
  fornecedor?: string | null;
  canal?: string | null;
  obs?: string | null;
  naoDedutivel?: boolean;
  auto?: boolean;
  lanc?: Lancamento; // lançamento por trás da linha (versão vigente ou exceção)
  eco?: boolean; // recorrente lançado em outro mês
  excecao?: boolean; // ajuste só deste mês de um recorrente
};

// ---------- datas ----------
export const mesAtual = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date()).slice(0, 7);
export const mesData = (mes: string) => `${mes.slice(0, 7)}-01`;
export function somaMes(mes: string, n: number) {
  const [a, m] = mes.slice(0, 7).split("-").map(Number);
  const d = new Date(Date.UTC(a, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const MESES_LONGOS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
export const nomeMes = (mes: string) => `${MESES[Number(mes.slice(5, 7)) - 1]}/${mes.slice(2, 4)}`;
export const nomeMesLongo = (mes: string) => `${MESES_LONGOS[Number(mes.slice(5, 7)) - 1]} de ${mes.slice(0, 4)}`;

// ---------- recorrência ----------
/**
 * Escolhe o que vale no mês: exceção do mês (linha não recorrente do mesmo grupo) vence;
 * senão, a versão recorrente mais recente que começou até o mês e não terminou antes dele.
 */
export function vigentesNoMes(rows: Lancamento[], mes: string): { lanc: Lancamento; eco: boolean; excecao: boolean }[] {
  const m = mesData(mes);
  const porGrupo = new Map<string, Lancamento[]>();
  for (const r of rows) porGrupo.set(r.grupo, [...(porGrupo.get(r.grupo) ?? []), r]);
  const out: { lanc: Lancamento; eco: boolean; excecao: boolean }[] = [];
  for (const lista of porGrupo.values()) {
    const temRecorrente = lista.some((r) => r.recorrente);
    const doMes = lista.filter((r) => !r.recorrente && r.mes === m);
    if (doMes.length) {
      for (const r of doMes) if (!r.excluido) out.push({ lanc: r, eco: false, excecao: temRecorrente });
      continue;
    }
    const versao = lista
      .filter((r) => r.recorrente && r.mes <= m && (!r.ate || r.ate >= m))
      .sort((a, b) => (a.mes < b.mes ? 1 : a.mes > b.mes ? -1 : a.atualizado_em < b.atualizado_em ? 1 : -1))[0];
    if (versao && !versao.excluido) out.push({ lanc: versao, eco: versao.mes !== m, excecao: false });
  }
  return out;
}

/** Lançamentos que podem valer no mês (do mês + recorrentes começados antes e ainda vigentes). */
export async function carregarLancamentos(mes: string, lojas: Loja[]): Promise<Lancamento[]> {
  const m = mesData(mes);
  const [a, b] = await Promise.all([
    supabase.from("fin_lancamentos").select("*").in("store", lojas).eq("mes", m),
    supabase.from("fin_lancamentos").select("*").in("store", lojas).eq("recorrente", true).lte("mes", m).or(`ate.is.null,ate.gte.${m}`),
  ]);
  if (a.error) throw new Error(a.error.message);
  if (b.error) throw new Error(b.error.message);
  const todos = new Map<string, Lancamento>();
  for (const r of [...(a.data ?? []), ...(b.data ?? [])] as Lancamento[]) todos.set(r.id, { ...r, valor: Number(r.valor) });
  return [...todos.values()];
}

export type Alcance = "mes" | "daqui" | "todos";

type Campos = Omit<Lancamento, "id" | "grupo" | "atualizado_em" | "excluido" | "ate" | "mes" | "origem"> & { origem?: "manual" | "extrato" };

/** Novo lançamento no mês. Devolve o id. */
export async function criarLancamento(mes: string, c: Campos): Promise<string> {
  const { data, error } = await supabase.from("fin_lancamentos").insert({ ...c, mes: mesData(mes) }).select("id").single();
  if (error) throw new Error(error.message);
  return data.id as string;
}

/** Edita uma linha. Para recorrentes, o alcance diz se muda só este mês, deste mês em diante ou todos os meses. */
export async function editarLancamento(l: Linha, mes: string, c: Campos, alcance: Alcance) {
  const lanc = l.lanc!;
  const m = mesData(mes);
  const agora = new Date().toISOString();
  if (!lanc.recorrente) {
    const { error } = await supabase.from("fin_lancamentos").update({ ...c, recorrente: l.excecao ? false : c.recorrente, atualizado_em: agora }).eq("id", lanc.id);
    if (error) throw new Error(error.message);
    return;
  }
  if (alcance === "mes") {
    const { error } = await supabase.from("fin_lancamentos").insert({ ...c, recorrente: false, mes: m, grupo: lanc.grupo });
    if (error) throw new Error(error.message);
    return;
  }
  if (alcance === "todos" || lanc.mes === m) {
    const { error } = await supabase.from("fin_lancamentos").update({ ...c, atualizado_em: agora }).eq("id", lanc.id);
    if (error) throw new Error(error.message);
    return;
  }
  // deste mês em diante: fecha a versão antiga no mês anterior e abre uma nova
  const { error: e1 } = await supabase.from("fin_lancamentos").update({ ate: mesData(somaMes(mes, -1)), atualizado_em: agora }).eq("id", lanc.id);
  if (e1) throw new Error(e1.message);
  const { error: e2 } = await supabase.from("fin_lancamentos").insert({ ...c, mes: m, grupo: lanc.grupo, ate: lanc.ate });
  if (e2) throw new Error(e2.message);
}

export async function excluirLancamento(l: Linha, mes: string, alcance: Alcance) {
  const lanc = l.lanc!;
  const m = mesData(mes);
  if (!lanc.recorrente) {
    const { error } = await supabase.from("fin_lancamentos").delete().eq("id", lanc.id);
    if (error) throw new Error(error.message);
    return;
  }
  if (alcance === "mes") {
    const { error } = await supabase.from("fin_lancamentos").insert({
      store: lanc.store, mes: m, secao: lanc.secao, descricao: lanc.descricao, valor: 0, moeda: lanc.moeda, recorrente: false,
      grupo: lanc.grupo, excluido: true,
    });
    if (error) throw new Error(error.message);
    return;
  }
  if (alcance === "todos" || lanc.mes === m) {
    const q = alcance === "todos" ? supabase.from("fin_lancamentos").delete().eq("grupo", lanc.grupo) : supabase.from("fin_lancamentos").delete().eq("id", lanc.id);
    const { error } = await q;
    if (error) throw new Error(error.message);
    return;
  }
  const { error } = await supabase.from("fin_lancamentos").update({ ate: mesData(somaMes(mes, -1)) }).eq("id", lanc.id);
  if (error) throw new Error(error.message);
}

// ---------- forma de pagamento padrão (como no Pitify) ----------
export function pagamentoPadrao(secao: Secao, descricao: string, fornecedor?: string | null): Pagamento {
  const d = (descricao ?? "").toLowerCase();
  switch (secao) {
    case "marketing":
      return /creator|influenc/.test(d) ? "conta" : "cartao";
    case "produtos":
      return fornecedor === "Reserva INK" || /reserva|21million/.test(d) ? "cartao" : "conta";
    case "apps_shopify":
    case "comissoes":
      return "cartao";
    case "gateways":
      return "sem";
    case "frete":
      return fornecedor === "Cramos" || /frenet/.test(d) ? "cartao" : "sem";
    default:
      return "conta";
  }
}

// ---------- resumo do mês (banco) ----------
export type ResumoLoja = {
  store: Loja;
  nome: string;
  vendas: number;
  pedidos: number;
  unidades: number;
  custo: number;
  estornos: number;
  vendas_ant: number;
  unidades_ant: number;
  ia: number;
  marketing: { meta: number; imposto_meta: number; google: number; email: number; push: number; outros: number; total: number };
  plataformas: Record<string, number>;
  frete_cobrado: number;
  pedidos_com_frete: number;
  fornecedores: { fornecedor: string; pedidos: number; itens: number; custo: number; receita: number; receita_sem_custo: number; itens_sem_custo: number; frete_cobrado: number }[];
  fretes_pagos: { fornecedor: string; pedidos: number; valor: number }[];
  appmax?: { metodo: string; pedidos: number; volume: number; taxa: number }[];
  gateway_estimado?: number;
};
export type ResumoMes = {
  mes: string;
  lojas: ResumoLoja[];
  fornecedor_pronto_desde: string | null;
  fretes_sem_loja: { fornecedor: string; pedidos: number; valor: number }[];
};

export async function carregarResumo(mes: string): Promise<ResumoMes> {
  const { data, error } = await supabase.rpc("fin_mes", { p_mes: mesData(mes) });
  if (error) throw new Error(error.message);
  return data as ResumoMes;
}

// Regras do Pitify que seguem valendo
export const SHELDA_POR_ITEM = 1.25;
export const SHELDA_MINIMO = 2000;
export const RESERVA_PCT = 0.01;

/** Linhas automáticas de uma loja no mês. */
export function linhasAutomaticas(r: ResumoLoja, todas: ResumoLoja[], mes: string): Linha[] {
  const L: Linha[] = [];
  const add = (secao: Secao, chave: string, descricao: string, valor: number, pagamento: Pagamento, extra: Partial<Linha> = {}) => {
    if (Math.abs(valor) < 0.005) return;
    L.push({ chave: `auto:${r.store}:${chave}`, store: r.store, secao, descricao, valor, pagamento, auto: true, ...extra });
  };
  const mk = r.marketing;
  const plat = r.plataformas ?? {};
  // Marketing: plataformas de anúncio, imposto do Meta e custos fixos (Ajustes)
  add("marketing", "meta", "Meta Ads", plat.meta ?? mk.meta, "cartao", { canal: "meta" });
  add("marketing", "imposto_meta", "Imposto do Meta (13,82%)", mk.imposto_meta, "cartao", { canal: "imposto_meta", obs: "13,82% sobre o gasto no Meta (cobrado pela Meta desde 01/01/2026)." });
  add("marketing", "google", "Google Ads", plat.google ?? mk.google, "cartao", { canal: "google" });
  for (const [p, v] of Object.entries(plat)) {
    if (p === "meta" || p === "google") continue;
    add("marketing", p, nomeCanal(p), v, "cartao", { canal: p });
  }
  add("marketing", "email", "E-mail (custo cadastrado em Ajustes)", mk.email, "cartao", { canal: "email" });
  add("marketing", "push", "Push (mensalidade cadastrada em Ajustes)", mk.push, "cartao", { canal: "push" });
  add("marketing", "outros", "Outros custos de marketing (Ajustes)", mk.outros, "cartao", { canal: "outro" });

  // Produtos: por fornecedor quando a coleta por fornecedor já cobre o mês
  const somaForn = r.fornecedores.reduce((a, f) => a + Number(f.custo), 0);
  if (r.fornecedores.length) {
    for (const f of r.fornecedores) {
      add("produtos", `forn:${f.fornecedor}`, `${f.fornecedor} · ${f.itens} itens`, Number(f.custo), pagamentoPadrao("produtos", f.fornecedor, f.fornecedor), {
        fornecedor: f.fornecedor,
        obs: Number(f.itens_sem_custo) > 0 ? `${f.itens_sem_custo} itens sem custo cadastrado na Shopify.` : null,
      });
    }
    const resto = r.custo - somaForn;
    if (resto > 1) add("produtos", "estimativa", "Estimativa de itens sem custo cadastrado", resto, "conta", { obs: "Mesma regra do resto do Pharol: proporcional à receita dos itens com custo." });
  } else {
    add("produtos", "custo", "Custo dos produtos (Shopify)", r.custo, "conta", { obs: "Custo da variante × itens vendidos. A divisão por fornecedor aparece quando a coleta por fornecedor cobrir este mês." });
  }

  // Apps: IA
  add("apps_shopify", "ia", "Gastos com IA (geração de imagens)", r.ia, "cartao", { obs: "Mesmo valor da tela Gastos com IA." });

  // Pessoas: Shelda (R$ 1,25 por item do mês anterior, somando as duas lojas, mínimo R$ 2.000) e reserva de 1%
  const itensAnt = todas.reduce((a, l) => a + Number(l.unidades_ant), 0);
  const totalShelda = Math.max(SHELDA_MINIMO, SHELDA_POR_ITEM * itensAnt);
  const parte = itensAnt > 0 ? Number(r.unidades_ant) / itensAnt : 1 / Math.max(1, todas.length);
  add("pessoas_empresas", "shelda", `Shelda · ${r.unidades_ant} itens de ${itensAnt} (${nomeMes(somaMes(mes, -1))})`, totalShelda * parte, "conta", {
    dia: 10,
    obs: `R$ 1,25 × ${itensAnt} itens vendidos no mês anterior nas duas lojas, mínimo R$ 2.000. Fatia desta loja: ${Math.round(parte * 100)}%. Pago no dia 10.`,
  });
  add("pessoas_empresas", "reserva", "Reserva de 1% do faturamento", Number(r.vendas_ant) * RESERVA_PCT, "conta", {
    dia: 10,
    obs: `1% das vendas do mês anterior (já sem estornos). Depositado no dia 10.`,
  });

  // Gateway: taxa da Appmax calculada pedido a pedido; dias ainda sem pedido coletado ficam na estimativa de 3,5%
  const NOME_METODO: Record<string, string> = { cartao: "cartão", pix: "Pix", boleto: "boleto", outro: "outro meio" };
  for (const a of r.appmax ?? []) {
    add("gateways", `appmax:${a.metodo}`, `Appmax · ${NOME_METODO[a.metodo] ?? a.metodo} (${a.pedidos} pedidos)`, Number(a.taxa), "sem", {
      obs: `Sobre ${a.pedidos} pedidos pagos (volume de R$ ${Number(a.volume).toFixed(2).replace(".", ",")}). ${a.metodo === "cartao" ? "3,49% sobre o valor com os juros do parcelamento (1,99% ao mês, pagos pelo cliente) + R$ 0,99 por venda (mínimo R$ 3,00). Recuperação AppMarketing não entra: lance em Gateways." : a.metodo === "pix" ? "0,98% do valor (mínimo R$ 1,00)." : a.metodo === "boleto" ? "R$ 3,49 + R$ 0,99 por boleto." : "Calculado como cartão à vista (3,49% + R$ 0,99)."}`,
    });
  }
  add("gateways", "estimativa", "Gateway estimado (3,5%) nos dias sem pedido coletado", Number(r.gateway_estimado ?? 0), "sem", {
    obs: "Some quando a coleta da Appmax cobrir esses dias.",
  });

  // Frete: cobrado do cliente (já está nas vendas) entra negativo; pago por pedido (planilhas) entra positivo
  add("frete", "cobrado", `Frete cobrado dos clientes (${r.pedidos_com_frete} pedidos)`, -r.frete_cobrado, "sem", {
    obs: "Já está dentro das vendas: entra negativo para sobrar só a diferença entre pago e cobrado.",
  });
  for (const f of r.fretes_pagos) {
    add("frete", `pago:${f.fornecedor}`, `Frete pago à ${f.fornecedor} (${f.pedidos} pedidos, planilha)`, Number(f.valor), "sem", { fornecedor: f.fornecedor });
  }
  return L;
}

export function linhasManuais(rows: Lancamento[], mes: string, usd: number): Linha[] {
  return vigentesNoMes(rows, mes).map(({ lanc, eco, excecao }) => ({
    chave: lanc.id + (eco ? `:${mes}` : ""),
    store: lanc.store,
    secao: lanc.secao,
    descricao: lanc.descricao,
    valor: lanc.moeda === "USD" ? lanc.valor * usd : lanc.valor,
    valorOriginal: lanc.valor,
    moeda: lanc.moeda,
    dia: lanc.dia,
    pagamento: lanc.pagamento ?? pagamentoPadrao(lanc.secao, lanc.descricao, lanc.fornecedor),
    fornecedor: lanc.fornecedor,
    canal: lanc.canal,
    obs: lanc.obs,
    naoDedutivel: lanc.nao_dedutivel,
    lanc,
    eco,
    excecao,
  }));
}

export type Totais = {
  receita: number;
  vendasBrutas: number;
  estornos: number;
  porSecao: Record<Secao, number>;
  marketing: number;
  produtos: number;
  dedutivel: number;
  naoDedutivel: number;
  total: number;
  lucroImposto: number;
  lucro: number;
  porPagamento: Record<Pagamento, number>;
};

export function totalizar(linhas: Linha[], resumos: ResumoLoja[]): Totais {
  const porSecao = Object.fromEntries(SECOES.map((s) => [s, 0])) as Record<Secao, number>;
  const porPagamento: Record<Pagamento, number> = { cartao: 0, conta: 0, sem: 0 };
  for (const l of linhas) {
    porSecao[l.secao] += l.valor;
    porPagamento[l.pagamento] += l.valor;
  }
  const vendasBrutas = resumos.reduce((a, r) => a + Number(r.vendas), 0);
  const estornos = resumos.reduce((a, r) => a + Number(r.estornos), 0);
  const receita = vendasBrutas - estornos;
  const marketing = porSecao.marketing;
  const produtos = porSecao.produtos;
  const total = SECOES.reduce((a, s) => a + porSecao[s], 0);
  const dedutivel = marketing + produtos;
  return {
    receita, vendasBrutas, estornos, porSecao, marketing, produtos, dedutivel,
    naoDedutivel: total - dedutivel, total, lucroImposto: receita - dedutivel, lucro: receita - total, porPagamento,
  };
}

// ---------- cotação do dólar ----------
export async function cotacaoUsd(): Promise<number | null> {
  try {
    const r = await fetch("https://economia.awesomeapi.com.br/json/last/USD-BRL");
    const j = await r.json();
    const v = Number(j?.USDBRL?.bid);
    return v > 0 ? v : null;
  } catch {
    return null;
  }
}

// ---------- leitura de arquivos (CSV, OFX, XLSX) ----------
export type Tabela = { cabecalho: string[]; linhas: string[][] };

/** "1.234,56", "-R$ 10,00", "1,234.56", "(12,00)" → número */
export function lerNumero(s: string | number | null | undefined): number | null {
  if (typeof s === "number") return Number.isFinite(s) ? s : null;
  if (!s) return null;
  let t = String(s).trim();
  if (!t) return null;
  let neg = /^\(.*\)$/.test(t) || /^-/.test(t) || /-\s*$/.test(t) || /^R\$\s*-/.test(t);
  t = t.replace(/[^\d.,]/g, "");
  if (!t) return null;
  const ultVirg = t.lastIndexOf(",");
  const ultPonto = t.lastIndexOf(".");
  if (ultVirg > ultPonto) t = t.replace(/\./g, "").replace(",", ".");
  else t = t.replace(/,/g, "");
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  if (/D$/i.test(String(s).trim())) neg = true; // "123,45 D" (débito)
  return neg ? -n : n;
}

/** "31/12/2026", "2026-12-31", "31/12/26", número de série do Excel → "2026-12-31" */
export function lerData(s: string | number | null | undefined, anoPadrao?: number): string | null {
  if (s == null || s === "") return null;
  if (typeof s === "number" || /^\d{5}(\.\d+)?$/.test(String(s).trim())) {
    const n = Number(s);
    if (n > 20000 && n < 80000) return new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 864e5).toISOString().slice(0, 10);
    return null;
  }
  const t = String(s).trim();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{4})(\d{2})(\d{2})/); // OFX 20261231…
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?/);
  if (m) {
    let ano = m[3] ? Number(m[3]) : anoPadrao ?? new Date().getFullYear();
    if (ano < 100) ano += 2000;
    return `${ano}-${String(m[2]).padStart(2, "0")}-${String(m[1]).padStart(2, "0")}`;
  }
  const MES: Record<string, string> = { jan: "01", fev: "02", mar: "03", abr: "04", mai: "05", jun: "06", jul: "07", ago: "08", set: "09", out: "10", nov: "11", dez: "12" };
  m = t.toLowerCase().match(/^(\d{1,2})\s*(?:de\s*)?([a-zç]{3})[a-zç]*\.?(?:\s*(?:de\s*)?(\d{2,4}))?/);
  if (m && MES[m[2]]) {
    let ano = m[3] ? Number(m[3]) : anoPadrao ?? new Date().getFullYear();
    if (ano < 100) ano += 2000;
    return `${ano}-${MES[m[2]]}-${m[1].padStart(2, "0")}`;
  }
  return null;
}

function lerCsv(texto: string): Tabela {
  const linhasBrutas = texto.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  if (!linhasBrutas.length) return { cabecalho: [], linhas: [] };
  const amostra = linhasBrutas.slice(0, 10).join("\n");
  const sep = [";", "\t", ","].map((s) => ({ s, n: amostra.split(s).length })).sort((a, b) => b.n - a.n)[0].s;
  const partir = (l: string) => {
    const out: string[] = [];
    let cur = "";
    let aspas = false;
    for (let i = 0; i < l.length; i++) {
      const c = l[i];
      if (c === '"') {
        if (aspas && l[i + 1] === '"') { cur += '"'; i++; } else aspas = !aspas;
      } else if (c === sep && !aspas) { out.push(cur.trim()); cur = ""; } else cur += c;
    }
    out.push(cur.trim());
    return out;
  };
  const todas = linhasBrutas.map(partir);
  // cabeçalho: primeira linha com 2+ colunas de texto (extratos têm linhas de título antes)
  const largura = todas.reduce((m, l) => Math.max(m, l.length), 0); // sem spread: planilhas com 100 mil+ linhas estouram a pilha
  let iCab = todas.findIndex((l) => l.filter((c) => c && lerNumero(c) == null).length >= Math.min(2, largura));
  if (iCab < 0) iCab = 0;
  return { cabecalho: todas[iCab].map((c, i) => c || `Coluna ${i + 1}`), linhas: todas.slice(iCab + 1).filter((l) => l.some((c) => c)) };
}

function lerOfx(texto: string): Tabela {
  const blocos = texto.split(/<STMTTRN>/i).slice(1);
  const campo = (b: string, n: string) => (b.match(new RegExp(`<${n}>([^<\\r\\n]*)`, "i"))?.[1] ?? "").trim();
  return {
    cabecalho: ["Data", "Descrição", "Valor", "Id"],
    linhas: blocos.map((b) => [campo(b, "DTPOSTED"), campo(b, "MEMO") || campo(b, "NAME"), campo(b, "TRNAMT"), campo(b, "FITID")]),
  };
}

// Leitor mínimo de .xlsx (zip + XML), primeira planilha.
async function descompactar(buf: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const v = new DataView(buf);
  const u8 = new Uint8Array(buf);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 70000); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("arquivo .xlsx inválido");
  const n = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const out = new Map<string, Uint8Array>();
  const dec = new TextDecoder();
  for (let k = 0; k < n; k++) {
    const metodo = v.getUint16(p + 10, true);
    const tam = v.getUint32(p + 20, true);
    const lenNome = v.getUint16(p + 28, true);
    const lenExtra = v.getUint16(p + 30, true);
    const lenCom = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const nome = dec.decode(u8.subarray(p + 46, p + 46 + lenNome));
    p += 46 + lenNome + lenExtra + lenCom;
    if (!/^xl\/(sharedStrings|workbook|worksheets\/sheet\d+)\.xml$|^xl\/_rels\/workbook\.xml\.rels$/.test(nome)) continue;
    const ini = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const dados = u8.subarray(ini, ini + tam);
    if (metodo === 0) out.set(nome, dados);
    else {
      const ds = new Blob([dados]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      out.set(nome, new Uint8Array(await new Response(ds).arrayBuffer()));
    }
  }
  return out;
}

async function lerXlsx(buf: ArrayBuffer): Promise<Tabela> {
  const arq = await descompactar(buf);
  const dec = new TextDecoder();
  const xml = (n: string) => (arq.has(n) ? new DOMParser().parseFromString(dec.decode(arq.get(n)!), "application/xml") : null);
  const textos: string[] = [];
  const ss = xml("xl/sharedStrings.xml");
  if (ss) for (const si of Array.from(ss.getElementsByTagName("si"))) textos.push(Array.from(si.getElementsByTagName("t")).map((t) => t.textContent ?? "").join(""));
  // primeira aba do arquivo
  let caminho = "xl/worksheets/sheet1.xml";
  const wb = xml("xl/workbook.xml");
  const rels = xml("xl/_rels/workbook.xml.rels");
  const primeira = wb?.getElementsByTagName("sheet")[0];
  const rid = primeira?.getAttribute("r:id") ?? primeira?.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
  if (rid && rels) {
    const rel = Array.from(rels.getElementsByTagName("Relationship")).find((r) => r.getAttribute("Id") === rid);
    const alvo = rel?.getAttribute("Target");
    if (alvo) caminho = alvo.startsWith("/") ? alvo.slice(1) : `xl/${alvo}`;
  }
  const sh = xml(caminho) ?? xml("xl/worksheets/sheet1.xml");
  if (!sh) throw new Error("planilha vazia");
  const col = (ref: string) => {
    const letras = ref.replace(/\d/g, "");
    let n = 0;
    for (const c of letras) n = n * 26 + (c.charCodeAt(0) - 64);
    return n - 1;
  };
  const linhas: string[][] = [];
  for (const row of Array.from(sh.getElementsByTagName("row"))) {
    const l: string[] = [];
    for (const c of Array.from(row.getElementsByTagName("c"))) {
      const t = c.getAttribute("t");
      const vEl = c.getElementsByTagName("v")[0];
      let val = vEl?.textContent ?? "";
      if (t === "s") val = textos[Number(val)] ?? "";
      else if (t === "inlineStr") val = Array.from(c.getElementsByTagName("t")).map((x) => x.textContent ?? "").join("");
      l[col(c.getAttribute("r") ?? "A1")] = val;
    }
    linhas.push(Array.from(l, (x) => x ?? ""));
  }
  const cheias = linhas.filter((l) => l.some((c) => c !== ""));
  let iCab = cheias.findIndex((l) => l.filter((c) => c && lerNumero(c) == null).length >= 2);
  if (iCab < 0) iCab = 0;
  const cab = cheias[iCab] ?? [];
  const largura = cheias.reduce((m, l) => Math.max(m, l.length), cab.length);
  return {
    cabecalho: Array.from({ length: largura }, (_, i) => cab[i] || `Coluna ${i + 1}`),
    linhas: cheias.slice(iCab + 1),
  };
}

export async function lerArquivo(f: File): Promise<Tabela> {
  const nome = f.name.toLowerCase();
  if (nome.endsWith(".xlsx")) return lerXlsx(await f.arrayBuffer());
  if (nome.endsWith(".xls")) throw new Error("Arquivo .xls antigo: salve como .xlsx ou .csv e envie de novo.");
  const buf = await f.arrayBuffer();
  let texto = new TextDecoder("utf-8").decode(buf);
  if (texto.includes("�")) texto = new TextDecoder("windows-1252").decode(buf);
  if (nome.endsWith(".ofx") || /<OFX>/i.test(texto)) return lerOfx(texto);
  return lerCsv(texto);
}

/** Índice da coluna cujo nome bate com algum padrão. */
export function acharColuna(cab: string[], padroes: RegExp[]): number {
  const norm = cab.map((c) => c.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase());
  for (const p of padroes) {
    const i = norm.findIndex((c) => p.test(c));
    if (i >= 0) return i;
  }
  return -1;
}

/** Número de pedido como no Pharol: sem #, maiúsculo (26128037, AB4823). */
export const normPedido = (s: string) => String(s ?? "").replace(/^#/, "").replace(/\s+/g, "").toUpperCase();

export function chaveTexto(s: string) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
