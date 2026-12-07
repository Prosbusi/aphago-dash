// Aba Appmax do Financeiro (só lpitelli@gmail.com).
// Financeiro › Appmax: controle do que a Appmax cobra além da taxa normal (mínimos, recuperação de vendas,
// chargebacks, mensagens). Vem da planilha de pedidos da Appmax e de lançamentos desta tela. Não entra no lucro.
import { useEffect, useMemo, useState } from "react";
import { Card, Empty, ErrorBox, Loading } from "../../components/ui";
import { ddmm, num } from "../../lib/format";
import { supabase } from "../../lib/supabase";
import { lerArquivo, lerNumero, mesData, nomeMes, somaMes, type Loja, type Tabela } from "../../lib/financeiro";
import { LOJAS } from "../../lib/store";
import { BadgeLoja, Numero, brl } from "./comum";
import { useFin } from "./Shell";

type Pedido = {
  appmax_id: string; store: Loja; dia: string; tipo: string; status: string; parcelas: number | null; venda: number; desconto: number; frete: number;
  juros: number; liquido: number; taxa_cobrada: number; taxa_padrao: number; minimo: number; diferenca: number; categoria: string;
};
type Extra = { id: number; store: Loja; mes: string; tipo: string; descricao: string | null; quantidade: number | null; valor: number };

const APROVADO = "Pagamento Aprovado";
const NOME_CAT: Record<string, string> = { minimo: "Taxa mínima", desconto: "AppMarketing (20% por venda efetuada)", outro: "Outras diferenças pequenas", recuperacao: "Venda recuperada pela Appmax" };
const NOME_ORIGEM: Record<string, string> = { sale_recovery_pix_abandoned: "Pix abandonado", sale_recovery_cart_abandoned: "Carrinho abandonado", sale_recovery_bank_denied: "Negada pelo banco" };
const TIPOS_EXTRA: { id: string; nome: string; unit?: number }[] = [
  { id: "recuperacao_pix", nome: "Recuperação de Pix pelo WhatsApp", unit: 1.99 },
  { id: "chargeback", nome: "Recuperação automática de chargeback", unit: 1.99 },
  { id: "carrinho", nome: "Recuperação de carrinho com IA", unit: 1.99 },
  { id: "negadas", nome: "Recuperação de vendas negadas", unit: 1.99 },
  { id: "sms", nome: "SMS da AppMarketing", unit: 0.08 },
  { id: "saque", nome: "Saque", unit: 3.67 },
  { id: "outro", nome: "Outra cobrança" },
];
const nomeExtra = (t: string) => TIPOS_EXTRA.find((x) => x.id === t)?.nome ?? t;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Taxa da tabela da Appmax (a mesma conta da coleta do Pharol) e o acréscimo do mínimo. */
function taxaTabela(tipo: string, base: number, juros: number) {
  if (base <= 0) return { padrao: 0, minimo: 0 };
  if (tipo === "pix") { const p = base * 0.0098; return { padrao: p, minimo: Math.max(0, 1 - p) }; }
  if (tipo === "boleto") return { padrao: 3.49 + 0.99, minimo: 0 };
  const p = (base + juros) * 0.0349 + 0.99;
  return { padrao: p, minimo: Math.max(0, 3 - p) };
}

export function FinAppmax() {
  const { mes, lojas } = useFin();
  const [pedidos, setPedidos] = useState<Pedido[] | null>(null);
  const [extras, setExtras] = useState<Extra[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [ver, setVer] = useState<"diferencas" | "estornos">("diferencas");
  const recarregar = () => setTick((t) => t + 1);

  useEffect(() => {
    let vivo = true;
    setPedidos(null);
    (async () => {
      const ini = mesData(mes);
      const fim = mesData(somaMes(mes, 1));
      const todos: Pedido[] = [];
      for (let de = 0; ; de += 1000) {
        const { data, error } = await supabase.from("fin_appmax_pedidos")
          .select("appmax_id,store,dia,tipo,status,parcelas,venda,desconto,frete,juros,liquido,taxa_cobrada,taxa_padrao,minimo,diferenca,categoria")
          .gte("dia", ini).lt("dia", fim).order("dia").range(de, de + 999);
        if (error) throw new Error(error.message);
        todos.push(...((data ?? []) as Pedido[]).map((p) => ({ ...p, venda: +p.venda, desconto: +p.desconto, frete: +p.frete, juros: +p.juros, liquido: +p.liquido, taxa_cobrada: +p.taxa_cobrada, taxa_padrao: +p.taxa_padrao, minimo: +p.minimo, diferenca: +p.diferenca })));
        if ((data ?? []).length < 1000) break;
      }
      const ex = await supabase.from("fin_appmax_extras").select("*").eq("mes", ini).order("criado_em");
      if (ex.error) throw new Error(ex.error.message);
      if (!vivo) return;
      setPedidos(todos);
      setExtras(((ex.data ?? []) as Extra[]).map((e) => ({ ...e, valor: +e.valor })));
    })().catch((e) => vivo && setErro(String(e.message ?? e)));
    return () => { vivo = false; };
  }, [mes, tick]);

  const doMes = (pedidos ?? []).filter((p) => lojas.includes(p.store));
  const aprov = doMes.filter((p) => p.status === APROVADO);
  const volume = aprov.reduce((a, p) => a + p.venda - p.desconto + p.frete, 0);
  const cobrada = aprov.reduce((a, p) => a + p.taxa_cobrada, 0);
  const padrao = aprov.reduce((a, p) => a + p.taxa_padrao, 0);
  const porCat = (c: string) => aprov.filter((p) => p.categoria === c);
  const somaCat = (c: string) => porCat(c).reduce((a, p) => a + p.taxa_cobrada - p.taxa_padrao, 0);
  const exDoMes = extras.filter((e) => lojas.includes(e.store));
  const totalExtras = exDoMes.reduce((a, e) => a + e.valor, 0);
  const alemDaTaxa = cobrada - padrao + totalExtras;
  const estornos = doMes.filter((p) => /estorn|chargeback|contest/i.test(p.status));
  const lista = useMemo(() => aprov.filter((p) => p.taxa_cobrada - p.taxa_padrao > 0.009).sort((a, b) => (b.taxa_cobrada - b.taxa_padrao) - (a.taxa_cobrada - a.taxa_padrao)), [aprov]);

  return (
    <>
      <p className="m-0 text-sm text-muted">
        Controle do que a Appmax cobra além da taxa normal. <strong>Não entra no lucro</strong>: o lucro usa a taxa normal, calculada pedido a pedido pela Shopify.
      </p>
      <Importar onImportado={recarregar} />
      {erro && <ErrorBox message={erro} />}
      {!pedidos ? <Loading /> : (
        <>
          {!doMes.length && !exDoMes.length ? (
            <Empty>Nenhuma planilha da Appmax com pedidos de {nomeMes(mes)}. Exporte os pedidos do mês na Appmax e suba acima.</Empty>
          ) : (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Numero nome="Vendas aprovadas na Appmax" valor={volume} dica={`${num(aprov.length)} pedidos`} />
              <Numero nome="Total cobrado pela Appmax" valor={cobrada + totalExtras} dica={volume ? `${((cobrada + totalExtras) / volume * 100).toFixed(2).replace(".", ",")}% das vendas` : undefined} />
              <Numero nome="Taxa normal (tabela)" valor={padrao} dica="Cartão, Pix e boleto sem mínimo nem extras" />
              <Numero nome="Além da taxa normal" valor={alemDaTaxa} tom={alemDaTaxa > 0 ? "ruim" : "neutro"} dica="Mínimos, recuperação, outras diferenças e cobranças lançadas" />
            </div>
          )}

          <Card title={`De onde vem o que passa da taxa normal · ${nomeMes(mes)}`}>
            <ul className="m-0 mt-3 list-none divide-y divide-line p-0 text-sm">
              {(["desconto", "minimo", "outro"] as const).map((c) => (
                <li key={c} className="flex items-center gap-3 py-2">
                  <span className="flex-1 font-semibold">{NOME_CAT[c]}</span>
                  <span className="w-24 text-right text-muted">{num(porCat(c).length)} pedidos</span>
                  <span className="w-28 text-right font-bold">{brl(somaCat(c))}</span>
                </li>
              ))}
              {TIPOS_EXTRA.map((t) => {
                const es = exDoMes.filter((e) => e.tipo === t.id);
                if (!es.length) return null;
                return (
                  <li key={t.id} className="flex items-center gap-3 py-2">
                    <span className="flex-1 font-semibold">{t.nome} <span className="text-xs font-normal text-muted">(lançado)</span></span>
                    <span className="w-24 text-right text-muted">{es.some((e) => e.quantidade) ? `${num(es.reduce((a, e) => a + (e.quantidade ?? 0), 0))} cobranças` : ""}</span>
                    <span className="w-28 text-right font-bold">{brl(es.reduce((a, e) => a + e.valor, 0))}</span>
                  </li>
                );
              })}
            </ul>
            <p className="mb-0 mt-3 text-xs text-muted">
              AppMarketing: 20% do valor dos produtos (já sem a taxa do gateway) nas vendas atribuídas às campanhas de SMS/e-mail da Appmax; apareceu de março a junho de 2026. Os SMS (R$ 0,08 cada) não vêm na planilha. Mínimo: R$ 1,00 no Pix e R$ 3,00 no cartão.
              Mensagens de recuperação e tentativas de chargeback (R$ 1,99 cada) não aparecem na planilha de pedidos: lance abaixo.
            </p>
          </Card>

          <Recuperados />

          <Extras extras={exDoMes} onMudou={recarregar} />

          <Card title="Pedidos">
            <div role="tablist" aria-label="Lista" className="mt-3 flex w-fit gap-1 rounded-[10px] border border-line bg-white p-1">
              {([["diferencas", `Com cobrança a mais (${lista.length})`], ["estornos", `Estornos e chargebacks (${estornos.length})`]] as const).map(([k, t]) => (
                <button key={k} type="button" role="tab" aria-selected={ver === k} onClick={() => setVer(k)}
                  className={`min-h-9 rounded-[7px] px-3.5 text-[13px] font-semibold ${ver === k ? "bg-ink text-white" : "text-body hover:bg-soft"}`}>{t}</button>
              ))}
            </div>
            {ver === "diferencas" ? (
              !lista.length ? <Empty>Nenhum pedido com cobrança acima da tabela.</Empty> : (
                <div className="-mx-2 mt-3 overflow-x-auto">
                  <table className="w-full min-w-[760px] border-collapse text-sm">
                    <thead>
                      <tr className="text-left text-xs text-muted">
                        <th className="px-2 py-2 font-semibold">Pedido Appmax</th>
                        <th className="px-2 py-2 font-semibold">Dia</th>
                        <th className="px-2 py-2 font-semibold">Pagamento</th>
                        <th className="px-2 py-2 text-right font-semibold">Venda</th>
                        <th className="px-2 py-2 text-right font-semibold">Cobrado</th>
                        <th className="px-2 py-2 text-right font-semibold">Tabela</th>
                        <th className="px-2 py-2 text-right font-semibold">A mais</th>
                        <th className="px-2 py-2 font-semibold">Motivo provável</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lista.slice(0, 300).map((p) => (
                        <tr key={p.appmax_id} className="border-t border-line">
                          <td className="px-2 py-2"><span className="font-semibold">{p.appmax_id}</span> {lojas.length > 1 && <BadgeLoja store={p.store} />}</td>
                          <td className="px-2 py-2">{ddmm(p.dia)}</td>
                          <td className="px-2 py-2">{p.tipo === "cartao" ? `Cartão ${p.parcelas ?? 1}x` : p.tipo === "pix" ? "Pix" : p.tipo}</td>
                          <td className="px-2 py-2 text-right">{brl(p.venda - p.desconto + p.frete)}</td>
                          <td className="px-2 py-2 text-right">{brl(p.taxa_cobrada)}</td>
                          <td className="px-2 py-2 text-right text-muted">{brl(p.taxa_padrao)}</td>
                          <td className="px-2 py-2 text-right font-bold text-ruim">{brl(p.taxa_cobrada - p.taxa_padrao)}</td>
                          <td className="px-2 py-2 text-xs">{NOME_CAT[p.categoria] ?? p.categoria}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : !estornos.length ? <Empty>Nenhum estorno ou chargeback na planilha deste mês.</Empty> : (
              <ul className="m-0 mt-3 list-none divide-y divide-line p-0 text-sm">
                {estornos.map((p) => (
                  <li key={p.appmax_id} className="flex items-center gap-3 py-2">
                    <span className="w-12 text-muted">{ddmm(p.dia)}</span>
                    <span className="flex-1"><span className="font-semibold">{p.appmax_id}</span> <span className="text-xs text-muted">· {p.status} · {p.tipo === "cartao" ? "cartão" : p.tipo}</span></span>
                    <span className="font-bold">{brl(p.venda - p.desconto + p.frete)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </>
  );
}

function Extras({ extras, onMudou }: { extras: Extra[]; onMudou: () => void }) {
  const { mes, loja } = useFin();
  const [tipo, setTipo] = useState(TIPOS_EXTRA[1].id);
  const [qtd, setQtd] = useState("");
  const [valor, setValor] = useState("");
  const [desc, setDesc] = useState("");
  const [store, setStore] = useState<Loja>(loja === "total" ? "aphago" : loja);
  const [erro, setErro] = useState<string | null>(null);
  const unit = TIPOS_EXTRA.find((t) => t.id === tipo)?.unit;
  const sugerido = unit && Number(qtd) > 0 ? r2(unit * Number(qtd)) : null;
  const sel = "min-h-9 rounded-lg border border-line bg-white px-2 text-sm";

  async function salvar() {
    setErro(null);
    const v = lerNumero(valor) ?? sugerido;
    if (v == null || v <= 0) { setErro("Informe o valor (ou a quantidade)."); return; }
    const { error } = await supabase.from("fin_appmax_extras").insert({ store, mes: mesData(mes), tipo, descricao: desc.trim() || null, quantidade: Number(qtd) || null, valor: v });
    if (error) { setErro(error.message); return; }
    setQtd(""); setValor(""); setDesc("");
    onMudou();
  }
  async function apagar(e: Extra) {
    if (!window.confirm(`Apagar "${nomeExtra(e.tipo)}" de ${brl(e.valor)}?`)) return;
    await supabase.from("fin_appmax_extras").delete().eq("id", e.id);
    onMudou();
  }

  return (
    <Card title="Cobranças fora da planilha de pedidos">
      <p className="mb-3 mt-1 text-sm text-muted">Mensagens de recuperação de Pix, tentativas de chargeback, carrinho com IA, saques. Pegue no extrato da Appmax e lance aqui (só controle, não entra no lucro).</p>
      {extras.length > 0 && (
        <ul className="m-0 mb-3 list-none divide-y divide-line p-0 text-sm">
          {extras.map((e) => (
            <li key={e.id} className="flex items-center gap-3 py-2">
              <span className="flex-1"><span className="font-semibold">{nomeExtra(e.tipo)}</span>{e.quantidade ? ` · ${e.quantidade}×` : ""}{e.descricao ? <span className="text-xs text-muted"> · {e.descricao}</span> : null} <BadgeLoja store={e.store} /></span>
              <span className="font-bold">{brl(e.valor)}</span>
              <button type="button" onClick={() => apagar(e)} className="rounded-lg px-2 py-1 text-xs font-semibold text-ruim hover:bg-[#FBECEA]">Apagar</button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <select value={tipo} onChange={(e) => setTipo(e.target.value)} className={sel} aria-label="Tipo">
          {TIPOS_EXTRA.map((t) => <option key={t.id} value={t.id}>{t.nome}{t.unit ? ` (R$ ${t.unit.toFixed(2).replace(".", ",")} cada)` : ""}</option>)}
        </select>
        <input value={qtd} onChange={(e) => setQtd(e.target.value)} inputMode="numeric" placeholder="Quantidade" aria-label="Quantidade" className={`${sel} w-28`} />
        <input value={valor} onChange={(e) => setValor(e.target.value)} inputMode="decimal" placeholder={sugerido ? `R$ ${sugerido.toFixed(2).replace(".", ",")}` : "Valor"} aria-label="Valor" className={`${sel} w-32`} />
        <select value={store} onChange={(e) => setStore(e.target.value as Loja)} className={sel} aria-label="Loja">
          {LOJAS.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}
        </select>
        <input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Observação" aria-label="Observação" className={`${sel} min-w-[160px] flex-1`} />
        <button type="button" onClick={salvar} className="min-h-9 rounded-lg bg-ink px-3 text-sm font-semibold text-white">Lançar em {nomeMes(mes)}</button>
      </div>
      {erro && <p role="alert" className="mb-0 mt-2 text-sm text-ruim">{erro}</p>}
    </Card>
  );
}

function Importar({ onImportado }: { onImportado: () => void }) {
  const [tab, setTab] = useState<Tabela | null>(null);
  const [arquivo, setArquivo] = useState("");
  const [estado, setEstado] = useState<{ tipo: "ok" | "erro" | "info"; texto: string } | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function abrir(f: File | undefined) {
    setEstado(null);
    setTab(null);
    if (!f) return;
    try {
      setEstado({ tipo: "info", texto: "Lendo a planilha…" });
      const t = await lerArquivo(f);
      if (!t.cabecalho.includes("id_pedido") || !t.cabecalho.includes("total_liquido")) throw new Error("Não parece a planilha de pedidos da Appmax (faltam as colunas id_pedido e total_liquido).");
      setTab(t);
      setArquivo(f.name);
      setEstado(null);
    } catch (e) {
      setEstado({ tipo: "erro", texto: e instanceof Error ? e.message : String(e) });
    }
  }

  // Linhas de 2026 em diante (antes disso o Pharol não tem os pedidos para ligar)
  const linhas = useMemo(() => {
    if (!tab) return [];
    const i = (n: string) => tab.cabecalho.indexOf(n);
    const c = { id: i("id_pedido"), venda: i("total_venda"), desc: i("desconto"), parc: i("parcelas"), liq: i("total_liquido"), juros: i("taxa_parcelamento"), frete: i("valor_frete"), tipo: i("tipo_pagamento"), status: i("status"), criado: i("criado_em"), pago: i("data_pagamento"), pv: i("pedido_venda"), origem: i("origem"), email: i("email") };
    const out = [];
    for (const l of tab.linhas) {
      const id = (l[c.id] ?? "").trim();
      const criado = (l[c.criado] ?? "").trim();
      if (!id || !/^\d{4}-\d{2}-\d{2}/.test(criado) || criado < "2026-01-01") continue;
      const venda = lerNumero(l[c.venda]) ?? 0, desconto = lerNumero(l[c.desc]) ?? 0, frete = lerNumero(l[c.frete]) ?? 0;
      const juros = lerNumero(l[c.juros]) ?? 0, liquido = lerNumero(l[c.liq]) ?? 0;
      const tp = (l[c.tipo] ?? "").toLowerCase();
      const tipo = /pix/.test(tp) ? "pix" : /boleto/.test(tp) ? "boleto" : /cart|cr[eé]d/.test(tp) ? "cartao" : "outro";
      const status = (l[c.status] ?? "").trim();
      const origem = (l[c.origem] ?? "").trim() || null;
      const aprovado = status === APROVADO;
      const base = venda - desconto + frete;
      const cobrada = aprovado ? base - liquido : 0;
      const { padrao, minimo } = aprovado ? taxaTabela(tipo, base, juros) : { padrao: 0, minimo: 0 };
      const dif = cobrada - padrao - minimo;
      const categoria = !aprovado ? "ok"
        : origem?.startsWith("sale_recovery") ? "recuperacao"
        : Math.abs(dif) < 0.05 ? (minimo > 0.004 ? "minimo" : "ok")
        : dif >= 5 ? "desconto" : "outro";
      const pago = (l[c.pago] ?? "").trim();
      out.push({
        email: (l[c.email] ?? "").trim().toLowerCase(),
        row: {
          appmax_id: id, criado_em: `${criado.replace(" ", "T")}-03:00`, dia: criado.slice(0, 10), pago_em: /^\d{4}-/.test(pago) ? `${pago.replace(" ", "T")}-03:00` : null,
          tipo, status, origem, parcelas: Number(l[c.parc]) || null, venda: r2(venda), desconto: r2(desconto), frete: r2(frete), juros: r2(juros), liquido: r2(liquido),
          taxa_cobrada: r2(cobrada), taxa_padrao: r2(padrao), minimo: r2(minimo), diferenca: r2(dif), categoria, pedido_venda: (l[c.pv] ?? "").trim() || null, arquivo,
          importado_em: new Date().toISOString(),
        },
        criado,
      });
    }
    return out;
  }, [tab, arquivo]);

  async function importar() {
    setEnviando(true);
    try {
      // liga cada linha a um pedido das lojas do Pharol; o que não liga é de outra loja da conta e fica de fora
      const casados = new Map<string, { store: Loja; order_id: string }>();
      for (let i = 0; i < linhas.length; i += 800) {
        setEstado({ tipo: "info", texto: `Ligando aos pedidos das lojas… ${Math.min(i + 800, linhas.length)} de ${linhas.length}` });
        const lote = linhas.slice(i, i + 800).map((l) => ({ id: l.row.appmax_id, email: l.email, valor: l.row.venda - l.row.desconto + l.row.frete, criado: l.criado }));
        const { data, error } = await supabase.rpc("fin_appmax_casar", { p_linhas: lote });
        if (error) throw new Error(error.message);
        for (const r of (data ?? []) as { id: string; store: Loja; order_id: string }[]) casados.set(r.id, { store: r.store, order_id: r.order_id });
      }
      const rows = linhas.filter((l) => casados.has(l.row.appmax_id)).map((l) => ({ ...l.row, ...casados.get(l.row.appmax_id)! }));
      for (let i = 0; i < rows.length; i += 500) {
        setEstado({ tipo: "info", texto: `Gravando… ${Math.min(i + 500, rows.length)} de ${rows.length}` });
        const { error } = await supabase.from("fin_appmax_pedidos").upsert(rows.slice(i, i + 500), { onConflict: "appmax_id" });
        if (error) throw new Error(error.message);
      }
      const porLoja = LOJAS.map((l) => `${l.nome} ${num(rows.filter((r) => r.store === l.id).length)}`).join(" · ");
      setEstado({ tipo: "ok", texto: `${num(rows.length)} pedidos importados (${porLoja}). ${num(linhas.length - rows.length)} linhas de 2026 não são das lojas do Pharol (outras lojas da conta) e ficaram de fora. Importar de novo só atualiza.` });
      setTab(null);
      onImportado();
    } catch (e) {
      setEstado({ tipo: "erro", texto: e instanceof Error ? e.message : String(e) });
    } finally {
      setEnviando(false);
    }
  }

  return (
    <Card title="Importar planilha de pedidos da Appmax">
      <p className="mb-3 mt-1 text-sm text-muted">
        Na Appmax, exporte os pedidos (.csv) e suba aqui, pode ser o período todo. O Pharol pega de 2026 em diante, liga cada pedido à Aphago ou à Abrasso e ignora as outras lojas da conta. Guarda só valores, origem e número do pedido, sem dados do cliente.
      </p>
      <input type="file" accept=".csv,.txt,.xlsx" onChange={(e) => abrir(e.target.files?.[0])} className="text-sm" />
      {tab && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button type="button" disabled={!linhas.length || enviando} onClick={importar} className="min-h-10 rounded-xl bg-ink px-4 text-sm font-semibold text-white disabled:opacity-50">
            {enviando ? "Importando…" : `Importar ${num(linhas.length)} linhas de 2026`}
          </button>
          <span className="text-xs text-muted">{num(tab.linhas.length)} linhas no arquivo · {num(linhas.filter((l) => l.row.categoria === "recuperacao").length)} vendas recuperadas</span>
        </div>
      )}
      {estado && <p role={estado.tipo === "erro" ? "alert" : "status"} className={`mb-0 mt-3 text-sm ${estado.tipo === "erro" ? "text-ruim" : estado.tipo === "ok" ? "text-bom" : "text-muted"}`}>{estado.texto}</p>}
    </Card>
  );
}

type Recuperado = {
  appmax_id: string; store: Loja; dia: string; tipo: string; origem: string; valor: number; taxa_a_mais: number; pedido: string | null;
  tentativa_em: string | null; minutos_depois: number | null; primeira_origem: string | null;
  ultima_origem: string | null; ultima_campanha: string | null; visitas: number | null; classe: string;
};
const CLASSES: Record<string, { nome: string; dica: string }> = {
  appmax: { nome: "Voltou pela mensagem da Appmax", dica: "A última visita antes de pagar não veio de nenhum canal seu (link direto, típico da mensagem no WhatsApp)." },
  outro_canal: { nome: "Voltou por outro canal", dica: "A Appmax marcou como recuperada, mas a última visita veio de um canal seu (anúncio, Google, Instagram, e-mail…)." },
  sem_pedido: { nome: "Sem jornada no Pharol", dica: "Pedido sem jornada gravada no Pharol (anterior a julho/26 ou ainda não coletado)." },
};
const horas = (m: number | null) => (m == null ? "" : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`);

/** Vendas que a Appmax cobrou como recuperadas, com a jornada do pedido na Shopify. */
function Recuperados() {
  const { mes, lojas } = useFin();
  const [lista, setLista] = useState<Recuperado[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  useEffect(() => {
    let vivo = true;
    setLista(null);
    supabase.rpc("fin_appmax_recuperacoes", { p_mes: mesData(mes) }).then(({ data, error }) => {
      if (!vivo) return;
      if (error) setErro(error.message);
      else setLista(((data ?? []) as Recuperado[]).map((r) => ({ ...r, valor: +r.valor, taxa_a_mais: +r.taxa_a_mais })));
    });
    return () => { vivo = false; };
  }, [mes]);
  const itens = (lista ?? []).filter((r) => lojas.includes(r.store));
  return (
    <Card title="Vendas recuperadas: veio mesmo da Appmax?" extra={lista ? `${itens.length} vendas · ${brl(itens.reduce((a, r) => a + r.valor, 0))}` : undefined}>
      <p className="mb-2 mt-1 text-sm text-muted">
        Vendas que a própria Appmax marca como recuperadas (origem Pix abandonado ou carrinho abandonado na planilha). O Pharol liga cada uma ao pedido da Shopify e olha por onde o cliente voltou antes de pagar.
        O custo das mensagens (R$ 1,99 cada) não vem na planilha: compare com o que for lançado em "Cobranças fora da planilha".
      </p>
      {erro && <p className="text-sm text-ruim">{erro}</p>}
      {!lista ? <Loading /> : !itens.length ? <Empty>Nenhuma venda recuperada na planilha deste mês.</Empty> : (
        <>
          <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            {Object.entries(CLASSES).map(([k, c]) => {
              const g = itens.filter((r) => r.classe === k);
              return (
                <div key={k} title={c.dica} className="rounded-xl border border-line px-3 py-2.5">
                  <div className="text-[13px] font-semibold">{c.nome}</div>
                  <div className="text-lg font-extrabold">{num(g.length)} <span className="text-sm font-semibold text-muted">· {brl(g.reduce((a, r) => a + r.valor, 0))} em vendas</span></div>
                  <div className="text-[11.5px] text-muted">{c.dica}</div>
                </div>
              );
            })}
          </div>
          <div className="-mx-2 overflow-x-auto">
            <table className="w-full min-w-[820px] border-collapse text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th className="px-2 py-2 font-semibold">Pedido</th>
                  <th className="px-2 py-2 font-semibold">Dia</th>
                  <th className="px-2 py-2 text-right font-semibold">Venda</th>
                  <th className="px-2 py-2 font-semibold">Recuperação</th>
                  <th className="px-2 py-2 font-semibold">Tentativa antes</th>
                  <th className="px-2 py-2 font-semibold">Primeira origem</th>
                  <th className="px-2 py-2 font-semibold">Última origem</th>
                  <th className="px-2 py-2 font-semibold">Leitura</th>
                </tr>
              </thead>
              <tbody>
                {itens.map((r) => (
                  <tr key={r.appmax_id} className="border-t border-line">
                    <td className="px-2 py-2"><span className="font-semibold">{r.pedido ?? "—"}</span> <span className="text-xs text-muted">Appmax {r.appmax_id}</span></td>
                    <td className="px-2 py-2">{ddmm(r.dia)}</td>
                    <td className="px-2 py-2 text-right">{brl(r.valor)}</td>
                    <td className="px-2 py-2">{NOME_ORIGEM[r.origem] ?? r.origem}</td>
                    <td className="px-2 py-2">{r.tentativa_em ? `${horas(r.minutos_depois)} antes` : "—"}</td>
                    <td className="px-2 py-2">{r.primeira_origem ?? "—"}</td>
                    <td className="px-2 py-2">{r.ultima_origem ?? "—"}{r.ultima_campanha ? <div className="text-xs text-muted">{r.ultima_campanha}</div> : null}</td>
                    <td className="px-2 py-2 text-xs">{CLASSES[r.classe]?.nome ?? r.classe}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}
