import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import { Link } from "react-router-dom";
import { Card, Empty, Loading } from "../../components/ui";
import { num } from "../../lib/format";
import { FORNECEDORES, linhasManuais, mesData, nomeMes } from "../../lib/financeiro";
import { BadgeLoja, LancamentoDialog, Numero, brl, type Rascunho } from "./comum";
import { useFin } from "./Shell";

type Linha = { fornecedor: string; pedidos: number; itens: number; itensSemCusto: number; produto: number; produtoManual: number; fretePlanilha: number; freteManual: number; freteCobrado: number };

const COMO_FRETE: Record<string, string> = {
  "Reserva INK": "Frete por pedido: suba a planilha do mês na aba Frete (a API da Reserva INK ainda não está ligada).",
  "3Print": "Frete por pedido: suba a planilha do mês na aba Frete.",
  Cramos: "Recargas da Frenet no cartão: lance cada recarga (ou o total do mês) como frete da Cramos.",
};

export function FinFornecedor() {
  const { resumo, lancs, mes, usd, lojas, carregando } = useFin();
  const [novo, setNovo] = useState<Rascunho | null>(null);
  if (!resumo) return carregando ? <Loading /> : null;

  const daVisao = resumo.lojas.filter((r) => lojas.includes(r.store));
  const manuais = linhasManuais(lancs, mes, usd).filter((l) => lojas.includes(l.store));
  const mapa = new Map<string, Linha>();
  const pegar = (f: string) => {
    const k = f || "Outros";
    if (!mapa.has(k)) mapa.set(k, { fornecedor: k, pedidos: 0, itens: 0, itensSemCusto: 0, produto: 0, produtoManual: 0, fretePlanilha: 0, freteManual: 0, freteCobrado: 0 });
    return mapa.get(k)!;
  };
  for (const r of daVisao) {
    for (const f of r.fornecedores) {
      const x = pegar(f.fornecedor);
      x.pedidos += Number(f.pedidos); x.itens += Number(f.itens); x.itensSemCusto += Number(f.itens_sem_custo);
      x.produto += Number(f.custo); x.freteCobrado += Number(f.frete_cobrado);
    }
    for (const f of r.fretes_pagos) pegar(f.fornecedor).fretePlanilha += Number(f.valor);
  }
  for (const m of manuais) {
    if (!m.fornecedor) continue;
    if (m.secao === "produtos") pegar(m.fornecedor).produtoManual += m.valor;
    if (m.secao === "frete") pegar(m.fornecedor).freteManual += m.valor;
  }
  const lista = [...mapa.values()].map((l) => ({ ...l, total: l.produto + l.produtoManual + l.fretePlanilha + l.freteManual })).sort((a, b) => b.total - a.total);
  const soma = lista.reduce((a, l) => a + l.total, 0);
  const custoShopify = daVisao.reduce((a, r) => a + Number(r.custo), 0);
  const semDivisao = daVisao.every((r) => r.fornecedores.length === 0);
  const prod = lista.reduce((a, l) => a + l.produto + l.produtoManual, 0);
  const frete = lista.reduce((a, l) => a + l.fretePlanilha + l.freteManual, 0);
  const lojaPadrao = lojas.length === 1 ? lojas[0] : "aphago";

  return (
    <>
      {semDivisao && (
        <div role="status" className="rounded-[18px] border border-sol bg-[#FFF8DC] px-5 py-4 text-sm">
          <strong>A divisão por fornecedor de {nomeMes(mes)} ainda não chegou.</strong> A coleta de vendas passa a gravar custo e frete por fornecedor e refaz o histórico mês a mês.
          Enquanto isso, o custo total dos produtos do mês (Shopify) é {brl(custoShopify)}.
          {resumo.fornecedor_pronto_desde && <> Hoje a divisão existe a partir de {resumo.fornecedor_pronto_desde.split("-").reverse().join("/")}.</>}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Numero nome="Gasto total com fornecedores" valor={soma} tom="destaque" />
        <Numero nome="Produtos" valor={prod} dica="Custo da variante na Shopify × itens vendidos + extras lançados" />
        <Numero nome="Frete pago" valor={frete} dica="Planilhas por pedido + lançamentos de frete com fornecedor" />
      </div>

      <Card title="Por fornecedor" extra={`${nomeMes(mes)} · pedidos pagos`}>
        {!lista.length ? <Empty>Nenhum gasto com fornecedor neste mês.</Empty> : (
          <div className="-mx-2 mt-3 overflow-x-auto">
            <table className="w-full min-w-[860px] border-collapse text-sm">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th className="px-2 py-2 font-semibold">Fornecedor</th>
                  <th className="px-2 py-2 text-right font-semibold">Pedidos</th>
                  <th className="px-2 py-2 text-right font-semibold">Itens</th>
                  <th className="px-2 py-2 text-right font-semibold">Produto</th>
                  <th className="px-2 py-2 text-right font-semibold">Frete pago</th>
                  <th className="px-2 py-2 text-right font-semibold">Gasto total</th>
                  <th className="px-2 py-2 text-right font-semibold">Frete cobrado*</th>
                  <th className="px-2 py-2 text-right font-semibold">Saldo do frete</th>
                  <th className="px-2 py-2 text-right font-semibold">% do gasto</th>
                </tr>
              </thead>
              <tbody>
                {lista.map((l) => {
                  const fretePago = l.fretePlanilha + l.freteManual;
                  const saldo = l.freteCobrado - fretePago;
                  return (
                    <tr key={l.fornecedor} className="border-t border-line align-top">
                      <td className="px-2 py-2.5">
                        <div className="font-bold">{l.fornecedor}</div>
                        {COMO_FRETE[l.fornecedor] && <div className="max-w-[34ch] text-[11.5px] text-muted">{COMO_FRETE[l.fornecedor]}</div>}
                        {l.itensSemCusto > 0 && <div className="text-[11.5px] font-semibold text-ruim">{l.itensSemCusto} itens sem custo na Shopify</div>}
                      </td>
                      <td className="px-2 py-2.5 text-right">{num(l.pedidos)}</td>
                      <td className="px-2 py-2.5 text-right">{num(l.itens)}</td>
                      <td className="px-2 py-2.5 text-right">{brl(l.produto + l.produtoManual)}{l.produtoManual ? <div className="text-[11px] text-muted">{brl(l.produtoManual)} lançado</div> : null}</td>
                      <td className="px-2 py-2.5 text-right">
                        {fretePago ? brl(fretePago) : <span className="text-muted">—</span>}
                        {l.fretePlanilha > 0 && l.freteManual > 0 && <div className="text-[11px] text-muted">{brl(l.fretePlanilha)} planilha</div>}
                      </td>
                      <td className="px-2 py-2.5 text-right font-extrabold">{brl(l.total)}</td>
                      <td className="px-2 py-2.5 text-right text-muted">{brl(l.freteCobrado)}</td>
                      <td className={`px-2 py-2.5 text-right font-bold ${!fretePago ? "text-muted" : saldo >= 0 ? "text-bom" : "text-ruim"}`}>{fretePago ? brl(saldo) : "sem frete pago"}</td>
                      <td className="px-2 py-2.5 text-right">{soma ? ((l.total / soma) * 100).toFixed(1).replace(".", ",") : "0"}%</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="mb-0 mt-3 text-xs text-muted">
          *Frete cobrado do cliente, dividido entre os fornecedores do pedido pela receita de cada um. Saldo positivo = você cobrou mais do que pagou.
        </p>
      </Card>

      <Card title="Lançar gasto de fornecedor">
        <p className="mb-3 mt-1 text-sm text-muted">Para o que não vem da Shopify nem de planilha: recarga da Frenet, ajuste de produto, cobrança avulsa.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setNovo({ store: lojaPadrao, secao: "frete", fornecedor: "Cramos", descricao: "Recarga Frenet", pagamento: "cartao" })} className="min-h-10 rounded-xl bg-ink px-4 text-sm font-semibold text-white">
            Recarga Frenet (Cramos)
          </button>
          <button type="button" onClick={() => setNovo({ store: lojaPadrao, secao: "frete", fornecedor: "3Print", descricao: "Frete 3Print" })} className="min-h-10 rounded-xl border border-line bg-white px-4 text-sm font-semibold">
            Frete 3Print (total do mês)
          </button>
          <button type="button" onClick={() => setNovo({ store: lojaPadrao, secao: "produtos", fornecedor: FORNECEDORES[0] })} className="min-h-10 rounded-xl border border-line bg-white px-4 text-sm font-semibold">
            Custo extra de produto
          </button>
          <Link to="/financeiro/frete" className="flex min-h-10 items-center rounded-xl border border-line bg-white px-4 text-sm font-semibold no-underline">
            Subir planilha de frete →
          </Link>
        </div>
      </Card>

      <SemCusto />

      {novo && <LancamentoDialog rascunho={novo} onFechar={() => setNovo(null)} onSalvo={() => setNovo(null)} />}
    </>
  );
}

type ItemSemCusto = { store: "aphago" | "abrasso"; product_id: string | null; titulo: string; fornecedor: string; itens: number; pedidos: number; receita: number; variantes: string[] | null; skus: string[] | null; ultimo: string };
const ADMIN: Record<string, string> = { aphago: "usematerne", abrasso: "abrasso" };

/** Produtos vendidos no mês com a variante sem custo na Shopify (o custo deles fica de fora do produto). */
function SemCusto() {
  const { mes, lojas } = useFin();
  const [lista, setLista] = useState<ItemSemCusto[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  useEffect(() => {
    let vivo = true;
    setLista(null);
    supabase.rpc("fin_sem_custo", { p_mes: mesData(mes) }).then(({ data, error }) => {
      if (!vivo) return;
      if (error) setErro(error.message);
      else setLista(((data ?? []) as ItemSemCusto[]).map((x) => ({ ...x, itens: Number(x.itens), pedidos: Number(x.pedidos), receita: Number(x.receita) })));
    });
    return () => { vivo = false; };
  }, [mes]);
  const itens = (lista ?? []).filter((x) => lojas.includes(x.store));
  return (
    <Card title="Produtos vendidos sem custo na Shopify" extra={lista ? `${itens.length} produtos · ${num(itens.reduce((a, x) => a + x.itens, 0))} itens` : undefined}>
      <p className="mb-2 mt-1 text-sm text-muted">
        Variantes sem custo cadastrado: o Pharol estima o custo delas pela média dos outros itens. Cadastre o custo na variante da Shopify; a correção aparece na próxima coleta.
      </p>
      {erro && <p className="text-sm text-ruim">{erro}</p>}
      {!lista ? <Loading /> : !itens.length ? <Empty>Todos os itens vendidos em {nomeMes(mes)} têm custo. 🎉</Empty> : (
        <div className="-mx-2 overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-sm">
            <thead>
              <tr className="text-left text-xs text-muted">
                <th className="px-2 py-2 font-semibold">Produto</th>
                <th className="px-2 py-2 font-semibold">Fornecedor</th>
                <th className="px-2 py-2 text-right font-semibold">Itens</th>
                <th className="px-2 py-2 text-right font-semibold">Pedidos</th>
                <th className="px-2 py-2 text-right font-semibold">Receita</th>
              </tr>
            </thead>
            <tbody>
              {itens.map((x) => {
                const id = x.product_id?.split("/").pop();
                return (
                  <tr key={`${x.store}-${x.product_id ?? x.titulo}`} className="border-t border-line align-top">
                    <td className="px-2 py-2">
                      {id ? (
                        <a href={`https://admin.shopify.com/store/${ADMIN[x.store]}/products/${id}`} target="_blank" rel="noreferrer" className="font-semibold text-roxo-texto">{x.titulo}</a>
                      ) : <span className="font-semibold">{x.titulo} <span className="text-xs text-muted">(produto apagado)</span></span>}
                      <div className="flex flex-wrap gap-x-2 text-xs text-muted">
                        <BadgeLoja store={x.store} />
                        {x.variantes?.length ? <span>{x.variantes.join(" · ")}</span> : null}
                        {x.skus?.length ? <span>SKU {x.skus.join(", ")}</span> : null}
                      </div>
                    </td>
                    <td className="px-2 py-2">{x.fornecedor}</td>
                    <td className="px-2 py-2 text-right">{num(x.itens)}</td>
                    <td className="px-2 py-2 text-right">{num(x.pedidos)}</td>
                    <td className="px-2 py-2 text-right">{brl(x.receita)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
