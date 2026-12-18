import { useEffect, useMemo, useState } from "react";
import { Card, Empty, Loading } from "../../components/ui";
import { ddmm, num } from "../../lib/format";
import { supabase } from "../../lib/supabase";
import { acharColuna, lerArquivo, lerData, lerNumero, linhasManuais, mesData, nomeMes, normPedido, somaMes, type Tabela } from "../../lib/financeiro";
import { BadgeLoja, Numero, brl } from "./comum";
import { useFin } from "./Shell";

type PedidoFrete = { store: "aphago" | "abrasso" | null; pedido: string; dia: string; fornecedor: string; frete_cobrado: number; frete_pago: number | null; itens: number };

export function FinFrete() {
  const { resumo, lancs, mes, usd, lojas, recarregar } = useFin();
  const [pedidos, setPedidos] = useState<PedidoFrete[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [filtroForn, setFiltroForn] = useState("todos");
  const [so, setSo] = useState<"todos" | "pagos" | "prejuizo" | "sem_pago">("pagos");
  const [limite, setLimite] = useState(200);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let vivo = true;
    setPedidos(null);
    supabase.rpc("fin_frete_pedidos", { p_mes: mesData(mes) }).then(({ data, error }) => {
      if (!vivo) return;
      if (error) setErro(error.message);
      else setPedidos(((data ?? []) as PedidoFrete[]).map((p) => ({ ...p, frete_cobrado: Number(p.frete_cobrado), frete_pago: p.frete_pago == null ? null : Number(p.frete_pago) })));
    });
    return () => { vivo = false; };
  }, [mes, tick]);

  const daVisao = resumo?.lojas.filter((r) => lojas.includes(r.store)) ?? [];
  const cobrado = daVisao.reduce((a, r) => a + Number(r.frete_cobrado), 0);
  const planilha = daVisao.reduce((a, r) => a + r.fretes_pagos.reduce((b, f) => b + Number(f.valor), 0), 0);
  const manual = linhasManuais(lancs, mes, usd).filter((l) => lojas.includes(l.store) && l.secao === "frete").reduce((a, l) => a + l.valor, 0);
  const pago = planilha + manual;

  const lista = useMemo(() => {
    let l = (pedidos ?? []).filter((p) => !p.store || lojas.includes(p.store));
    if (filtroForn !== "todos") l = l.filter((p) => p.fornecedor === filtroForn);
    if (so === "pagos") l = l.filter((p) => p.frete_pago != null);
    if (so === "prejuizo") l = l.filter((p) => p.frete_pago != null && p.frete_pago > p.frete_cobrado + 0.009);
    if (so === "sem_pago") l = l.filter((p) => p.frete_pago == null && ["Reserva INK", "3Print"].includes(p.fornecedor));
    return l;
  }, [pedidos, filtroForn, so, lojas]);
  const fornecedores = [...new Set((pedidos ?? []).map((p) => p.fornecedor))].sort();
  const naoAchados = resumo?.fretes_sem_loja ?? [];

  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Numero nome="Frete cobrado dos clientes" valor={cobrado} dica={`${num(daVisao.reduce((a, r) => a + Number(r.pedidos_com_frete), 0))} pedidos pagos com frete`} />
        <Numero nome="Frete pago aos fornecedores" valor={pago} dica={`${brl(planilha)} por planilha + ${brl(manual)} lançado`} />
        <Numero nome={pago > cobrado ? "Prejuízo com frete" : "Ganho com frete"} valor={Math.abs(cobrado - pago)} tom={pago > cobrado ? "ruim" : "bom"} dica="Cobrado − pago" />
      </div>

      <Importar mes={mes} onImportado={() => { setTick((t) => t + 1); recarregar(); }} />

      {naoAchados.length > 0 && (
        <div role="status" className="rounded-[18px] border border-sol bg-[#FFF8DC] px-5 py-3 text-sm">
          Fretes da planilha sem pedido encontrado no Pharol: {naoAchados.map((f) => `${f.fornecedor} ${f.pedidos} pedidos (${brl(Number(f.valor))})`).join(" · ")}. Eles não entram em nenhuma loja.
        </div>
      )}

      <Card title="Pedido a pedido" extra={nomeMes(mes)}>
        <div className="mt-3 flex flex-wrap gap-2">
          <select value={filtroForn} onChange={(e) => setFiltroForn(e.target.value)} className="min-h-9 rounded-lg border border-line bg-white px-2 text-sm" aria-label="Fornecedor">
            <option value="todos">Todos os fornecedores</option>
            {fornecedores.map((f) => <option key={f} value={f}>{f}</option>)}
          </select>
          <div role="group" aria-label="Mostrar" className="flex flex-wrap gap-1 rounded-[10px] border border-line bg-white p-1">
            {([["pagos", "Com frete pago"], ["prejuizo", "Pago > cobrado"], ["sem_pago", "Sem frete pago (INK/3Print)"], ["todos", "Todos"]] as const).map(([k, t]) => (
              <button key={k} type="button" aria-pressed={so === k} onClick={() => setSo(k)} className={`min-h-8 rounded-[7px] px-3 text-[13px] font-semibold ${so === k ? "bg-ink text-white" : "text-body hover:bg-soft"}`}>{t}</button>
            ))}
          </div>
        </div>
        {erro && <p className="text-sm text-ruim">{erro}</p>}
        {!pedidos ? <Loading /> : !lista.length ? <Empty>Nenhum pedido neste filtro.{so !== "todos" && " Suba a planilha do fornecedor acima para comparar."}</Empty> : (
          <div className="-mx-2 mt-3 overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th className="px-2 py-2 font-semibold">Pedido</th>
                  <th className="px-2 py-2 font-semibold">Dia</th>
                  <th className="px-2 py-2 font-semibold">Fornecedor</th>
                  <th className="px-2 py-2 text-right font-semibold">Cobrado*</th>
                  <th className="px-2 py-2 text-right font-semibold">Pago</th>
                  <th className="px-2 py-2 text-right font-semibold">Diferença</th>
                </tr>
              </thead>
              <tbody>
                {lista.slice(0, limite).map((p) => {
                  const dif = p.frete_pago == null ? null : p.frete_cobrado - p.frete_pago;
                  return (
                    <tr key={`${p.pedido}-${p.fornecedor}`} className="border-t border-line">
                      <td className="px-2 py-2"><span className="font-semibold">{p.pedido}</span> {p.store && <BadgeLoja store={p.store} />}</td>
                      <td className="px-2 py-2">{ddmm(p.dia)}</td>
                      <td className="px-2 py-2">{p.fornecedor}</td>
                      <td className="px-2 py-2 text-right">{brl(p.frete_cobrado)}</td>
                      <td className="px-2 py-2 text-right">{p.frete_pago == null ? <span className="text-muted">—</span> : brl(p.frete_pago)}</td>
                      <td className={`px-2 py-2 text-right font-bold ${dif == null ? "" : dif < 0 ? "text-ruim" : "text-bom"}`}>{dif == null ? "" : brl(dif)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {lista.length > limite && (
              <button type="button" onClick={() => setLimite((l) => l + 300)} className="mt-2 rounded-lg px-2 py-1 text-[13px] font-semibold text-roxo-texto hover:bg-soft">
                Mostrar mais ({lista.length - limite} restantes)
              </button>
            )}
          </div>
        )}
        <p className="mb-0 mt-3 text-xs text-muted">*Cobrado do cliente na parte do pedido daquele fornecedor (pedidos com mais de um fornecedor têm o frete dividido pela receita).</p>
      </Card>
    </>
  );
}

const MAPA_KEY = "pharol:fin:mapa-frete:";
const STATUS_FORA = /cancel|aguardando|reembols|recusad/i;
const chaveForn = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

function Importar({ mes, onImportado }: { mes: string; onImportado: () => void }) {
  const [fornecedor, setFornecedor] = useState("Reserva INK");
  const [arquivo, setArquivo] = useState<string>("");
  const [tab, setTab] = useState<Tabela | null>(null);
  const [cPedido, setCPedido] = useState(-1);
  const [cValor, setCValor] = useState(-1);
  const [cData, setCData] = useState(-1);
  // 3Print: a planilha traz o custo total do pedido (produto + frete); o frete é esse total menos o custo do produto no Pharol
  const [menosProduto, setMenosProduto] = useState(false);
  const [estado, setEstado] = useState<{ tipo: "ok" | "erro" | "info"; texto: string } | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function abrir(f: File | undefined) {
    setEstado(null);
    setTab(null);
    if (!f) return;
    try {
      const t = await lerArquivo(f);
      setArquivo(f.name);
      setTab(t);
      let salvo: { p: string; v: string; d: string } | null = null;
      try { salvo = JSON.parse(localStorage.getItem(MAPA_KEY + fornecedor) ?? "null"); } catch { /* ignora */ }
      const idx = (nome: string | undefined, padroes: RegExp[]) => {
        const i = nome ? t.cabecalho.indexOf(nome) : -1;
        return i >= 0 ? i : acharColuna(t.cabecalho, padroes);
      };
      setCPedido(idx(salvo?.p, [/pedido.*(loja|shopify|cliente|externo)/, /^pedido$/, /n.? ?(do )?pedido/, /order/, /pedido/, /^#$/]));
      setCValor(idx(salvo?.v, [/frete/, /envio/, /shipping/, /entrega/]));
      setCData(idx(salvo?.d, [/data/, /^dia/, /date/, /criado/]));
      const temFrete = acharColuna(t.cabecalho, [/frete/, /envio/, /shipping/, /entrega/]) >= 0;
      setMenosProduto(!temFrete);
      if (!temFrete && !salvo?.v) setCValor(acharColuna(t.cabecalho, [/^custo/, /custo/]));
    } catch (e) {
      setEstado({ tipo: "erro", texto: e instanceof Error ? e.message : String(e) });
    }
  }

  // Reserva INK: só entra pedido com Processamento = "Processado" (fica de fora pendente, troca e reembolsado)
  // 3Print: coluna "status"; pedido cancelado ou aguardando aprovação não teve frete
  const cStatus = tab ? tab.cabecalho.findIndex((c) => /^status$/i.test(c.trim())) : -1;
  const cProc = tab ? tab.cabecalho.findIndex((c) => /^processamento$/i.test(c.normalize("NFD").replace(/[̀-ͯ]/g, "").trim())) : -1;
  const linhasLidas = useMemo(() => {
    if (!tab || cPedido < 0 || cValor < 0) return [];
    const porPedido = new Map<string, { pedido: string; valor: number; data: string | null }>();
    for (const l of tab.linhas) {
      if (cProc >= 0 && (l[cProc] ?? "").trim().toLowerCase() !== "processado") continue;
      if (cStatus >= 0 && STATUS_FORA.test(l[cStatus] ?? "")) continue;
      const pedido = normPedido(l[cPedido] ?? "");
      const valor = lerNumero(l[cValor]);
      if (!pedido || valor == null) continue;
      const atual = porPedido.get(pedido);
      const data = cData >= 0 ? lerData(l[cData]) : null;
      if (atual) atual.valor += Math.abs(valor);
      else porPedido.set(pedido, { pedido, valor: Math.abs(valor), data });
    }
    return [...porPedido.values()];
  }, [tab, cPedido, cValor, cData, cProc, cStatus]);
  const foraProc = tab
    ? tab.linhas.filter((l) => (cProc >= 0 && (l[cProc] ?? "").trim().toLowerCase() !== "processado") || (cStatus >= 0 && STATUS_FORA.test(l[cStatus] ?? ""))).length
    : 0;

  async function importar() {
    if (!linhasLidas.length) return;
    setEnviando(true);
    setEstado({ tipo: "info", texto: "Procurando os pedidos…" });
    try {
      try { localStorage.setItem(MAPA_KEY + fornecedor, JSON.stringify({ p: tab!.cabecalho[cPedido], v: tab!.cabecalho[cValor], d: cData >= 0 ? tab!.cabecalho[cData] : "" })); } catch { /* ignora */ }
      const achados = new Map<string, { store: string; order_id: string; dia: string }>();
      const nums = linhasLidas.map((l) => l.pedido);
      for (let i = 0; i < nums.length; i += 400) {
        const { data, error } = await supabase.rpc("fin_achar_pedidos", { p_pedidos: nums.slice(i, i + 400) });
        if (error) throw new Error(error.message);
        for (const r of (data ?? []) as { pedido: string; store: string; order_id: string; dia: string }[]) achados.set(r.pedido, r);
      }
      // custo do produto deste fornecedor em cada pedido (o mesmo do Pharol), para tirar do total da planilha
      const produto = new Map<string, number>();
      if (menosProduto) {
        setEstado({ tipo: "info", texto: "Descontando o custo dos produtos…" });
        const ids = [...new Set([...achados.values()].map((a) => a.order_id))];
        const alvo = chaveForn(fornecedor);
        for (let i = 0; i < ids.length; i += 200) {
          const { data, error } = await supabase.from("fin_pedido_fornecedor").select("order_id,vendor,custo").in("order_id", ids.slice(i, i + 200));
          if (error) throw new Error(error.message);
          for (const r of data ?? []) if (chaveForn(r.vendor) === alvo) produto.set(r.order_id, (produto.get(r.order_id) ?? 0) + Number(r.custo));
        }
      }
      let semProduto = 0;
      const rows = linhasLidas.flatMap((l) => {
        const a = achados.get(l.pedido);
        let valor = l.valor;
        if (menosProduto) {
          const p = a ? produto.get(a.order_id) : undefined;
          if (p == null) { semProduto++; return []; }
          valor = Math.max(0, l.valor - p);
        }
        return [{
          fornecedor, pedido: l.pedido, store: a?.store ?? null, order_id: a?.order_id ?? null,
          dia: a?.dia ?? l.data ?? mesData(mes), valor: Math.round(valor * 100) / 100, origem: "planilha", arquivo,
          importado_em: new Date().toISOString(),
        }];
      });
      for (let i = 0; i < rows.length; i += 500) {
        const { error } = await supabase.from("fin_fretes_pagos").upsert(rows.slice(i, i + 500), { onConflict: "fornecedor,pedido" });
        if (error) throw new Error(error.message);
      }
      const total = rows.reduce((a, r) => a + r.valor, 0);
      const fora = rows.filter((r) => !r.store).length;
      const meses = [...new Set(rows.map((r) => r.dia.slice(0, 7)))].sort();
      setEstado({
        tipo: "ok",
        texto: `${rows.length} pedidos importados (${brl(total)} de frete) da ${fornecedor}. ${fora ? `${fora} não foram achados no Pharol. ` : ""}${semProduto ? `${semProduto} ficaram de fora por não terem produto da ${fornecedor} no Pharol (pedido não achado ou de outra loja). ` : ""}Meses: ${meses.map(nomeMes).join(", ")}. Importar de novo o mesmo pedido só atualiza o valor.`,
      });
      setTab(null);
      onImportado();
    } catch (e) {
      setEstado({ tipo: "erro", texto: e instanceof Error ? e.message : String(e) });
    } finally {
      setEnviando(false);
    }
  }

  async function apagarMes() {
    if (!window.confirm(`Apagar os fretes de planilha da ${fornecedor} em ${nomeMes(mes)}?`)) return;
    const { error } = await supabase.from("fin_fretes_pagos").delete().eq("fornecedor", fornecedor).gte("dia", mesData(mes)).lt("dia", mesData(somaMes(mes, 1)));
    setEstado(error ? { tipo: "erro", texto: error.message } : { tipo: "ok", texto: "Apagado." });
    onImportado();
  }

  const sel = "min-h-9 rounded-lg border border-line bg-white px-2 text-sm";
  return (
    <Card title="Subir planilha de frete do fornecedor">
      <p className="mb-3 mt-1 text-sm text-muted">
        Para Reserva INK e 3Print: a planilha com o número do pedido da loja e o frete que eles cobraram (da Reserva INK, só os pedidos com Processamento = Processado). Aceita .xlsx, .csv e .ofx. O Pharol acha o pedido nas duas lojas e coloca o frete no mês do pedido.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="forn">Fornecedor</label>
        <select id="forn" value={fornecedor} onChange={(e) => setFornecedor(e.target.value)} className={sel}>
          {["Reserva INK", "3Print", "Cramos", "Youdraw", "Skinbag", "Outros"].map((f) => <option key={f}>{f}</option>)}
        </select>
        <input type="file" accept=".xlsx,.csv,.txt,.ofx" onChange={(e) => abrir(e.target.files?.[0])} className="text-sm" />
        <button type="button" onClick={apagarMes} className="ml-auto rounded-lg px-2 py-1 text-[13px] font-semibold text-ruim hover:bg-[#FBECEA]">Apagar planilha deste mês</button>
      </div>

      {tab && (
        <div className="mt-4 rounded-xl border border-line p-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {([["Nº do pedido", cPedido, setCPedido], [menosProduto ? "Custo total (produto + frete)" : "Valor do frete", cValor, setCValor], ["Data (opcional)", cData, setCData]] as const).map(([t, v, setV]) => (
              <label key={t} className="flex flex-col gap-1 text-[13px] font-semibold">
                {t}
                <select value={v} onChange={(e) => setV(Number(e.target.value))} className={sel}>
                  <option value={-1}>—</option>
                  {tab.cabecalho.map((c, i) => <option key={i} value={i}>{c}</option>)}
                </select>
              </label>
            ))}
          </div>
          <label className="mt-3 flex items-start gap-2 text-[13px]">
            <input type="checkbox" checked={menosProduto} onChange={(e) => setMenosProduto(e.target.checked)} className="mt-0.5" />
            <span>A coluna traz produto + frete (como a 3Print): o frete é esse valor menos o custo do produto da {fornecedor} no pedido, o mesmo do Pharol.</span>
          </label>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead><tr>{tab.cabecalho.map((c, i) => <th key={i} className={`border-b border-line px-2 py-1 text-left ${[cPedido, cValor, cData].includes(i) ? "bg-roxo-claro/50" : ""}`}>{c}</th>)}</tr></thead>
              <tbody>{tab.linhas.slice(0, 5).map((l, i) => <tr key={i}>{tab.cabecalho.map((_, j) => <td key={j} className="border-b border-line px-2 py-1">{l[j]}</td>)}</tr>)}</tbody>
            </table>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button type="button" disabled={!linhasLidas.length || enviando} onClick={importar} className="min-h-10 rounded-xl bg-ink px-4 text-sm font-semibold text-white disabled:opacity-50">
              {enviando ? "Importando…" : `Importar ${linhasLidas.length} pedidos (${menosProduto ? "custo total " : ""}${brl(linhasLidas.reduce((a, l) => a + l.valor, 0))})`}
            </button>
            <span className="text-xs text-muted">
              {tab.linhas.length} linhas no arquivo{foraProc ? `; ${foraProc} fora por não estarem com Processamento = Processado (pendentes, trocas, reembolsados)` : ""}
              {tab.linhas.length - foraProc !== linhasLidas.length ? "; linhas do mesmo pedido são somadas" : ""}.
            </span>
          </div>
        </div>
      )}
      {estado && <p role={estado.tipo === "erro" ? "alert" : "status"} className={`mb-0 mt-3 text-sm ${estado.tipo === "erro" ? "text-ruim" : estado.tipo === "ok" ? "text-bom" : "text-muted"}`}>{estado.texto}</p>}
    </Card>
  );
}
