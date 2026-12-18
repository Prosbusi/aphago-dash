import { useState } from "react";
import { Link } from "react-router-dom";
import { Loading } from "../../components/ui";
import { NOME_PAGAMENTO, NOME_SECAO, SECOES, nomeMes, somaMes, type Linha, type Pagamento, type Secao } from "../../lib/financeiro";
import { Acordeao, BadgePagamento, LancamentoDialog, Numero, TabelaLinhas, brl, type Rascunho } from "./comum";
import { useFin } from "./Shell";

export function FinGeral() {
  const { linhas, totais, resumo, carregando, loja, usd, setUsd, mes } = useFin();
  const [editando, setEditando] = useState<Linha | null>(null);
  const [novo, setNovo] = useState<Rascunho | null>(null);
  const [usdTxt, setUsdTxt] = useState("");

  if (!resumo || !totais) return carregando ? <Loading /> : null;
  const t = totais;
  const porSecao = (s: Secao) => linhas.filter((l) => l.secao === s).sort((a, b) => Number(!!b.auto) - Number(!!a.auto) || b.valor - a.valor);
  const qtd = (s: Secao) => porSecao(s).length;
  const temUsd = linhas.some((l) => l.moeda === "USD");

  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Numero nome="Receita" valor={t.receita} dica={`Vendas pagas ${brl(t.vendasBrutas)} − estornos ${brl(t.estornos)}`} />
        <Numero nome="Custo de marketing" valor={t.marketing} dica="Anúncios + imposto do Meta + e-mail, push e extras" />
        <Numero nome="Custo de produtos" valor={t.produtos} dica="Custo da Shopify + extras" />
        <Numero nome="Custo dedutível" valor={t.dedutivel} dica="Marketing + produtos" />
        <Numero nome="Demais custos" valor={t.naoDedutivel} dica="Pessoas, apps, impostos, gateway, frete…" />
        <Numero nome="Custo total" valor={t.total} tom="destaque" />
        <Numero nome="Lucro para imposto" valor={t.lucroImposto} dica="Receita − custo dedutível" />
        <Numero nome="Lucro operacional" valor={t.lucro} tom={t.lucro < 0 ? "ruim" : "bom"} dica="Receita − custo total" />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {(["cartao", "conta", "sem"] as Pagamento[]).map((p) => (
          <div key={p} className="rounded-[16px] border border-line bg-white px-4 py-3.5">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-muted">
              <BadgePagamento p={p} /> {NOME_PAGAMENTO[p]}
            </div>
            <div className="mt-1.5 text-xl font-extrabold">{brl(t.porPagamento[p])}</div>
            <div className="text-[11.5px] text-muted">
              {t.total ? ((t.porPagamento[p] / t.total) * 100).toFixed(1).replace(".", ",") : "0"}% do custo total
              {p === "sem" && " · gateway e saldo de frete"}
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" onClick={() => setNovo({})} className="min-h-11 rounded-xl bg-ink px-5 font-semibold text-white">
          + Novo lançamento
        </button>
        <form
          className="flex items-center gap-2 text-[13px] text-muted"
          onSubmit={(e) => {
            e.preventDefault();
            const n = Number(usdTxt.replace(",", "."));
            if (n > 0) { setUsd(n); setUsdTxt(""); }
          }}
        >
          <span>Dólar: <strong className="text-ink">R$ {usd ? usd.toFixed(4).replace(".", ",") : "—"}</strong>{temUsd ? "" : " (nenhum lançamento em US$)"}</span>
          <label className="sr-only" htmlFor="usd">Nova cotação</label>
          <input id="usd" value={usdTxt} onChange={(e) => setUsdTxt(e.target.value)} placeholder="mudar" inputMode="decimal" className="min-h-9 w-20 rounded-lg border border-line bg-white px-2" />
        </form>
      </div>

      <div className="flex flex-col gap-2">
        {SECOES.map((s) => (
          <Acordeao key={s} titulo={NOME_SECAO[s]} sub={`${qtd(s)} ${qtd(s) === 1 ? "item" : "itens"}${s === "frete" ? " · pago − cobrado" : ""}`} total={t.porSecao[s]}>
            {s === "frete" && <ResumoFrete onLancar={setNovo} />}
            <TabelaLinhas linhas={porSecao(s)} onEditar={setEditando} mostrarLoja={loja === "total"} />
            <div className="border-t border-line px-5 py-2.5">
              <button type="button" onClick={() => setNovo({ secao: s })} className="rounded-lg px-2 py-1 text-[13px] font-semibold text-roxo-texto hover:bg-soft">
                + Lançar em {NOME_SECAO[s]}
              </button>
            </div>
          </Acordeao>
        ))}
      </div>

      <p className="m-0 text-xs text-muted">
        Linhas automáticas vêm da Shopify, das plataformas de anúncio e dos custos de Ajustes, e não precisam ser lançadas. Shelda e reserva de 1% usam o mês anterior
        ({nomeMes(mes)} usa os números de {nomeMes(somaMes(mes, -1))}); a Shelda conta os itens vendidos nas duas lojas.
      </p>

      {(editando || novo) && (
        <LancamentoDialog
          linha={editando ?? undefined}
          rascunho={novo ?? undefined}
          onFechar={() => { setEditando(null); setNovo(null); }}
          onSalvo={() => { setEditando(null); setNovo(null); }}
        />
      )}
    </>
  );
}

// Frete por fornecedor: o que cobramos do cliente na parte do pedido de cada um × o que pagamos.
// Reserva INK e 3Print vêm da planilha (aba Frete); Youdraw é lançado à mão (frete médio × pedidos);
// Cramos (canecas) vem do cartão 7326, que só paga o transporte das canecas (fatura em PDF na Conciliação).
const FORN_FRETE: { nome: string; origem: string }[] = [
  { nome: "Reserva INK", origem: "planilha da Reserva INK (aba Frete), só pedidos processados, ou lançamento manual" },
  { nome: "3Print", origem: "planilha da 3Print (aba Frete: custo total − produto) ou lançamento manual" },
  { nome: "Youdraw", origem: "lançamento manual: frete médio do período × pedidos" },
  { nome: "Cramos", origem: "cartão 7326 (fatura em PDF na Conciliação), recargas da Frenet ou lançamento manual" },
];

function ResumoFrete({ onLancar }: { onLancar: (r: Rascunho) => void }) {
  const { linhas, resumo, lojas } = useFin();
  const frete = linhas.filter((l) => l.secao === "frete");
  const cobrado = -frete.filter((l) => l.valor < 0).reduce((a, l) => a + l.valor, 0);
  const pago = frete.filter((l) => l.valor > 0).reduce((a, l) => a + l.valor, 0);
  const saldo = pago - cobrado;
  const daVisao = resumo?.lojas.filter((r) => lojas.includes(r.store)) ?? [];
  const porForn = (nome: string) => {
    const fs = daVisao.flatMap((r) => r.fornecedores.filter((f) => f.fornecedor === nome));
    return {
      cobrado: fs.reduce((a, f) => a + Number(f.frete_cobrado), 0),
      pedidos: fs.reduce((a, f) => a + Number(f.pedidos), 0),
      pago: frete.filter((l) => l.valor > 0 && l.fornecedor === nome).reduce((a, l) => a + l.valor, 0),
    };
  };
  const nomes = FORN_FRETE.map((f) => f.nome);
  const outrosPago = frete.filter((l) => l.valor > 0 && !nomes.includes(l.fornecedor ?? "")).reduce((a, l) => a + l.valor, 0);
  const outrosCobrado = cobrado - FORN_FRETE.reduce((a, f) => a + porForn(f.nome).cobrado, 0);
  return (
    <div className="border-b border-line px-5 py-3">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div><div className="text-xs text-muted">Cobrado dos clientes</div><div className="font-bold text-bom">{brl(cobrado)}</div></div>
        <div><div className="text-xs text-muted">Pago aos fornecedores</div><div className="font-bold">{brl(pago)}</div></div>
        <div><div className="text-xs text-muted">{saldo > 0 ? "Prejuízo com frete" : "Ganho com frete"}</div><div className={`font-bold ${saldo > 0 ? "text-ruim" : "text-bom"}`}>{brl(Math.abs(saldo))}</div></div>
      </div>
      <div className="-mx-2 mt-3 overflow-x-auto">
        <table className="w-full min-w-[560px] border-collapse text-sm">
          <thead>
            <tr className="text-left text-xs text-muted">
              <th className="px-2 py-1.5 font-semibold">Fornecedor</th>
              <th className="px-2 py-1.5 text-right font-semibold">Cobrado</th>
              <th className="px-2 py-1.5 text-right font-semibold">Pago</th>
              <th className="px-2 py-1.5 text-right font-semibold">Diferença</th>
              <th className="px-2 py-1.5 font-semibold" />
            </tr>
          </thead>
          <tbody>
            {FORN_FRETE.map((f) => {
              const v = porForn(f.nome);
              const dif = v.cobrado - v.pago;
              return (
                <tr key={f.nome} className="border-t border-line align-top">
                  <td className="px-2 py-2">
                    <div className="font-semibold">{f.nome}</div>
                    <div className="text-xs text-muted">{f.origem}{v.pedidos ? ` · ${v.pedidos} pedidos no mês` : ""}</div>
                  </td>
                  <td className="px-2 py-2 text-right">{brl(v.cobrado)}</td>
                  <td className="px-2 py-2 text-right">{v.pago ? brl(v.pago) : <span className="text-muted">—</span>}</td>
                  <td className={`px-2 py-2 text-right font-bold ${!v.pago ? "text-muted" : dif < 0 ? "text-ruim" : "text-bom"}`}>{v.pago ? brl(dif) : "falta o pago"}</td>
                  <td className="px-2 py-2 text-right">
                    <div className="flex flex-wrap justify-end gap-1">
                      {(f.nome === "Reserva INK" || f.nome === "3Print") && (
                        <Link to="/financeiro/frete" className="whitespace-nowrap rounded-lg px-2 py-1 text-[13px] font-semibold text-roxo-texto no-underline hover:bg-soft">Subir planilha</Link>
                      )}
                      {f.nome === "Cramos" && (
                        <Link to="/financeiro/conciliacao" className="whitespace-nowrap rounded-lg px-2 py-1 text-[13px] font-semibold text-roxo-texto no-underline hover:bg-soft">Subir fatura</Link>
                      )}
                      <button type="button"
                        onClick={() => onLancar({ secao: "frete", fornecedor: f.nome, descricao: `Frete ${f.nome}${f.nome === "Youdraw" && v.pedidos ? ` (${v.pedidos} pedidos × frete médio)` : ""}` })}
                        className="whitespace-nowrap rounded-lg px-2 py-1 text-[13px] font-semibold text-roxo-texto hover:bg-soft">Lançar frete</button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {(Math.abs(outrosCobrado) > 0.5 || outrosPago > 0) && (
              <tr className="border-t border-line">
                <td className="px-2 py-2"><div className="font-semibold">Outros</div><div className="text-xs text-muted">demais fornecedores e fretes lançados sem fornecedor</div></td>
                <td className="px-2 py-2 text-right">{brl(outrosCobrado)}</td>
                <td className="px-2 py-2 text-right">{outrosPago ? brl(outrosPago) : <span className="text-muted">—</span>}</td>
                <td className="px-2 py-2 text-right font-bold">{outrosPago ? brl(outrosCobrado - outrosPago) : ""}</td>
                <td />
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="mb-0 mt-2 text-xs text-muted">Cobrado = frete pago pelo cliente na parte do pedido de cada fornecedor (pedido com mais de um fornecedor tem o frete dividido pela receita). O ganho só fica certo quando os quatro tiverem o pago.</p>
    </div>
  );
}
