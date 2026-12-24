import { useEffect, useState } from "react";
import { Card, Empty, ErrorBox, Loading, ShareBar } from "../../components/ui";
import { supabase } from "../../lib/supabase";
import { CANAIS, carregarLancamentos, linhasManuais, mesData, nomeCanal, nomeMes, somaMes } from "../../lib/financeiro";
import { brl } from "./comum";
import { useFin } from "./Shell";

type Celula = { mes: string; store: string; canal: string; valor: number };

const N_MESES = 6;

export function FinCanal() {
  const { mes, lojas, usd } = useFin();
  const [dados, setDados] = useState<Celula[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const meses = Array.from({ length: N_MESES }, (_, i) => somaMes(mes, i - N_MESES + 1));

  useEffect(() => {
    let vivo = true;
    setDados(null);
    const ini = mesData(meses[0]);
    const fim = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).toISOString().slice(0, 10);
    Promise.all([
      supabase.rpc("fin_canais", { p_inicio: ini, p_fim: fim }),
      ...meses.map((m) => carregarLancamentos(m, ["aphago", "abrasso"]).then((ls) => ({ m, ls }))),
    ])
      .then(([rpc, ...lancs]) => {
        if (!vivo) return;
        const r = rpc as unknown as { data: Celula[] | null; error: { message: string } | null };
        if (r.error) throw new Error(r.error.message);
        const celulas: Celula[] = (r.data ?? []).map((c) => ({ ...c, mes: c.mes.slice(0, 7), valor: Number(c.valor) }));
        for (const { m, ls } of lancs as unknown as { m: string; ls: Awaited<ReturnType<typeof carregarLancamentos>> }[]) {
          for (const l of linhasManuais(ls, m, usd)) {
            if (l.secao !== "marketing") continue;
            celulas.push({ mes: m, store: l.store, canal: l.canal ?? "outro", valor: l.valor });
          }
        }
        setDados(celulas);
      })
      .catch((e) => vivo && setErro(String(e.message ?? e)));
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mes, usd]);

  if (erro) return <ErrorBox message={erro} />;
  if (!dados) return <Loading />;

  const filtrados = dados.filter((c) => lojas.includes(c.store as "aphago" | "abrasso"));
  const ordem = CANAIS.map((c) => c.id);
  const canais = [...new Set(filtrados.map((c) => c.canal))].sort((a, b) => (ordem.indexOf(a) + 99 * Number(ordem.indexOf(a) < 0)) - (ordem.indexOf(b) + 99 * Number(ordem.indexOf(b) < 0)));
  const valor = (canal: string, m: string) => filtrados.filter((c) => c.canal === canal && c.mes === m).reduce((a, c) => a + c.valor, 0);
  const totalMes = (m: string) => filtrados.filter((c) => c.mes === m).reduce((a, c) => a + c.valor, 0);
  const atual = totalMes(mes);
  const maxAtual = Math.max(0, ...canais.map((c) => valor(c, mes)));

  return (
    <>
      <Card title={`Gasto por canal em ${nomeMes(mes)}`} extra={brl(atual)}>
        {!canais.length ? <Empty>Sem gastos de marketing neste mês.</Empty> : (
          <ul className="m-0 mt-3 flex list-none flex-col gap-2.5 p-0">
            {canais.map((c) => ({ c, v: valor(c, mes) })).filter((x) => x.v).sort((a, b) => b.v - a.v).map(({ c, v }) => (
              <li key={c} className="flex items-center gap-3 text-sm">
                <span className="w-48 shrink-0 font-semibold">{nomeCanal(c)}</span>
                <ShareBar value={v} max={maxAtual} />
                <span className="w-28 shrink-0 text-right font-bold">{brl(v)}</span>
                <span className="w-14 shrink-0 text-right text-xs text-muted">{atual ? ((v / atual) * 100).toFixed(1).replace(".", ",") : 0}%</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Últimos 6 meses">
        <div className="-mx-2 mt-3 overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-sm">
            <thead>
              <tr className="text-left text-xs text-muted">
                <th className="px-2 py-2 font-semibold">Canal</th>
                {meses.map((m) => <th key={m} className={`px-2 py-2 text-right font-semibold ${m === mes ? "text-ink" : ""}`}>{nomeMes(m)}</th>)}
              </tr>
            </thead>
            <tbody>
              {canais.map((c) => (
                <tr key={c} className="border-t border-line">
                  <td className="px-2 py-2 font-semibold">{nomeCanal(c)}</td>
                  {meses.map((m) => {
                    const v = valor(c, m);
                    return <td key={m} className={`px-2 py-2 text-right ${m === mes ? "font-bold" : ""} ${v ? "" : "text-muted"}`}>{v ? brl(v) : "—"}</td>;
                  })}
                </tr>
              ))}
              <tr className="border-t-2 border-ink/20">
                <td className="px-2 py-2 font-extrabold">Total</td>
                {meses.map((m) => <td key={m} className="px-2 py-2 text-right font-extrabold">{brl(totalMes(m))}</td>)}
              </tr>
            </tbody>
          </table>
        </div>
        <p className="mb-0 mt-3 text-xs text-muted">
          Mesma conta das outras telas: gasto das plataformas de anúncio, imposto do Meta (13,82%, desde 01/01/2026), e-mail, push e outros custos de Ajustes divididos por dia, mais os lançamentos de marketing do Financeiro pelo canal escolhido.
        </p>
      </Card>
    </>
  );
}
