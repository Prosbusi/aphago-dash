import { useEffect, useMemo, useState } from "react";
import { Card, Empty, ErrorBox, Loading } from "../../components/ui";
import { ddmm } from "../../lib/format";
import { supabase } from "../../lib/supabase";
import {
  NOME_SECAO, SECOES, acharColuna, chaveTexto, criarLancamento, lerArquivo, lerData, lerNumero, linhasManuais, mesData, nomeMes, somaMes,
  type Linha, type Loja, type Secao, type Tabela,
} from "../../lib/financeiro";
import { LOJAS } from "../../lib/store";
import { LancamentoDialog, Numero, brl, type Rascunho } from "./comum";
import { useFin } from "./Shell";

type Status = "pendente" | "lancado" | "automatico" | "ignorado";
type Mov = { id: number; conta: "conta" | "cartao"; dia: string; descricao: string; valor: number; status: Status; lancamento_id: string | null; nota: string | null; arquivo: string | null; store: Loja | null };
type Regra = { id: number; padrao: string; acao: "automatico" | "ignorar" | "lancar"; secao: Secao | null; descricao: string | null; store: Loja | null; fornecedor: string | null; canal: string | null; auto: boolean };

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/\s+/g, " ").trim();
// IOF fica fora das regras (o "IOF de Shopify" não é a Shopify); o texto mais longo vence ("GOOGLE CLOUD" antes de "GOOGLE")
const ehIof = (desc: string) => /^IOF\b/.test(norm(desc));
const regraDe = (m: { descricao: string }, regras: Regra[]) =>
  ehIof(m.descricao) ? undefined : [...regras].sort((a, b) => b.padrao.length - a.padrao.length).find((r) => norm(m.descricao).includes(norm(r.padrao)));
const NOME_STATUS: Record<Status, string> = { pendente: "Não lançados", lancado: "Lançados", automatico: "No automático", ignorado: "Ignorados" };

export function FinConciliacao() {
  const { mes, lancs, usd, loja, recarregar } = useFin();
  const [movs, setMovs] = useState<Mov[] | null>(null);
  const [regras, setRegras] = useState<Regra[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [aba, setAba] = useState<Status>("pendente");
  const [lancando, setLancando] = useState<{ mov: Mov; rascunho: Rascunho } | null>(null);
  const [tick, setTick] = useState(0);
  const recarregarMovs = () => setTick((t) => t + 1);

  // movimentos do mês + regras; já classifica o que dá (regra ou valor igual a um lançamento)
  useEffect(() => {
    let vivo = true;
    (async () => {
      const ini = mesData(mes);
      const fim = mesData(somaMes(mes, 1));
      const [a, b] = await Promise.all([
        supabase.from("fin_extrato").select("id,conta,dia,descricao,valor,status,lancamento_id,nota,arquivo,store").gte("dia", ini).lt("dia", fim).order("dia").order("id"),
        supabase.from("fin_regras").select("*").order("padrao"),
      ]);
      if (a.error) throw new Error(a.error.message);
      if (b.error) throw new Error(b.error.message);
      const ms = (a.data as Mov[]).map((m) => ({ ...m, valor: Number(m.valor) }));
      const rs = b.data as Regra[];
      // casamento automático
      const manuais = linhasManuais(lancs, mes, usd).filter((l) => l.lanc);
      const usados = new Set(ms.filter((m) => m.lancamento_id).map((m) => m.lancamento_id));
      const mudancas: { id: number; status: Status; lancamento_id?: string | null }[] = [];
      let criou = false;
      for (const m of ms) {
        if (m.status !== "pendente") continue;
        const r = regraDe(m, rs);
        if (r && r.acao !== "lancar") {
          m.status = r.acao === "automatico" ? "automatico" : "ignorado";
          mudancas.push({ id: m.id, status: m.status });
          continue;
        }
        const par = manuais.find((l) => !usados.has(l.lanc!.id) && Math.abs(l.valor - m.valor) < 0.01);
        if (par) {
          usados.add(par.lanc!.id);
          m.status = "lancado";
          m.lancamento_id = par.lanc!.id;
          mudancas.push({ id: m.id, status: "lancado", lancamento_id: par.lanc!.id });
          continue;
        }
        // regra que lança sozinha: vira lançamento na loja da regra ou, sem ela, na loja do arquivo
        if (r?.acao === "lancar" && r.auto && r.secao) {
          // reserva o movimento antes de lançar: duas cargas da tela ao mesmo tempo não lançam duas vezes
          const { data: pego } = await supabase.from("fin_extrato").update({ status: "lancado" }).eq("id", m.id).eq("status", "pendente").select("id");
          if (!pego?.length) continue;
          let id: string;
          try {
            id = await criarLancamento(m.dia.slice(0, 7), {
              store: r.store ?? m.store ?? "aphago", secao: r.secao, descricao: r.descricao ?? limparDescricao(m.descricao), valor: m.valor, moeda: "BRL",
              dia: Number(m.dia.slice(8, 10)), recorrente: false, nao_dedutivel: false, pagamento: m.conta, fornecedor: r.fornecedor, canal: r.canal,
              obs: `Extrato: ${m.descricao}`, origem: "extrato",
            });
          } catch (e) {
            await supabase.from("fin_extrato").update({ status: "pendente" }).eq("id", m.id);
            throw e;
          }
          m.status = "lancado";
          m.lancamento_id = id;
          mudancas.push({ id: m.id, status: "lancado", lancamento_id: id });
          criou = true;
        }
      }
      for (const c of mudancas) await supabase.from("fin_extrato").update({ status: c.status, lancamento_id: c.lancamento_id ?? null }).eq("id", c.id);
      if (criou) recarregar();
      if (!vivo) return;
      setMovs(ms);
      setRegras(rs);
    })().catch((e) => vivo && setErro(String(e.message ?? e)));
    return () => { vivo = false; };
  }, [mes, tick, lancs, usd]);

  const porStatus = (s: Status) => (movs ?? []).filter((m) => m.status === s);
  const pend = porStatus("pendente");
  const lancPorId = useMemo(() => new Map(linhasManuais(lancs, mes, usd).filter((l) => l.lanc).map((l) => [l.lanc!.id, l])), [lancs, mes, usd]);
  const ligados = new Set((movs ?? []).map((m) => m.lancamento_id).filter(Boolean));
  const semExtrato = [...lancPorId.values()].filter((l) => !ligados.has(l.lanc!.id) && (l.pagamento === "conta" || l.pagamento === "cartao"));

  async function mudar(m: Mov, status: Status) {
    const { error } = await supabase.from("fin_extrato").update({ status, lancamento_id: status === "lancado" ? m.lancamento_id : null }).eq("id", m.id);
    if (error) setErro(error.message);
    recarregarMovs();
  }

  function abrirLancar(m: Mov) {
    const r = regraDe(m, regras);
    const lojaPadrao: Loja = r?.store ?? m.store ?? (loja === "total" ? "aphago" : loja);
    setLancando({
      mov: m,
      rascunho: {
        mes: m.dia.slice(0, 7), store: lojaPadrao, secao: r?.secao ?? palpiteSecao(m.descricao), descricao: r?.descricao ?? limparDescricao(m.descricao), valor: m.valor,
        dia: Number(m.dia.slice(8, 10)), pagamento: m.conta, fornecedor: r?.fornecedor ?? null, canal: r?.canal ?? null, obs: `Extrato: ${m.descricao}`,
      },
    });
  }

  async function novaRegra(m: Mov) {
    const sugestao = limparDescricao(m.descricao).split(" ").slice(0, 2).join(" ");
    const padrao = window.prompt("Texto que identifica esse gasto no extrato (vale para os próximos):", sugestao);
    if (!padrao?.trim()) return;
    const acao = window.confirm("OK = ignorar sempre (não é gasto da loja)\nCancelar = já entra automático no Pharol (anúncio, custo de produto…)") ? "ignorar" : "automatico";
    const { error } = await supabase.from("fin_regras").insert({ padrao: padrao.trim(), acao });
    if (error) { setErro(error.message); return; }
    recarregarMovs();
  }

  return (
    <>
      <Importar mes={mes} onImportado={recarregarMovs} />
      {erro && <ErrorBox message={erro} />}
      {!movs ? <Loading /> : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Numero nome="Não lançados" valor={pend.reduce((a, m) => a + m.valor, 0)} tom={pend.length ? "ruim" : "bom"} dica={`${pend.length} movimentos para resolver`} />
            <Numero nome="Já lançados" valor={porStatus("lancado").reduce((a, m) => a + m.valor, 0)} dica={`${porStatus("lancado").length} movimentos`} />
            <Numero nome="No automático" valor={porStatus("automatico").reduce((a, m) => a + m.valor, 0)} dica="Anúncios, produto… já contados" />
            <Numero nome="Ignorados" valor={porStatus("ignorado").reduce((a, m) => a + m.valor, 0)} dica="Fora do financeiro da loja" />
          </div>

          <Card title={`Movimentos de ${nomeMes(mes)}`}>
            <div role="tablist" aria-label="Situação" className="mt-3 flex w-fit flex-wrap gap-1 rounded-[10px] border border-line bg-white p-1">
              {(Object.keys(NOME_STATUS) as Status[]).map((s) => (
                <button key={s} type="button" role="tab" aria-selected={aba === s} onClick={() => setAba(s)}
                  className={`min-h-9 rounded-[7px] px-3.5 text-[13px] font-semibold ${aba === s ? "bg-ink text-white" : "text-body hover:bg-soft"}`}>
                  {NOME_STATUS[s]} ({porStatus(s).length})
                </button>
              ))}
            </div>
            {!porStatus(aba).length ? (
              <Empty>{movs.length ? (aba === "pendente" ? "Tudo conferido neste mês. 🎉" : "Nada aqui.") : "Nenhum extrato importado com movimentos neste mês. Suba o extrato da conta ou a fatura do cartão acima."}</Empty>
            ) : (
              <ul className="m-0 mt-3 list-none divide-y divide-line p-0">
                {porStatus(aba).map((m) => {
                  const r = regraDe(m, regras);
                  const lig = m.lancamento_id ? lancPorId.get(m.lancamento_id) : null;
                  return (
                    <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5 text-sm">
                      <span className="w-12 shrink-0 text-muted">{ddmm(m.dia)}</span>
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold">{m.descricao}</div>
                        <div className="text-xs text-muted">
                          {m.conta === "cartao" ? "Cartão" : "Conta"}
                          {m.store && ` · ${LOJAS.find((l) => l.id === m.store)?.nome ?? m.store}`}
                          {r && ` · regra "${r.padrao}"${r.acao === "lancar" && r.secao ? ` → ${NOME_SECAO[r.secao]}` : ""}`}
                          {lig && ` · ${lig.descricao} (${NOME_SECAO[lig.secao]})`}
                        </div>
                      </div>
                      <span className="w-28 shrink-0 text-right font-bold">{brl(m.valor)}</span>
                      <div className="flex shrink-0 flex-wrap gap-1">
                        {aba === "pendente" ? (
                          <>
                            <button type="button" onClick={() => abrirLancar(m)} className="rounded-lg bg-ink px-2.5 py-1 text-xs font-semibold text-white">Lançar</button>
                            <button type="button" onClick={() => mudar(m, "automatico")} title="Já entra sozinho (anúncio, produto…)" className="rounded-lg border border-line px-2.5 py-1 text-xs font-semibold">Automático</button>
                            <button type="button" onClick={() => mudar(m, "ignorado")} className="rounded-lg border border-line px-2.5 py-1 text-xs font-semibold">Ignorar</button>
                            <button type="button" onClick={() => novaRegra(m)} className="rounded-lg px-2 py-1 text-xs font-semibold text-roxo-texto hover:bg-soft">Criar regra</button>
                          </>
                        ) : (
                          <button type="button" onClick={() => mudar(m, "pendente")} className="rounded-lg px-2 py-1 text-xs font-semibold text-roxo-texto hover:bg-soft">Desfazer</button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          {movs.length > 0 && semExtrato.length > 0 && (
            <Card title="Lançados no Pharol que não apareceram no extrato" extra={brl(semExtrato.reduce((a, l) => a + l.valor, 0))}>
              <p className="mb-2 mt-1 text-sm text-muted">Lançamentos do mês pagos em conta ou cartão sem movimento com o mesmo valor nos extratos importados. Pode ser pagamento em outra conta, valor diferente ou algo que não foi pago.</p>
              <ul className="m-0 list-none divide-y divide-line p-0">
                {semExtrato.map((l: Linha) => (
                  <li key={l.chave} className="flex items-center gap-3 py-2 text-sm">
                    <span className="min-w-0 flex-1"><span className="font-semibold">{l.descricao}</span> <span className="text-xs text-muted">· {NOME_SECAO[l.secao]} · {l.pagamento === "cartao" ? "cartão" : "conta"}</span></span>
                    <span className="font-bold">{brl(l.valor)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Regras regras={regras} onMudou={recarregarMovs} />
        </>
      )}

      {lancando && (
        <LancamentoDialog
          rascunho={lancando.rascunho}
          onFechar={() => setLancando(null)}
          onSalvo={async (id) => {
            if (id) await supabase.from("fin_extrato").update({ status: "lancado", lancamento_id: id }).eq("id", lancando.mov.id);
            setLancando(null);
            recarregar();
            recarregarMovs();
          }}
        />
      )}
    </>
  );
}

function limparDescricao(s: string) {
  return s.replace(/\s+/g, " ").replace(/\b(COMPRA|PAGAMENTO|PAG|PIX|ENVIADO|TRANSF(ERENCIA)?|DEBITO|CARTAO|PARC(ELA)?\s*\d+\/\d+)\b/gi, "").replace(/\s+/g, " ").trim() || s.trim();
}

function palpiteSecao(desc: string): Secao {
  const d = norm(desc);
  if (/SHOPIFY|KLAVIYO|CANVA|GOOGLE ?WORKSPACE|APPLE|ADOBE|OPENAI|CHATGPT|NOTION|LOVABLE|CLAUDE|ANTHROPIC|VERCEL|SUPABASE|GITHUB/.test(d)) return "apps_shopify";
  if (/FACEBK|FACEBOOK|META|GOOGLE ?ADS|TIKTOK|PINTEREST/.test(d)) return "marketing";
  if (/FRENET|CORREIOS|JADLOG|MANDAE|MELHOR ?ENVIO/.test(d)) return "frete";
  if (/\bDAS\b|SIMPLES NAC|DARF|IMPOSTO|ICMS|\bISS\b|INSS/.test(d)) return "impostos";
  if (/APPMAX|PAGARME|MERCADO ?PAGO|STRIPE|PAYPAL/.test(d)) return "gateways";
  return "gastos_extras";
}

function Regras({ regras, onMudou }: { regras: Regra[]; onMudou: () => void }) {
  const [padrao, setPadrao] = useState("");
  const [acao, setAcao] = useState<Regra["acao"]>("lancar");
  const [secao, setSecao] = useState<Secao>("apps_shopify");
  const [descricao, setDescricao] = useState("");
  const [store, setStore] = useState<Loja | "">("");
  const [auto, setAuto] = useState(true);
  const sel = "min-h-9 rounded-lg border border-line bg-white px-2 text-sm";

  async function salvar() {
    if (padrao.trim().length < 2) return;
    await supabase.from("fin_regras").insert({ padrao: padrao.trim(), acao, secao: acao === "lancar" ? secao : null, descricao: descricao.trim() || null, store: store || null, auto: acao === "lancar" && auto });
    setPadrao(""); setDescricao("");
    onMudou();
  }
  async function apagar(r: Regra) {
    if (!window.confirm(`Apagar a regra "${r.padrao}"?`)) return;
    await supabase.from("fin_regras").delete().eq("id", r.id);
    onMudou();
  }

  return (
    <details className="rounded-[18px] border border-line bg-white px-6 py-4">
      <summary className="cursor-pointer text-[15px] font-bold">Regras do extrato ({regras.length})</summary>
      <p className="mb-3 mt-2 text-sm text-muted">
        Quando a descrição do movimento contém o texto, a regra decide: <strong>automático</strong> (já contado pelo Pharol, como Meta e Reserva INK), <strong>ignorar</strong> (não é gasto da loja) ou <strong>lançar</strong> (com "lança sozinho", vira lançamento assim que o extrato é importado; sem, só sugere a seção e a descrição quando você clica em Lançar).
      </p>
      <ul className="m-0 list-none divide-y divide-line p-0">
        {regras.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
            <code className="rounded bg-soft px-1.5 py-0.5 text-[12.5px]">{r.padrao}</code>
            <span className="text-muted">→ {r.acao === "automatico" ? "automático" : r.acao === "ignorar" ? "ignorar" : `${r.auto ? "lança sozinho" : "lançar"} em ${r.secao ? NOME_SECAO[r.secao] : "—"}`}{r.descricao ? ` · ${r.descricao}` : ""}{r.store ? ` · ${LOJAS.find((l) => l.id === r.store)?.nome ?? r.store}` : ""}{r.fornecedor ? ` · ${r.fornecedor}` : ""}</span>
            <button type="button" onClick={() => apagar(r)} className="ml-auto rounded-lg px-2 py-1 text-xs font-semibold text-ruim hover:bg-[#FBECEA]">Apagar</button>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <input value={padrao} onChange={(e) => setPadrao(e.target.value)} placeholder="Texto no extrato (ex.: KLAVIYO)" aria-label="Texto no extrato" className={`${sel} min-w-[200px]`} />
        <select value={acao} onChange={(e) => setAcao(e.target.value as Regra["acao"])} className={sel} aria-label="Ação">
          <option value="lancar">Lançar em…</option>
          <option value="automatico">Automático</option>
          <option value="ignorar">Ignorar</option>
        </select>
        {acao === "lancar" && (
          <>
            <select value={secao} onChange={(e) => setSecao(e.target.value as Secao)} className={sel} aria-label="Seção">
              {SECOES.map((s) => <option key={s} value={s}>{NOME_SECAO[s]}</option>)}
            </select>
            <select value={store} onChange={(e) => setStore(e.target.value as Loja | "")} className={sel} aria-label="Loja">
              <option value="">Loja do arquivo</option>
              {LOJAS.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}
            </select>
            <input value={descricao} onChange={(e) => setDescricao(e.target.value)} placeholder="Descrição no lançamento" aria-label="Descrição" className={sel} />
            <label className="flex min-h-9 items-center gap-1.5 text-sm"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Lança sozinho</label>
          </>
        )}
        <button type="button" onClick={salvar} className="min-h-9 rounded-lg bg-ink px-3 text-sm font-semibold text-white">Adicionar regra</button>
      </div>
    </details>
  );
}

function Importar({ mes, onImportado }: { mes: string; onImportado: () => void }) {
  const [conta, setConta] = useState<"conta" | "cartao">("conta");
  const [lojaArq, setLojaArq] = useState<Loja>("aphago");
  const [arquivo, setArquivo] = useState("");
  const [tab, setTab] = useState<Tabela | null>(null);
  const [ofx, setOfx] = useState(false);
  const [cData, setCData] = useState(-1);
  const [cDesc, setCDesc] = useState(-1);
  const [cValor, setCValor] = useState(-1);
  const [saidaNegativa, setSaidaNegativa] = useState(true);
  const [estado, setEstado] = useState<{ tipo: "ok" | "erro"; texto: string } | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function abrir(f: File | undefined) {
    setEstado(null);
    setTab(null);
    if (!f) return;
    try {
      const t = await lerArquivo(f);
      const ehOfx = f.name.toLowerCase().endsWith(".ofx") || t.cabecalho.join("|") === "Data|Descrição|Valor|Id";
      setOfx(ehOfx);
      setArquivo(f.name);
      setTab(t);
      setCData(acharColuna(t.cabecalho, [/^data/, /date/, /^dia/]));
      setCDesc(acharColuna(t.cabecalho, [/descri/, /hist/, /estabelec/, /title/, /lancamento/, /memo/, /detalhe/]));
      setCValor(acharColuna(t.cabecalho, [/^valor/, /amount/, /valor/, /debito/, /saida/]));
      // fatura de cartão em CSV costuma trazer compras positivas; extrato de conta e OFX, saídas negativas
      setSaidaNegativa(ehOfx || conta === "conta");
    } catch (e) {
      setEstado({ tipo: "erro", texto: e instanceof Error ? e.message : String(e) });
    }
  }

  const ano = Number(mes.slice(0, 4));
  const lidos = useMemo(() => {
    if (!tab || cData < 0 || cDesc < 0 || cValor < 0) return [];
    const out: { dia: string; descricao: string; valor: number }[] = [];
    // IOF devolvido: a fatura do Nubank traz "IOF de X" e, no mesmo dia, "IOF de volta de X" negativo; os dois se anulam
    const devolvidos = new Map<string, number>();
    for (const l of tab.linhas) {
      const d = (l[cDesc] ?? "").trim();
      const v = lerNumero(l[cValor]);
      if (v == null || !/^IOF DE VOLTA/.test(norm(d))) continue;
      const k = `${lerData(l[cData], ano)}|${Math.abs(v).toFixed(2)}`;
      devolvidos.set(k, (devolvidos.get(k) ?? 0) + 1);
    }
    for (const l of tab.linhas) {
      const dia = lerData(l[cData], ano);
      const v = lerNumero(l[cValor]);
      const descricao = (l[cDesc] ?? "").trim();
      if (!dia || v == null || !descricao || v === 0) continue;
      const saida = saidaNegativa ? v < 0 : v > 0;
      if (!saida) continue; // entradas (vendas, estornos, pagamento da fatura) não entram
      if (ehIof(descricao)) {
        const k = `${dia}|${Math.abs(v).toFixed(2)}`;
        const n = devolvidos.get(k) ?? 0;
        if (n > 0) { devolvidos.set(k, n - 1); continue; }
      }
      out.push({ dia, descricao, valor: Math.abs(v) });
    }
    return out;
  }, [tab, cData, cDesc, cValor, saidaNegativa, ano]);

  async function importar() {
    setEnviando(true);
    try {
      const vistos = new Map<string, number>();
      const rows = lidos.map((l) => {
        const base = `${conta}|${l.dia}|${norm(l.descricao)}|${l.valor.toFixed(2)}`;
        const n = (vistos.get(base) ?? 0) + 1;
        vistos.set(base, n);
        return { conta, dia: l.dia, descricao: l.descricao, valor: Math.round(l.valor * 100) / 100, chave: chaveTexto(`${base}|${n}`), arquivo, store: lojaArq };
      });
      let novos = 0;
      for (let i = 0; i < rows.length; i += 500) {
        const { data, error } = await supabase.from("fin_extrato").upsert(rows.slice(i, i + 500), { onConflict: "chave", ignoreDuplicates: true }).select("id");
        if (error) throw new Error(error.message);
        novos += data?.length ?? 0;
      }
      const meses = [...new Set(rows.map((r) => r.dia.slice(0, 7)))].sort();
      setEstado({ tipo: "ok", texto: `${novos} movimentos novos (${rows.length - novos} já estavam importados). Meses no arquivo: ${meses.map(nomeMes).join(", ")}.` });
      setTab(null);
      onImportado();
    } catch (e) {
      setEstado({ tipo: "erro", texto: e instanceof Error ? e.message : String(e) });
    } finally {
      setEnviando(false);
    }
  }

  const sel = "min-h-9 rounded-lg border border-line bg-white px-2 text-sm";
  return (
    <Card title="Importar extrato ou fatura">
      <p className="mb-3 mt-1 text-sm text-muted">
        Suba o extrato da conta ou a fatura do cartão (.ofx, .csv ou .xlsx). O Pharol guarda só as saídas, marca o que já foi lançado (mesmo valor no mês), o que já entra no automático
        (Meta, Google, Reserva INK…) e mostra o que falta lançar. Importar o mesmo arquivo de novo não duplica.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Origem" className="flex gap-1 rounded-[10px] border border-line bg-white p-1">
          {([["conta", "Conta corrente"], ["cartao", "Cartão de crédito"]] as const).map(([k, t]) => (
            <button key={k} type="button" aria-pressed={conta === k} onClick={() => { setConta(k); if (!ofx) setSaidaNegativa(k === "conta"); }}
              className={`min-h-8 rounded-[7px] px-3 text-[13px] font-semibold ${conta === k ? "bg-ink text-white" : "text-body hover:bg-soft"}`}>{t}</button>
          ))}
        </div>
        <select value={lojaArq} onChange={(e) => setLojaArq(e.target.value as Loja)} className={sel} aria-label="Loja dos gastos deste arquivo">
          {LOJAS.map((l) => <option key={l.id} value={l.id}>Gastos da {l.nome}</option>)}
        </select>
        <input type="file" accept=".ofx,.csv,.txt,.xlsx" onChange={(e) => abrir(e.target.files?.[0])} className="text-sm" />
      </div>
      {tab && (
        <div className="mt-4 rounded-xl border border-line p-3">
          {!ofx && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
              {([["Data", cData, setCData], ["Descrição", cDesc, setCDesc], ["Valor", cValor, setCValor]] as const).map(([t, v, setV]) => (
                <label key={t} className="flex flex-col gap-1 text-[13px] font-semibold">
                  {t}
                  <select value={v} onChange={(e) => setV(Number(e.target.value))} className={sel}>
                    <option value={-1}>—</option>
                    {tab.cabecalho.map((c, i) => <option key={i} value={i}>{c}</option>)}
                  </select>
                </label>
              ))}
              <label className="flex flex-col gap-1 text-[13px] font-semibold">
                Gastos aparecem
                <select value={saidaNegativa ? "neg" : "pos"} onChange={(e) => setSaidaNegativa(e.target.value === "neg")} className={sel}>
                  <option value="neg">negativos (−)</option>
                  <option value="pos">positivos (+)</option>
                </select>
              </label>
            </div>
          )}
          <ul className="m-0 mt-3 list-none p-0 text-xs">
            {lidos.slice(0, 6).map((l, i) => (
              <li key={i} className="flex gap-3 border-b border-line py-1"><span className="w-20">{l.dia.split("-").reverse().join("/")}</span><span className="flex-1 truncate">{l.descricao}</span><span className="font-semibold">{brl(l.valor)}</span></li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button type="button" disabled={!lidos.length || enviando} onClick={importar} className="min-h-10 rounded-xl bg-ink px-4 text-sm font-semibold text-white disabled:opacity-50">
              {enviando ? "Importando…" : `Importar ${lidos.length} saídas (${brl(lidos.reduce((a, l) => a + l.valor, 0))})`}
            </button>
            <span className="text-xs text-muted">{tab.linhas.length} linhas no arquivo; entradas ficam de fora.</span>
          </div>
        </div>
      )}
      {estado && <p role={estado.tipo === "erro" ? "alert" : "status"} className={`mb-0 mt-3 text-sm ${estado.tipo === "erro" ? "text-ruim" : "text-bom"}`}>{estado.texto}</p>}
    </Card>
  );
}
