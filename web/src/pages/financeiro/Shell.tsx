import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { useDataVersion } from "../../lib/data";
import {
  carregarLancamentos, carregarResumo, cotacaoUsd, linhasAutomaticas, linhasManuais, mesAtual, nomeMesLongo, somaMes, totalizar,
  type Lancamento, type Linha, type Loja, type LojaOuTotal, type ResumoMes, type Totais,
} from "../../lib/financeiro";
import { LOJAS } from "../../lib/store";
import { supabase } from "../../lib/supabase";
import { ErrorBox, PageTitle } from "../../components/ui";

type Fin = {
  mes: string;
  setMes: (m: string) => void;
  loja: LojaOuTotal;
  setLoja: (l: LojaOuTotal) => void;
  lojas: Loja[]; // lojas da visão atual
  resumo: ResumoMes | null;
  lancs: Lancamento[]; // das duas lojas
  usd: number;
  setUsd: (n: number) => void;
  linhas: Linha[]; // manuais + automáticas das lojas da visão
  totais: Totais | null;
  carregando: boolean;
  erro: string | null;
  recarregar: () => void;
};
const Ctx = createContext<Fin | null>(null);
export const useFin = () => useContext(Ctx)!;

const CHAVE_MES = "pharol:fin:mes";
const CHAVE_LOJA = "pharol:fin:loja";
const CHAVE_USD = "pharol:fin:usd";
const ler = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const gravar = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* sem armazenamento */
  }
};

const ABAS = [
  { to: "/financeiro", nome: "Geral", end: true },
  { to: "/financeiro/fornecedor", nome: "Fornecedor" },
  { to: "/financeiro/canal", nome: "Canal" },
  { to: "/financeiro/frete", nome: "Frete" },
  { to: "/financeiro/demais", nome: "Demais gastos" },
  { to: "/financeiro/conciliacao", nome: "Conciliação" },
];

export function FinanceiroShell() {
  const v = useDataVersion();
  const [mes, setMesBruto] = useState(() => ler(CHAVE_MES) ?? mesAtual());
  const [loja, setLojaBruta] = useState<LojaOuTotal>(() => (ler(CHAVE_LOJA) as LojaOuTotal) || "total");
  const [usd, setUsdBruto] = useState(() => Number(ler(CHAVE_USD)) || 0);
  const [resumo, setResumo] = useState<ResumoMes | null>(null);
  const [lancs, setLancs] = useState<Lancamento[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [tick, setTick] = useState(0);

  const setMes = (m: string) => { setMesBruto(m); gravar(CHAVE_MES, m); };
  const setLoja = (l: LojaOuTotal) => { setLojaBruta(l); gravar(CHAVE_LOJA, l); };
  // a cotação também vai para o banco: o lucro do Início/Projeção converte os lançamentos em US$ com ela
  const setUsd = (n: number) => {
    setUsdBruto(n);
    gravar(CHAVE_USD, String(n));
    supabase.from("fin_config").upsert({ chave: "usd", valor: n, atualizado_em: new Date().toISOString() }).then(() => undefined);
  };
  const recarregar = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (usd > 0) return;
    cotacaoUsd().then((c) => c && setUsd(c));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let vivo = true;
    setCarregando(true);
    setErro(null);
    Promise.all([carregarResumo(mes), carregarLancamentos(mes, ["aphago", "abrasso"])])
      .then(([r, l]) => {
        if (!vivo) return;
        setResumo(r);
        setLancs(l);
      })
      .catch((e) => vivo && setErro(String(e.message ?? e)))
      .finally(() => vivo && setCarregando(false));
    return () => { vivo = false; };
  }, [mes, tick, v]);

  const lojas: Loja[] = loja === "total" ? ["aphago", "abrasso"] : [loja];

  const linhas = useMemo(() => {
    if (!resumo) return [];
    const manuais = linhasManuais(lancs, mes, usd).filter((l) => lojas.includes(l.store));
    const autos = resumo.lojas
      .filter((r) => lojas.includes(r.store))
      .flatMap((r) => linhasAutomaticas(r, resumo.lojas, mes, manuais.some((m) => m.store === r.store && m.secao === "gateways")));
    return [...autos, ...manuais];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumo, lancs, mes, usd, loja]);

  const totais = useMemo(() => (resumo ? totalizar(linhas, resumo.lojas.filter((r) => lojas.includes(r.store))) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [linhas, resumo, loja]);

  const valor: Fin = { mes, setMes, loja, setLoja, lojas, resumo, lancs, usd, setUsd, linhas, totais, carregando, erro, recarregar };

  return (
    <Ctx.Provider value={valor}>
      <PageTitle
        title="Financeiro"
        sub={`${nomeMesLongo(mes)} · ${loja === "total" ? "Aphago + Abrasso" : LOJAS.find((l) => l.id === loja)?.nome}`}
        right={
          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label="Loja" className="flex gap-1 rounded-[10px] border border-line bg-white p-1">
              {([...LOJAS.map((l) => ({ id: l.id as LojaOuTotal, nome: l.nome, cor: l.cor })), { id: "total" as LojaOuTotal, nome: "Total", cor: "#2E2449" }]).map((l) => (
                <button key={l.id} type="button" aria-pressed={loja === l.id} onClick={() => setLoja(l.id)}
                  className={`flex min-h-9 items-center gap-1.5 rounded-[7px] px-3 text-[13px] font-semibold ${loja === l.id ? "bg-ink text-white" : "text-body hover:bg-soft"}`}>
                  <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: l.cor }} />
                  {l.nome}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1 rounded-[10px] border border-line bg-white p-1">
              <button type="button" onClick={() => setMes(somaMes(mes, -1))} aria-label="Mês anterior" className="min-h-9 rounded-[7px] px-2.5 font-bold text-body hover:bg-soft">‹</button>
              <label className="sr-only" htmlFor="fin-mes">Mês</label>
              <input id="fin-mes" type="month" value={mes} onChange={(e) => e.target.value && setMes(e.target.value)} className="min-h-9 rounded-[7px] px-1.5 text-[13px] font-semibold" />
              <button type="button" onClick={() => setMes(somaMes(mes, 1))} aria-label="Próximo mês" className="min-h-9 rounded-[7px] px-2.5 font-bold text-body hover:bg-soft">›</button>
            </div>
          </div>
        }
      />
      <nav aria-label="Seções do financeiro" className="flex w-fit max-w-full flex-wrap gap-1 rounded-[10px] border border-line bg-white p-1">
        {ABAS.map((a) => (
          <NavLink key={a.to} to={a.to} end={a.end}
            className={({ isActive }) => `flex min-h-9 items-center rounded-[7px] px-3.5 text-[13px] font-semibold no-underline ${isActive ? "bg-ink text-white" : "text-body hover:bg-soft"}`}>
            {a.nome}
          </NavLink>
        ))}
      </nav>
      {erro && <ErrorBox message={erro} />}
      <Outlet />
    </Ctx.Provider>
  );
}
