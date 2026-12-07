import { useState, type FormEvent, type ReactNode } from "react";
import { money2 } from "../../lib/format";
import {
  CANAIS, FORNECEDORES, NOME_PAGAMENTO, NOME_SECAO, SECOES, criarLancamento, editarLancamento, excluirLancamento, lerNumero, nomeMes,
  pagamentoPadrao, type Alcance, type Linha, type Loja, type Pagamento, type Secao,
} from "../../lib/financeiro";
import { LOJAS, nomeLoja } from "../../lib/store";
import { useFin } from "./Shell";

export const brl = (n: number) => money2(n);

const COR_PAG: Record<Pagamento, string> = {
  cartao: "border-[#CDBFF5] bg-[#F1ECFE] text-[#5B3FC4]",
  conta: "border-[#BFDCF0] bg-[#EAF4FB] text-[#1F5F8B]",
  sem: "border-line bg-soft text-muted",
};
const CURTO_PAG: Record<Pagamento, string> = { cartao: "Cartão", conta: "Conta", sem: "Sem cat." };

export function BadgePagamento({ p }: { p: Pagamento }) {
  return (
    <span title={NOME_PAGAMENTO[p]} className={`inline-flex shrink-0 items-center rounded-full border px-1.5 py-px text-[10.5px] font-bold ${COR_PAG[p]}`}>
      {CURTO_PAG[p]}
    </span>
  );
}

export function BadgeLoja({ store }: { store: Loja }) {
  const cor = LOJAS.find((l) => l.id === store)?.cor ?? "#888";
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-muted">
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full" style={{ background: cor }} />
      {nomeLoja(store)}
    </span>
  );
}

export function Acordeao({ titulo, sub, total, children, aberto = false }: { titulo: string; sub?: string; total: number; children: ReactNode; aberto?: boolean }) {
  return (
    <details open={aberto} className="group overflow-hidden rounded-[18px] border border-line bg-white">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-3.5 hover:bg-ground">
        <div className="flex min-w-0 items-center gap-3">
          <span aria-hidden="true" className="text-muted transition-transform group-open:rotate-90">›</span>
          <div className="min-w-0">
            <div className="truncate text-[15px] font-bold">{titulo}</div>
            {sub && <div className="text-xs text-muted">{sub}</div>}
          </div>
        </div>
        <div className={`shrink-0 text-[15px] font-extrabold ${total < 0 ? "text-bom" : ""}`}>{brl(total)}</div>
      </summary>
      <div className="border-t border-line">{children}</div>
    </details>
  );
}

/** Tabela de linhas de uma seção, com editar e excluir nos lançamentos. */
export function TabelaLinhas({ linhas, onEditar, mostrarLoja }: { linhas: Linha[]; onEditar: (l: Linha) => void; mostrarLoja: boolean }) {
  if (!linhas.length) return <p className="m-0 px-5 py-4 text-sm text-muted">Nada lançado nesta seção.</p>;
  return (
    <ul className="m-0 list-none divide-y divide-line p-0">
      {linhas.map((l) => (
        <li key={l.chave} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5 text-sm">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold">{l.descricao}</span>
              {l.auto && <span className="rounded-full bg-roxo-claro/60 px-1.5 py-px text-[10.5px] font-bold text-roxo-texto">automático</span>}
              {l.lanc?.recorrente && <span className="rounded-full bg-[#FFF3C4] px-1.5 py-px text-[10.5px] font-bold text-[#7A5B00]">recorrente{l.eco ? ` desde ${nomeMes(l.lanc.mes)}` : ""}</span>}
              {l.excecao && <span className="rounded-full bg-[#FFF3C4] px-1.5 py-px text-[10.5px] font-bold text-[#7A5B00]">ajuste só deste mês</span>}
              {l.naoDedutivel && <span className="rounded-full bg-soft px-1.5 py-px text-[10.5px] font-bold text-muted">não dedutível</span>}
              {l.lanc?.origem === "extrato" && <span className="rounded-full bg-soft px-1.5 py-px text-[10.5px] font-bold text-muted">do extrato</span>}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
              {mostrarLoja && <BadgeLoja store={l.store} />}
              {l.dia ? <span>dia {l.dia}</span> : null}
              {l.fornecedor && <span>{l.fornecedor}</span>}
              {l.moeda === "USD" && <span>US$ {l.valorOriginal?.toFixed(2).replace(".", ",")}</span>}
              {l.obs && <span className="max-w-[60ch] truncate" title={l.obs}>{l.obs}</span>}
            </div>
          </div>
          <BadgePagamento p={l.pagamento} />
          <span className={`w-28 shrink-0 text-right font-bold ${l.valor < 0 ? "text-bom" : ""}`}>{brl(l.valor)}</span>
          <span className="w-16 shrink-0 text-right">
            {l.lanc && (
              <button type="button" onClick={() => onEditar(l)} className="rounded-lg px-2 py-1 text-xs font-semibold text-roxo-texto hover:bg-soft">
                Editar
              </button>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

export type Rascunho = Partial<{
  store: Loja; secao: Secao; descricao: string; valor: number; moeda: "BRL" | "USD"; dia: number | null; recorrente: boolean;
  nao_dedutivel: boolean; pagamento: Pagamento | null; fornecedor: string | null; canal: string | null; obs: string | null; mes: string;
}>;

const campo = "min-h-10 w-full rounded-xl border border-line bg-white px-3 text-sm";
const rotulo = "text-[13px] font-semibold";

/**
 * Lançar / editar. `linha` = edição; `rascunho` = novo com campos preenchidos.
 * onSalvo recebe o id criado (para ligar a linha do extrato).
 */
export function LancamentoDialog({ linha, rascunho, onFechar, onSalvo }: { linha?: Linha; rascunho?: Rascunho; onFechar: () => void; onSalvo: (id?: string) => void }) {
  const { mes, loja, recarregar } = useFin();
  const l = linha?.lanc;
  const base: Rascunho = l
    ? { store: l.store, secao: l.secao, descricao: l.descricao, valor: l.valor, moeda: l.moeda, dia: l.dia, recorrente: l.recorrente, nao_dedutivel: l.nao_dedutivel, pagamento: l.pagamento, fornecedor: l.fornecedor, canal: l.canal, obs: l.obs }
    : { store: loja === "total" ? "aphago" : loja, secao: "gastos_extras", moeda: "BRL", recorrente: false, nao_dedutivel: false, ...rascunho };
  const [f, setF] = useState<Rascunho>(base);
  const [valorTxt, setValorTxt] = useState(base.valor != null ? String(base.valor).replace(".", ",") : "");
  const [alcance, setAlcance] = useState<Alcance>("daqui");
  const [varios, setVarios] = useState(false);
  const [lote, setLote] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const mesLanc = rascunho?.mes ?? mes;
  const set = <K extends keyof Rascunho>(k: K, v: Rascunho[K]) => setF((x) => ({ ...x, [k]: v }));
  const pagPadrao = pagamentoPadrao(f.secao ?? "gastos_extras", f.descricao ?? "", f.fornecedor);

  const campos = (descricao: string, valor: number) => ({
    store: f.store!, secao: f.secao!, descricao: descricao.trim(), valor, moeda: f.moeda ?? "BRL", dia: f.dia ?? null,
    recorrente: !!f.recorrente, nao_dedutivel: !!f.nao_dedutivel, pagamento: f.pagamento ?? null,
    fornecedor: f.secao === "produtos" || f.secao === "frete" ? f.fornecedor ?? null : null,
    canal: f.secao === "marketing" ? f.canal ?? null : null, obs: f.obs?.trim() || null,
    origem: rascunho?.mes ? ("extrato" as const) : ("manual" as const),
  });

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setErro(null);
    setSalvando(true);
    try {
      if (varios && !linha) {
        const itens = lote.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).map((x) => {
          const m = x.match(/^(.*?)[\s;\t]+(-?R?\$?\s*[\d.,]+)\s*$/);
          return m ? { d: m[1].replace(/[;\t]+$/, ""), v: lerNumero(m[2]) } : { d: x, v: null };
        });
        const ruins = itens.filter((i) => i.v == null || !i.d);
        if (ruins.length) throw new Error(`Não entendi: ${ruins.map((r) => r.d).join(", ")}. Use "descrição valor" por linha.`);
        for (const i of itens) await criarLancamento(mesLanc, campos(i.d, i.v!));
        recarregar();
        onSalvo();
        return;
      }
      const v = lerNumero(valorTxt);
      if (v == null) throw new Error("Informe o valor.");
      if (!f.descricao?.trim()) throw new Error("Informe a descrição.");
      if (linha) await editarLancamento(linha, mes, campos(f.descricao, v), alcance);
      const id = linha ? undefined : await criarLancamento(mesLanc, campos(f.descricao, v));
      recarregar();
      onSalvo(id);
    } catch (err) {
      setErro(err instanceof Error ? err.message : String(err));
    } finally {
      setSalvando(false);
    }
  }

  async function excluir() {
    if (!linha) return;
    const texto = l?.recorrente
      ? alcance === "mes" ? "Tirar este recorrente só deste mês?" : alcance === "daqui" ? "Encerrar este recorrente a partir deste mês? Os meses anteriores ficam." : "Apagar este recorrente de todos os meses?"
      : "Excluir este lançamento?";
    if (!window.confirm(texto)) return;
    setSalvando(true);
    try {
      await excluirLancamento(linha, mes, alcance);
      recarregar();
      onSalvo();
    } catch (err) {
      setErro(err instanceof Error ? err.message : String(err));
      setSalvando(false);
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="lanc-titulo" className="fixed inset-0 z-50 flex items-end justify-center bg-ink/40 p-0 sm:items-center sm:p-4" onClick={onFechar}>
      <form onSubmit={salvar} onClick={(e) => e.stopPropagation()} className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-[24px] bg-white p-6 sm:rounded-[24px]">
        <div className="flex items-start justify-between gap-3">
          <h2 id="lanc-titulo" className="m-0 text-xl font-extrabold">{linha ? "Editar lançamento" : "Novo lançamento"}</h2>
          <button type="button" onClick={onFechar} aria-label="Fechar" className="rounded-lg px-2 py-1 text-muted hover:bg-soft">✕</button>
        </div>
        <p className="mb-4 mt-1 text-sm text-muted">Mês: {nomeMes(linha ? mes : mesLanc)}</p>

        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className={rotulo}>Loja</span>
            <select className={campo} value={f.store} onChange={(e) => set("store", e.target.value as Loja)}>
              {LOJAS.map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className={rotulo}>Seção</span>
            <select className={campo} value={f.secao} onChange={(e) => set("secao", e.target.value as Secao)}>
              {SECOES.map((s) => <option key={s} value={s}>{NOME_SECAO[s]}</option>)}
            </select>
          </label>
        </div>

        {!linha && (
          <label className="mt-3 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={varios} onChange={(e) => setVarios(e.target.checked)} />
            Lançar vários de uma vez
          </label>
        )}

        {varios && !linha ? (
          <label className="mt-3 flex flex-col gap-1">
            <span className={rotulo}>Um por linha: descrição e valor</span>
            <textarea value={lote} onChange={(e) => setLote(e.target.value)} rows={7} className={`${campo} py-2 font-mono text-[13px]`} placeholder={"Klaviyo 150,00\nCanva 34,90\nContador 800"} />
          </label>
        ) : (
          <>
            <label className="mt-3 flex flex-col gap-1">
              <span className={rotulo}>Descrição</span>
              <input className={campo} value={f.descricao ?? ""} onChange={(e) => set("descricao", e.target.value)} maxLength={200} required />
            </label>
            <div className="mt-3 grid grid-cols-[1fr_auto_auto] gap-3">
              <label className="flex flex-col gap-1">
                <span className={rotulo}>Valor</span>
                <input className={campo} inputMode="decimal" value={valorTxt} onChange={(e) => setValorTxt(e.target.value)} placeholder="0,00" required />
              </label>
              <label className="flex flex-col gap-1">
                <span className={rotulo}>Moeda</span>
                <select className={campo} value={f.moeda} onChange={(e) => set("moeda", e.target.value as "BRL" | "USD")}>
                  <option value="BRL">R$</option>
                  <option value="USD">US$</option>
                </select>
              </label>
              <label className="flex w-20 flex-col gap-1">
                <span className={rotulo}>Dia</span>
                <input className={campo} type="number" min={1} max={31} value={f.dia ?? ""} onChange={(e) => set("dia", e.target.value ? Number(e.target.value) : null)} />
              </label>
            </div>
          </>
        )}

        <div className="mt-3 grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className={rotulo}>Pagamento</span>
            <select className={campo} value={f.pagamento ?? ""} onChange={(e) => set("pagamento", (e.target.value || null) as Pagamento | null)}>
              <option value="">Automático ({NOME_PAGAMENTO[pagPadrao]})</option>
              <option value="cartao">Cartão de crédito</option>
              <option value="conta">Conta corrente</option>
              <option value="sem">Sem categoria</option>
            </select>
          </label>
          {(f.secao === "produtos" || f.secao === "frete") && (
            <label className="flex flex-col gap-1">
              <span className={rotulo}>Fornecedor</span>
              <select className={campo} value={f.fornecedor ?? ""} onChange={(e) => set("fornecedor", e.target.value || null)}>
                <option value="">—</option>
                {FORNECEDORES.map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
            </label>
          )}
          {f.secao === "marketing" && (
            <label className="flex flex-col gap-1">
              <span className={rotulo}>Canal</span>
              <select className={campo} value={f.canal ?? ""} onChange={(e) => set("canal", e.target.value || null)}>
                <option value="">—</option>
                {CANAIS.filter((c) => c.id !== "imposto_meta").map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
              </select>
            </label>
          )}
        </div>

        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={!!f.recorrente} onChange={(e) => set("recorrente", e.target.checked)} disabled={!!linha?.excecao} />
            Recorrente (repete todo mês)
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={!!f.nao_dedutivel} onChange={(e) => set("nao_dedutivel", e.target.checked)} />
            Não dedutível
          </label>
        </div>

        <label className="mt-3 flex flex-col gap-1">
          <span className={rotulo}>Observação</span>
          <textarea className={`${campo} py-2`} rows={2} maxLength={500} value={f.obs ?? ""} onChange={(e) => set("obs", e.target.value)} />
        </label>

        {l?.recorrente && (
          <fieldset className="mt-4 rounded-xl border border-line p-3">
            <legend className="px-1 text-[13px] font-semibold">Este lançamento é recorrente. Aplicar a mudança em:</legend>
            {([["mes", "Só neste mês"], ["daqui", "Deste mês em diante"], ["todos", "Todos os meses"]] as [Alcance, string][]).map(([k, t]) => (
              <label key={k} className="mr-4 inline-flex items-center gap-1.5 text-sm">
                <input type="radio" name="alcance" checked={alcance === k} onChange={() => setAlcance(k)} /> {t}
              </label>
            ))}
          </fieldset>
        )}

        {erro && <p role="alert" className="mb-0 mt-3 text-sm text-ruim">{erro}</p>}

        <div className="mt-5 flex flex-wrap items-center gap-2">
          <button type="submit" disabled={salvando} className="min-h-11 rounded-xl bg-ink px-5 font-semibold text-white disabled:opacity-60">
            {salvando ? "Salvando…" : "Salvar"}
          </button>
          <button type="button" onClick={onFechar} className="min-h-11 rounded-xl border border-line px-4 font-semibold">Cancelar</button>
          {linha && (
            <button type="button" onClick={excluir} disabled={salvando} className="ml-auto min-h-11 rounded-xl px-3 font-semibold text-ruim hover:bg-[#FBECEA]">
              Excluir
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

/** Quadro de número grande, no estilo da tela Início. */
export function Numero({ nome, valor, dica, tom = "neutro" }: { nome: string; valor: number; dica?: string; tom?: "neutro" | "bom" | "ruim" | "destaque" }) {
  const cls = { neutro: "border-line bg-white", bom: "border-bom/60 bg-[#EAF5EF]", ruim: "border-ruim/50 bg-[#FBECEA]", destaque: "border-roxo/50 bg-roxo-claro/40" }[tom];
  return (
    <div className={`rounded-[16px] border-2 px-4 py-3.5 ${cls}`}>
      <div className={`text-[20px] font-extrabold leading-tight tracking-tight sm:text-[24px] ${valor < 0 && nome.startsWith("Lucro") ? "text-ruim" : ""}`}>{brl(valor)}</div>
      <div className="mt-1 text-[13px] font-semibold text-muted">{nome}</div>
      {dica && <div className="mt-0.5 text-[11.5px] text-muted">{dica}</div>}
    </div>
  );
}
