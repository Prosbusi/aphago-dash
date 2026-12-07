import { useEffect, useState } from "react";
import { Card, Loading } from "../../components/ui";
import {
  NOME_SECAO, SECOES_DEMAIS, carregarLancamentos, carregarResumo, linhasAutomaticas, linhasManuais, nomeMes, somaMes,
  type Linha, type Secao,
} from "../../lib/financeiro";
import { Acordeao, LancamentoDialog, Numero, TabelaLinhas, brl, type Rascunho } from "./comum";
import { useFin } from "./Shell";

/** Linhas de um mês qualquer (mesma conta da aba Geral). */
async function linhasDoMes(mes: string, usd: number): Promise<Linha[]> {
  const [r, ls] = await Promise.all([carregarResumo(mes), carregarLancamentos(mes, ["aphago", "abrasso"])]);
  const manuais = linhasManuais(ls, mes, usd);
  const autos = r.lojas.flatMap((x) => linhasAutomaticas(x, r.lojas, mes, manuais.some((m) => m.store === x.store && m.secao === "gateways")));
  return [...autos, ...manuais];
}

export function FinDemais() {
  const { linhas, mes, usd, lojas, loja, resumo, carregando } = useFin();
  const [anteriores, setAnteriores] = useState<{ mes: string; linhas: Linha[] }[] | null>(null);
  const [editando, setEditando] = useState<Linha | null>(null);
  const [novo, setNovo] = useState<Rascunho | null>(null);
  const [busca, setBusca] = useState("");

  useEffect(() => {
    let vivo = true;
    setAnteriores(null);
    const ms = [somaMes(mes, -2), somaMes(mes, -1)];
    Promise.all(ms.map((m) => linhasDoMes(m, usd).then((l) => ({ mes: m, linhas: l }))))
      .then((x) => vivo && setAnteriores(x))
      .catch(() => vivo && setAnteriores([]));
    return () => { vivo = false; };
  }, [mes, usd]);

  if (!resumo) return carregando ? <Loading /> : null;

  const daqui = linhas.filter((l) => SECOES_DEMAIS.includes(l.secao));
  const q = busca.trim().toLowerCase();
  const visiveis = q ? daqui.filter((l) => l.descricao.toLowerCase().includes(q) || (l.obs ?? "").toLowerCase().includes(q)) : daqui;
  const somaSecao = (ls: Linha[], s: Secao) => ls.filter((l) => l.secao === s && lojas.includes(l.store)).reduce((a, l) => a + l.valor, 0);
  const total = daqui.reduce((a, l) => a + l.valor, 0);
  const meses = [...(anteriores ?? []), { mes, linhas }];
  const totalAnt = anteriores?.length ? SECOES_DEMAIS.reduce((a, s) => a + somaSecao(anteriores[anteriores.length - 1].linhas, s), 0) : null;
  const manuais = daqui.filter((l) => !l.auto);

  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Numero nome="Demais gastos do mês" valor={total} tom="destaque" dica="Pessoas, apps, comissões, impostos, extras e gateway" />
        <Numero nome={`Em ${nomeMes(somaMes(mes, -1))}`} valor={totalAnt ?? 0} dica={totalAnt == null ? "carregando…" : totalAnt ? `${total >= totalAnt ? "+" : ""}${(((total - totalAnt) / totalAnt) * 100).toFixed(1).replace(".", ",")}% este mês` : undefined} />
        <Numero nome="Lançados à mão" valor={manuais.reduce((a, l) => a + l.valor, 0)} dica={`${manuais.length} lançamentos (${manuais.filter((l) => l.lanc?.recorrente).length} recorrentes)`} />
      </div>

      <Card title="Comparativo por seção">
        <div className="-mx-2 mt-3 overflow-x-auto">
          <table className="w-full min-w-[520px] border-collapse text-sm">
            <thead>
              <tr className="text-left text-xs text-muted">
                <th className="px-2 py-2 font-semibold">Seção</th>
                {meses.map((m) => <th key={m.mes} className={`px-2 py-2 text-right font-semibold ${m.mes === mes ? "text-ink" : ""}`}>{nomeMes(m.mes)}</th>)}
              </tr>
            </thead>
            <tbody>
              {SECOES_DEMAIS.map((s) => (
                <tr key={s} className="border-t border-line">
                  <td className="px-2 py-2 font-semibold">{NOME_SECAO[s]}</td>
                  {meses.map((m) => <td key={m.mes} className={`px-2 py-2 text-right ${m.mes === mes ? "font-bold" : ""}`}>{brl(somaSecao(m.linhas, s))}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
          {!anteriores && <p className="m-0 px-2 text-xs text-muted">Carregando meses anteriores…</p>}
        </div>
      </Card>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setNovo({ secao: "apps_shopify" })} className="min-h-11 rounded-xl bg-ink px-5 font-semibold text-white">+ Lançar gasto</button>
        <label className="sr-only" htmlFor="busca-demais">Buscar</label>
        <input id="busca-demais" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar (Shopify, Klaviyo, contador…)" className="min-h-11 min-w-[240px] flex-1 rounded-xl border border-line bg-white px-3 text-sm" />
      </div>

      <div className="flex flex-col gap-2">
        {SECOES_DEMAIS.map((s) => {
          const ls = visiveis.filter((l) => l.secao === s).sort((a, b) => b.valor - a.valor);
          return (
            <Acordeao key={s} aberto={!!q || s === "apps_shopify"} titulo={NOME_SECAO[s]} sub={`${ls.length} ${ls.length === 1 ? "item" : "itens"}`} total={ls.reduce((a, l) => a + l.valor, 0)}>
              <TabelaLinhas linhas={ls} onEditar={setEditando} mostrarLoja={loja === "total"} />
              <div className="border-t border-line px-5 py-2.5">
                <button type="button" onClick={() => setNovo({ secao: s })} className="rounded-lg px-2 py-1 text-[13px] font-semibold text-roxo-texto hover:bg-soft">+ Lançar em {NOME_SECAO[s]}</button>
              </div>
            </Acordeao>
          );
        })}
      </div>

      {(editando || novo) && (
        <LancamentoDialog linha={editando ?? undefined} rascunho={novo ?? undefined} onFechar={() => { setEditando(null); setNovo(null); }} onSalvo={() => { setEditando(null); setNovo(null); }} />
      )}
    </>
  );
}
