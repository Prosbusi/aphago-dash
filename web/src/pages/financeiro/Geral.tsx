import { useState } from "react";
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
            {s === "frete" && <ResumoFrete />}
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

function ResumoFrete() {
  const { linhas } = useFin();
  const frete = linhas.filter((l) => l.secao === "frete");
  const cobrado = -frete.filter((l) => l.valor < 0).reduce((a, l) => a + l.valor, 0);
  const pago = frete.filter((l) => l.valor > 0).reduce((a, l) => a + l.valor, 0);
  const saldo = pago - cobrado;
  return (
    <div className="grid grid-cols-1 gap-2 border-b border-line px-5 py-3 sm:grid-cols-3">
      <div><div className="text-xs text-muted">Cobrado dos clientes</div><div className="font-bold text-bom">{brl(cobrado)}</div></div>
      <div><div className="text-xs text-muted">Pago aos fornecedores</div><div className="font-bold">{brl(pago)}</div></div>
      <div><div className="text-xs text-muted">{saldo > 0 ? "Prejuízo com frete" : "Ganho com frete"}</div><div className={`font-bold ${saldo > 0 ? "text-ruim" : "text-bom"}`}>{brl(Math.abs(saldo))}</div></div>
      {pago === 0 && cobrado > 0 && (
        <p className="m-0 text-xs font-semibold text-ruim sm:col-span-3">
          Ainda não há frete pago neste mês: o ganho com frete e o lucro ficam altos até você subir as planilhas (aba Frete) e lançar as recargas da Frenet.
        </p>
      )}
    </div>
  );
}
