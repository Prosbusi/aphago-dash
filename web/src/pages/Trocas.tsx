import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { useDataVersion } from "../lib/data";
import { nomeLoja, useStoreParam } from "../lib/store";
import { diaMes, money2, num, pct } from "../lib/format";
import { usePeriod } from "../period-context";
import { PeriodPicker } from "../components/PeriodPicker";
import { Card, Empty, ErrorBox, Kpi, Loading, PageTitle, ShareBar } from "../components/ui";
import { Farolzinho } from "../components/Farolzinho";
import { Chip, btnPrim, btnSec, inputCls } from "../components/time";

type Status = "nova" | "analise" | "aprovada" | "recusada" | "concluida";
type Solucao = "troca" | "reenvio" | "reembolso" | "vale";
type Variante = { id: string; titulo: string; disponivel: boolean };
type Item = {
  line_id: string; product_id: string | null; variant_id: string | null; titulo: string; variante: string | null;
  quantidade: number; qtd_pedido: number; valor_unit: number; imagem: string | null;
  propriedades: { key: string; value: string | null }[]; nova_variante_id: string | null; nova_variante: string | null;
  variantes?: Variante[];
};
type Troca = {
  id: string; store: string; protocolo: string; order_id: string; order_number: string; pedido_em: string | null; entregue_em: string | null;
  cliente_nome: string | null; email: string; telefone: string | null; motivo: string; descricao: string;
  solucao_pedida: Solucao; solucao: Solucao | null; status: Status; itens: Item[]; fotos: string[];
  resposta_cliente: string; novo_pedido_id: string | null; novo_pedido_numero: string | null;
  reembolso_valor: number | null; reembolso_id: string | null; criado_em: string; atualizado_em: string;
  vale_oferecido: boolean; vale_valor: number | null; vale_codigo: string | null;
  rastreio_url: string | null; rastreio_shopify_em: string | null;
  atualizado_por: string | null; concluido_em: string | null;
};
type Evento = { id: number; em: string; quem: string | null; tipo: string; texto: string; publico: boolean };
type Motivo = { nome: string; foto: boolean; solucoes: Solucao[] };
type Config = { ativo: boolean; prazo_dias: number; motivos: Motivo[]; texto_intro: string; discord_canal: string | null; proximo_numero: number; prefixo: string; vale_ativo: boolean; vale_bonus: number };
type Resumo = {
  total: number; itens: number; itens_vendidos: number; abertas: number; novas: number; reembolsado: number; tempo_medio_h: number | null;
  vale_oferecido: number; vale_aceito: number; vale_total: number;
  por_status: Partial<Record<Status, number>>; por_solucao: Partial<Record<Solucao, number>>;
  por_motivo: { motivo: string; n: number }[]; por_familia: { familia: string; nome: string | null; qtd: number; solicitacoes: number }[];
};

const STATUS: Record<Status, { nome: string; cls: string }> = {
  nova: { nome: "Nova", cls: "border-sol bg-[#FFF7D6] text-ink" },
  analise: { nome: "Em análise", cls: "border-roxo/40 bg-roxo-claro/60 text-roxo-texto" },
  aprovada: { nome: "Aprovada", cls: "border-laranja/60 bg-[#FCEEE5] text-ink" },
  recusada: { nome: "Recusada", cls: "border-line bg-white text-muted" },
  concluida: { nome: "Concluída", cls: "border-bom/30 bg-[#E3F4EA] text-bom" },
};
const SOLUCAO: Record<Solucao, string> = { troca: "Troca de tamanho/modelo", reenvio: "Reenvio", reembolso: "Reembolso", vale: "Vale-compras" };
/** Soluções que o cliente pode escolher direto num motivo (o vale aparece como oferta no lugar do reembolso). */
const SOLUCOES_MOTIVO: Solucao[] = ["troca", "reenvio", "reembolso"];
const OPCOES: { id: Solucao; nome: string; desc: string }[] = [
  { id: "troca", nome: "Troca de tamanho/modelo", desc: "Feita à mão: reembolso da peça na INK e pedido novo com o tamanho ou modelo escolhido." },
  { id: "reenvio", nome: "Reenvio", desc: "Feito à mão: reembolso na INK e pedido novo com a mesma peça (defeito, erro, avaria)." },
  { id: "reembolso", nome: "Reembolso", desc: "Estorno total ou parcial no pedido original." },
  { id: "vale", nome: "Vale-compras", desc: "Cartão-presente na Shopify com o valor dos itens + bônus, criado à mão." },
];
const linkBase = "font-semibold underline decoration-line underline-offset-4 hover:decoration-current disabled:opacity-60";
const linkCls = `${linkBase} text-body`;
const ABERTAS: Status[] = ["nova", "analise", "aprovada"];
const FILTROS: { id: string; nome: string; status: Status[] | null }[] = [
  { id: "abertas", nome: "Abertas", status: ABERTAS },
  { id: "nova", nome: "Novas", status: ["nova"] },
  { id: "analise", nome: "Em análise", status: ["analise"] },
  { id: "aprovada", nome: "Aprovadas", status: ["aprovada"] },
  { id: "concluida", nome: "Concluídas", status: ["concluida"] },
  { id: "recusada", nome: "Recusadas", status: ["recusada"] },
  { id: "todas", nome: "Todas", status: null },
];
const ADMIN_SHOP: Record<string, string> = { aphago: "usematerne.myshopify.com", abrasso: "kfbiyf-1c.myshopify.com" };
const linkPedido = (store: string, gid: string) => `https://${ADMIN_SHOP[store]}/admin/orders/${gid.split("/").pop()}`;

const TZ = "America/Sao_Paulo";
const dataHora = (iso: string) =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
const dataCurta = (iso: string) => new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "2-digit" }).format(new Date(iso));
function haQuanto(iso: string) {
  const h = (Date.now() - new Date(iso).getTime()) / 3_600_000;
  if (h < 1) return "agora há pouco";
  if (h < 24) return `há ${Math.floor(h)} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? "ontem" : `há ${d} dias`;
}
const visiveis = (p: Item["propriedades"]) => (p ?? []).filter((a) => a.key && !a.key.startsWith("_") && a.value);

async function chamar<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("trocas-shopify", { body });
  if (error) {
    let msg = error.message;
    try { msg = (await (error as { context?: Response }).context?.json())?.error ?? msg; } catch { /* mantém a mensagem */ }
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data as T;
}

function Selo({ status }: { status: Status }) {
  const s = STATUS[status];
  return <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[12px] font-bold ${s.cls}`}>{s.nome}</span>;
}

// ------------------------------------------------------------------------------------------------

export function Trocas() {
  const store = useStoreParam();
  const v = useDataVersion();
  const [params, setParams] = useSearchParams();
  const [aba, setAba] = useState<"lista" | "indicadores">("lista");
  const [tick, setTick] = useState(0);
  const [lista, setLista] = useState<{ data?: Troca[]; error?: string }>({});
  const [filtro, setFiltro] = useState("abertas");
  const [busca, setBusca] = useState("");
  const [configurando, setConfigurando] = useState(false);
  const [faltando, setFaltando] = useState<string[]>([]);
  const [rastreioOk, setRastreioOk] = useState<boolean | null>(null);
  const recarregar = () => setTick((t) => t + 1);
  const selecionada = params.get("id");

  useEffect(() => {
    let vivo = true;
    supabase.rpc("trocas_lista", { p_store: store }).then(({ data, error }) => {
      if (vivo) setLista(error ? { error: error.message } : { data: (data ?? []) as Troca[] });
    });
    return () => { vivo = false; };
  }, [store, v, tick]);

  useEffect(() => {
    setFaltando([]);
    setRastreioOk(null);
    chamar<{ faltando: string[]; rastreio_ok?: boolean }>({ acao: "permissoes", store })
      .then((r) => { setFaltando(r.faltando.filter((p) => p === "write_orders")); setRastreioOk(r.rastreio_ok ?? null); })
      .catch(() => setFaltando([]));
  }, [store]);

  const contagem = useMemo(() => {
    const m: Record<string, number> = {};
    for (const f of FILTROS) m[f.id] = (lista.data ?? []).filter((t) => !f.status || f.status.includes(t.status)).length;
    return m;
  }, [lista.data]);

  const visiveisLista = useMemo(() => {
    const f = FILTROS.find((x) => x.id === filtro)!;
    const q = busca.trim().toLowerCase().replace(/^#/, "");
    return (lista.data ?? []).filter((t) =>
      (!f.status || f.status.includes(t.status)) &&
      (!q || [t.protocolo, t.order_number, t.cliente_nome ?? "", t.email, t.motivo].some((s) => s.toLowerCase().includes(q))));
  }, [lista.data, filtro, busca]);

  const atual = (lista.data ?? []).find((t) => t.id === selecionada) ?? null;
  const abrir = (id: string | null) => {
    const p = new URLSearchParams(params);
    if (id) p.set("id", id); else p.delete("id");
    setParams(p, { replace: true });
  };

  return (
    <>
      <PageTitle
        title={`Trocas · ${nomeLoja(store)}`}
        sub="Solicitações de troca, reenvio e reembolso abertas pelos clientes na página de trocas da loja."
        right={
          <div className="flex flex-wrap items-center gap-2">
            {aba === "indicadores" && <PeriodPicker />}
            <button type="button" className={btnSec} onClick={() => setConfigurando((c) => !c)}>Política e motivos</button>
          </div>
        }
      />

      {faltando.length > 0 && (
        <div className="flex items-center gap-4 rounded-2xl border border-sol bg-[#FFF7D6] px-5 py-4 text-sm">
          <Farolzinho tamanho={48} humor="pensando" />
          <div>
            <p className="m-0 font-extrabold">Falta liberar permissões no app da {nomeLoja(store)} na Shopify</p>
            <p className="m-0 mt-0.5 text-body">
              Sem <b>{faltando.join(" e ")}</b>, o botão de reembolso não funciona. As solicitações e as trocas manuais funcionam normalmente.
            </p>
          </div>
        </div>
      )}

      {configurando && <Configuracao store={store} onFechar={() => setConfigurando(false)} />}

      <div className="flex gap-2">
        <Chip ativo={aba === "lista"} onClick={() => setAba("lista")}>Solicitações</Chip>
        <Chip ativo={aba === "indicadores"} onClick={() => setAba("indicadores")}>Indicadores</Chip>
      </div>

      {aba === "indicadores" ? (
        <Indicadores store={store} tick={tick} />
      ) : lista.error ? (
        <ErrorBox message={lista.error} />
      ) : !lista.data ? (
        <Loading texto="Procurando as solicitações…" />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {FILTROS.map((f) => (
              <Chip key={f.id} ativo={filtro === f.id} destaque={f.id === "nova" && contagem.nova > 0} onClick={() => setFiltro(f.id)}>
                {f.nome} ({contagem[f.id]})
              </Chip>
            ))}
            <input
              className={`${inputCls} ml-auto max-w-xs`}
              placeholder="Buscar protocolo, pedido, cliente…"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              aria-label="Buscar solicitação"
            />
          </div>

          <div className="grid items-start gap-4 lg:grid-cols-[minmax(280px,380px)_1fr]">
            <div className={`flex flex-col gap-2 ${atual ? "hidden lg:flex" : ""}`}>
              {visiveisLista.length === 0 ? (
                <Card><Empty>{lista.data.length === 0 ? "Nenhuma solicitação ainda. Quando um cliente pedir troca pela página da loja, ela aparece aqui." : "Nada com esse filtro."}</Empty></Card>
              ) : visiveisLista.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => abrir(t.id)}
                  className={`rounded-2xl border bg-white px-4 py-3 text-left transition hover:border-roxo/50 ${t.id === selecionada ? "border-roxo ring-2 ring-roxo/20" : "border-line"}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-extrabold">{t.protocolo}</span>
                    <Selo status={t.status} />
                  </div>
                  <div className="mt-1 truncate text-sm font-semibold">{t.cliente_nome ?? t.email}</div>
                  <div className="mt-0.5 truncate text-[13px] text-muted">
                    Pedido {t.order_number} · {t.motivo}
                  </div>
                  <div className="mt-1 flex justify-between text-[12px] text-muted">
                    <span>{SOLUCAO[t.solucao ?? t.solucao_pedida]}</span>
                    <span>{haQuanto(t.criado_em)}</span>
                  </div>
                </button>
              ))}
            </div>
            {atual ? (
              <Detalhe key={atual.id} t={atual} rastreioOk={rastreioOk} onFechar={() => abrir(null)} onMudou={recarregar} />
            ) : (
              <Card className="hidden lg:block"><Empty>Escolha uma solicitação na lista para ver os detalhes.</Empty></Card>
            )}
          </div>
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------------------------------------

function Detalhe({ t, rastreioOk, onFechar, onMudou }: { t: Troca; rastreioOk: boolean | null; onFechar: () => void; onMudou: () => void }) {
  const [eventos, setEventos] = useState<Evento[] | null>(null);
  const [fotos, setFotos] = useState<string[]>([]);
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [resposta, setResposta] = useState(t.resposta_cliente);
  const [nota, setNota] = useState("");
  const itens = t.itens;
  const [reembolso, setReembolso] = useState<{ total: number; valor: string; notificar: boolean } | null>(null);
  const [vt, setVt] = useState(0);
  const [numeroNovo, setNumeroNovo] = useState("");
  const [rastreio, setRastreio] = useState(t.rastreio_url ?? "");
  const [rastreioShopify, setRastreioShopify] = useState(false);
  useEffect(() => { setRastreio(t.rastreio_url ?? ""); setRastreioShopify(false); }, [t.id, t.rastreio_url]);
  const [codigoVale, setCodigoVale] = useState("");
  const solucao = t.solucao ?? t.solucao_pedida;
  const fechada = t.status === "concluida" || t.status === "recusada";
  const resolvida = !!t.novo_pedido_id || !!t.reembolso_id;

  useEffect(() => {
    supabase.rpc("troca_eventos", { p_id: t.id }).then(({ data }) => setEventos((data ?? []) as Evento[]));
  }, [t.id, t.atualizado_em, vt]);

  useEffect(() => {
    if (!t.fotos.length) { setFotos([]); return; }
    supabase.storage.from("trocas").createSignedUrls(t.fotos, 60 * 60).then(({ data }) => setFotos((data ?? []).map((d) => d.signedUrl).filter(Boolean) as string[]));
  }, [t.fotos]);

  async function atualizar(p: Record<string, unknown>, ok?: string) {
    setOcupado(true);
    const { error } = await supabase.rpc("troca_atualizar", { p_id: t.id, p });
    setOcupado(false);
    if (error) { setAviso({ ok: false, texto: error.message }); return false; }
    if (ok) setAviso({ ok: true, texto: ok });
    onMudou();
    setVt((x) => x + 1);
    return true;
  }

  async function salvarNota() {
    if (!nota.trim()) return;
    const { error } = await supabase.rpc("troca_nota", { p_id: t.id, p_texto: nota });
    if (error) { setAviso({ ok: false, texto: error.message }); return; }
    setNota("");
    setVt((x) => x + 1);
  }

  /** Salva o link (se mudou) e troca o rastreio do envio do pedido original na Shopify; a Shopify avisa o cliente por e-mail. */
  async function rastreioNaShopify(): Promise<boolean> {
    const r = rastreio.trim();
    if (!/^https?:\/\//i.test(r)) { setAviso({ ok: false, texto: "Cole o link de rastreio (começando com https://) antes de atualizar na Shopify." }); return false; }
    if (r !== (t.rastreio_url ?? "") && !(await atualizar({ rastreio_url: r }))) return false;
    setOcupado(true);
    try {
      await chamar({ acao: "rastreio", id: t.id, notificar: true });
      setAviso({ ok: true, texto: `Rastreio do pedido ${t.order_number} atualizado na Shopify. O cliente recebe o e-mail de atualização de envio.` });
      onMudou(); setVt((x) => x + 1);
      return true;
    } catch (e) {
      setAviso({ ok: false, texto: `Não deu para atualizar o rastreio na Shopify: ${(e as Error).message}` });
      setVt((x) => x + 1);
      return false;
    } finally { setOcupado(false); }
  }

  async function concluirManual() {
    const n = numeroNovo.trim();
    const r = rastreio.trim();
    if (r && !/^https?:\/\//i.test(r)) { setAviso({ ok: false, texto: "O rastreio precisa ser um link (começando com https://)." }); return; }
    const extras = [n ? `pedido novo ${n}` : "", r ? "com link de rastreio" : "", rastreioShopify && r ? "e atualizando o rastreio na Shopify (o cliente recebe e-mail)" : ""].filter(Boolean).join(", ");
    if (!window.confirm(`Marcar ${solucao === "troca" ? "a troca" : "o reenvio"} como feito${extras ? ` (${extras})` : ""}? A solicitação fica concluída e o cliente vê isso na consulta do protocolo.`)) return;
    if (r !== (t.rastreio_url ?? "") && !(await atualizar({ rastreio_url: r || null }))) return;
    // A troca é concluída mesmo se a Shopify recusar o rastreio (o link fica salvo e o cliente vê na consulta).
    const shopifyOk = rastreioShopify && r && rastreioOk !== false ? await rastreioNaShopify() : true;
    const feito = `${solucao === "troca" ? "Troca" : "Reenvio"} marcado como feito.`;
    if (await atualizar({ ...(n ? { novo_pedido_numero: n } : {}), status: "concluida" }, shopifyOk ? feito : undefined)) {
      setNumeroNovo("");
      if (!shopifyOk) setAviso({ ok: false, texto: `${feito} O rastreio não foi atualizado na Shopify (veja o histórico), mas o link ficou salvo e o cliente vê na consulta do protocolo.` });
    }
  }

  async function concluirVale() {
    const cod = codigoVale.trim();
    if (!cod) { setAviso({ ok: false, texto: "Informe o código do vale-compras criado na Shopify." }); return; }
    if (!window.confirm(`Marcar o vale-compras (${cod}) como enviado? A solicitação fica concluída e o cliente vê o código na consulta do protocolo.`)) return;
    if (await atualizar({ vale_codigo: cod, status: "concluida" }, "Vale-compras registrado.")) setCodigoVale("");
  }

  async function previaReembolso() {
    setOcupado(true);
    try {
      const r = await chamar<{ total: number }>({ acao: "previa_reembolso", id: t.id });
      setReembolso({ total: r.total, valor: r.total.toFixed(2).replace(".", ","), notificar: true });
    } catch (e) {
      setAviso({ ok: false, texto: `Não deu para calcular o reembolso: ${(e as Error).message}` });
    }
    setOcupado(false);
  }

  async function reembolsar() {
    if (!reembolso) return;
    const valor = Number(reembolso.valor.replace(/\./g, "").replace(",", "."));
    if (!(valor > 0) || valor > reembolso.total + 0.001) { setAviso({ ok: false, texto: `Valor inválido (máximo ${money2(reembolso.total)}).` }); return; }
    if (!window.confirm(`Estornar ${money2(valor)} no pedido ${t.order_number}? O dinheiro volta para o meio de pagamento do cliente e isso não pode ser desfeito.`)) return;
    setOcupado(true);
    try {
      const r = await chamar<{ valor: number }>({ acao: "reembolsar", id: t.id, valor, notificar: reembolso.notificar });
      setAviso({ ok: true, texto: `Reembolso de ${money2(r.valor)} feito. A solicitação foi concluída.` });
      setReembolso(null);
      onMudou();
    } catch (e) {
      setAviso({ ok: false, texto: `Não deu para reembolsar: ${(e as Error).message}` });
      setVt((x) => x + 1);
    }
    setOcupado(false);
  }

  const ehQuadro = t.motivo === "Quadro com avaria ou defeito";
  const valorItens = t.itens.reduce((s, i) => s + i.valor_unit * i.quantidade, 0);

  return (
    <Card className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <button type="button" className="mb-2 text-xs font-bold text-muted lg:hidden" onClick={onFechar}>← Voltar para a lista</button>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-[22px] font-extrabold">{t.protocolo}</h2>
            <Selo status={t.status} />
          </div>
          <p className="m-0 mt-1 text-[13px] text-muted">Aberta em {dataHora(t.criado_em)} · {haQuanto(t.criado_em)}</p>
        </div>
        <a className={btnSec + " inline-flex items-center"} href={linkPedido(t.store, t.order_id)} target="_blank" rel="noreferrer">
          Pedido {t.order_number} na Shopify ↗
        </a>
      </div>

      {aviso && (
        <div role="status" className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${aviso.ok ? "border-bom/30 bg-[#E3F4EA]" : "border-coral/50 bg-[#FFE9E9] text-ruim"}`}>
          <span>{aviso.texto}</span>
          <button type="button" className="text-xs font-bold text-muted" onClick={() => setAviso(null)}>Fechar</button>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-3">
        <Info rotulo="Cliente">
          <div className="font-semibold">{t.cliente_nome ?? "—"}</div>
          <div className="break-all text-muted">{t.email}</div>
          {t.telefone && <div className="text-muted">{t.telefone}</div>}
        </Info>
        <Info rotulo="Pedido original">
          <div className="font-semibold">{t.order_number}</div>
          <div className="text-muted">
            {t.pedido_em ? `Comprado em ${dataCurta(t.pedido_em)}` : ""}
            {t.entregue_em ? ` · entregue em ${dataCurta(t.entregue_em)}` : ""}
          </div>
          <div className="text-muted">Itens da solicitação: {money2(valorItens)}</div>
        </Info>
        <Info rotulo="O cliente quer">
          <div className="font-semibold">
            {SOLUCAO[t.solucao_pedida]}{t.solucao_pedida === "vale" && t.vale_valor != null ? ` de ${money2(t.vale_valor)}` : ""}
          </div>
          {t.vale_oferecido && <div className="text-[12px] text-muted">{t.solucao_pedida === "vale" ? "Aceitou o vale no lugar do reembolso" : "Recusou o vale-compras"}</div>}
          <div className="text-muted">Motivo: {t.motivo}</div>
        </Info>
      </div>

      <div>
        <h3 className="m-0 mb-1.5 text-sm font-extrabold">O que aconteceu</h3>
        <p className="m-0 whitespace-pre-wrap rounded-xl bg-ground px-4 py-3 text-sm">{t.descricao || "—"}</p>
      </div>

      {fotos.length > 0 && (
        <div>
          <h3 className="m-0 mb-1.5 text-sm font-extrabold">Fotos do cliente</h3>
          <div className="flex flex-wrap gap-2">
            {fotos.map((u, i) => (
              <a key={u} href={u} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-xl border border-line">
                <img src={u} alt={`Foto ${i + 1} enviada pelo cliente`} className="h-28 w-28 object-cover" />
              </a>
            ))}
          </div>
        </div>
      )}

      <div>
        <h3 className="m-0 mb-1.5 text-sm font-extrabold">Itens</h3>
        <div className="flex flex-col gap-2">
          {itens.map((i) => (
            <div key={i.line_id} className="flex gap-3 rounded-xl border border-line p-3">
              {i.imagem ? <img src={i.imagem} alt="" className="h-16 w-16 shrink-0 rounded-lg object-cover" /> : <div className="h-16 w-16 shrink-0 rounded-lg bg-soft" />}
              <div className="min-w-0 flex-1 text-sm">
                <div className="font-semibold">{i.quantidade}× {i.titulo}</div>
                <div className="text-muted">
                  {i.variante ?? "—"} · {money2(i.valor_unit)} cada
                </div>
                {i.nova_variante && (
                  <div className="mt-1.5 inline-flex items-center gap-1.5 rounded-lg bg-roxo-claro/60 px-2.5 py-1 text-[13px]">
                    <span className="text-muted">O cliente quer trocar por</span> <b className="text-roxo-texto">{i.nova_variante}</b>
                  </div>
                )}
                {visiveis(i.propriedades).length > 0 && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-[12px] font-bold text-muted">Personalização ({visiveis(i.propriedades).length})</summary>
                    <ul className="m-0 mt-1 list-none p-0 text-[12px] text-body">
                      {visiveis(i.propriedades).map((a) => (
                        <li key={a.key}><b>{a.key}:</b> {/^https?:\/\//.test(a.value ?? "") ? <a href={a.value!} target="_blank" rel="noreferrer" className="underline">abrir</a> : a.value}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Resolver: passo 1 escolhe a solução, passo 2 executa na Shopify */}
      <section aria-labelledby="resolver" className="overflow-hidden rounded-2xl border-2 border-roxo/40 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 bg-roxo-claro/50 px-5 py-3">
          <h3 id="resolver" className="m-0 text-[16px] font-extrabold">Resolver esta solicitação</h3>
          <span className="text-[12px] font-semibold text-body">
            {resolvida || t.status === "concluida" ? "Resolvida" : t.status === "recusada" ? "Recusada" : "Escolha a solução e finalize"}
          </span>
        </div>
        <div className="p-5">
          {resolvida ? (
            <div className="flex items-center gap-3 rounded-xl bg-[#E3F4EA] px-4 py-3 text-sm">
              <span aria-hidden="true" className="text-lg">✓</span>
              <span>
                {t.novo_pedido_numero && <>Pedido de {solucao === "troca" ? "troca" : "reenvio"} criado: <b>{t.novo_pedido_numero}</b>{" "}
                  <a className="underline" href={linkPedido(t.store, t.novo_pedido_id!)} target="_blank" rel="noreferrer">ver na Shopify ↗</a></>}
                {t.reembolso_valor != null && <>Reembolsado: <b>{money2(t.reembolso_valor)}</b> no pedido {t.order_number}</>}
              </span>
            </div>
          ) : fechada ? (
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <span className="text-muted">
                {t.status === "recusada" ? "Esta solicitação foi recusada." : (
                  <>✓ {SOLUCAO[solucao]} feita{t.novo_pedido_numero ? <> · pedido novo <b className="text-ink">{t.novo_pedido_numero}</b></> : ""}{t.vale_codigo ? <> · código <b className="text-ink">{t.vale_codigo}</b></> : ""}.
                    {t.rastreio_url && <> <a className="underline" href={t.rastreio_url} target="_blank" rel="noreferrer">rastreio ↗</a>{t.rastreio_shopify_em ? " (atualizado na Shopify)" : ""}</>}</>
                )}
              </span>
              <button type="button" className={btnSec} disabled={ocupado} onClick={() => atualizar({ status: "analise" })}>Reabrir</button>
            </div>
          ) : (
            <>
              <p className="m-0 text-[13px] font-extrabold text-muted">1. Como vamos resolver?</p>
              <div role="radiogroup" aria-label="Solução" className="mt-2 grid gap-2 sm:grid-cols-2">
                {OPCOES.map((o) => {
                  const on = solucao === o.id;
                  return (
                    <button
                      key={o.id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      disabled={ocupado}
                      onClick={() => !on && atualizar({ solucao: o.id })}
                      className={`flex items-start gap-2.5 rounded-xl border-2 p-3 text-left transition ${on ? "border-roxo bg-roxo-claro/40" : "border-line bg-white hover:border-roxo/40"}`}
                    >
                      <span aria-hidden="true" className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 ${on ? "border-roxo" : "border-line"}`}>
                        {on && <span className="h-2 w-2 rounded-full bg-roxo" />}
                      </span>
                      <span>
                        <span className="block text-sm font-extrabold">{o.nome}</span>
                        <span className="mt-0.5 block text-[12px] leading-snug text-muted">{o.desc}</span>
                        {t.solucao_pedida === o.id && <span className="mt-1 inline-block rounded-full bg-sol/60 px-2 py-px text-[11px] font-bold">o cliente pediu</span>}
                      </span>
                    </button>
                  );
                })}
              </div>

              <p className="m-0 mt-5 text-[13px] font-extrabold text-muted">2. Finalizar</p>
              {solucao === "vale" ? (
                <div className="mt-2 rounded-xl border border-line bg-ground p-4 text-sm">
                  <p className="m-0 font-bold">Por enquanto o vale-compras é criado à mão:</p>
                  <ol className="m-0 mt-1.5 pl-5 text-body">
                    <li>Na Shopify, em Produtos › Cartões-presente, criar um cartão de <b>{money2(t.vale_valor ?? valorItens)}</b>{t.vale_valor == null ? " (valor dos itens; some o bônus se quiser)" : ""} para {t.email}.</li>
                    <li>Copiar o código do cartão e colar aqui.</li>
                  </ol>
                  <div className="mt-3 flex flex-wrap items-end gap-3">
                    <label className="flex flex-col gap-1 text-[12px] font-bold text-muted">
                      Código do vale
                      <input className={`${inputCls} w-56 font-normal`} value={codigoVale} onChange={(e) => setCodigoVale(e.target.value)} placeholder="Ex.: ABCD 1234 EFGH 5678" />
                    </label>
                    <button type="button" className={`${btnPrim} min-h-11 px-5`} disabled={ocupado} onClick={concluirVale}>Marcar vale como enviado</button>
                  </div>
                </div>
              ) : solucao !== "reembolso" ? (
                <div className="mt-2 rounded-xl border border-line bg-ground p-4 text-sm">
                  <p className="m-0 font-bold">Por enquanto {solucao === "troca" ? "a troca" : "o reenvio"} é feito à mão:</p>
                  <ol className="m-0 mt-1.5 pl-5 text-body">
                    <li>{ehQuadro ? "Acionar a Go Quadros com as fotos da avaria para produzir um igual." : "Pedir o reembolso da peça na INK."}</li>
                    <li>Criar o pedido novo na Shopify{solucao === "troca" && itens.some((i) => i.nova_variante) ? " com o tamanho/modelo indicado nos itens acima" : " com a mesma personalização"}.</li>
                  </ol>
                  <div className="mt-3 flex flex-wrap items-end gap-3">
                    <label className="flex flex-col gap-1 text-[12px] font-bold text-muted">
                      Nº do pedido novo (opcional)
                      <input className={`${inputCls} w-44 font-normal`} value={numeroNovo} onChange={(e) => setNumeroNovo(e.target.value)} placeholder="Ex.: 26127900" />
                    </label>
                    <label className="flex min-w-[260px] flex-1 flex-col gap-1 text-[12px] font-bold text-muted">
                      Link de rastreio (opcional)
                      <input className={`${inputCls} font-normal`} value={rastreio} onChange={(e) => setRastreio(e.target.value)} placeholder="https://… (do fornecedor)" />
                    </label>
                    {rastreioOk !== false && (
                      <button type="button" className={btnSec} disabled={ocupado || !rastreio.trim()} onClick={rastreioNaShopify}
                        title={`Troca o rastreio do envio do pedido ${t.order_number} na Shopify e a Shopify manda o e-mail de atualização para o cliente`}>
                        Atualizar rastreio na Shopify
                      </button>
                    )}
                  </div>
                  {rastreioOk === false ? (
                    <p className="m-0 mt-2 text-[12px] text-muted">
                      Atualizar o rastreio direto na Shopify ainda não está liberado: falta a permissão de envios no app da loja. O link fica salvo aqui e o cliente vê na consulta do protocolo.
                    </p>
                  ) : (
                    <label className="mt-3 flex items-center gap-2 text-[13px] font-semibold">
                      <input type="checkbox" checked={rastreioShopify} disabled={!rastreio.trim()} onChange={(e) => setRastreioShopify(e.target.checked)} />
                      Ao finalizar, atualizar o rastreio no pedido {t.order_number} da Shopify e avisar o cliente por e-mail
                    </label>
                  )}
                  {t.rastreio_shopify_em && <p className="m-0 mt-1 text-[12px] text-bom">✓ Rastreio já atualizado na Shopify em {new Date(t.rastreio_shopify_em).toLocaleString("pt-BR")}.</p>}
                  <div className="mt-3">
                    <button type="button" className={`${btnPrim} min-h-11 px-5`} disabled={ocupado} onClick={concluirManual}>
                      Marcar {solucao === "troca" ? "troca" : "reenvio"} como feito
                    </button>
                  </div>
                </div>
              ) : !reembolso ? (
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <button type="button" className={`${btnPrim} min-h-11 px-5`} disabled={ocupado} onClick={previaReembolso}>Calcular reembolso…</button>
                  <span className="text-[12px] text-muted">Mostra o valor sugerido pela Shopify antes de estornar.</span>
                </div>
              ) : (
                <div className="mt-2 flex flex-wrap items-end gap-3 rounded-xl border border-line bg-ground p-3 text-sm">
                  <label className="flex flex-col gap-1 font-bold text-muted">
                    Valor a estornar (máx. {money2(reembolso.total)})
                    <input className={`${inputCls} w-36 font-normal`} inputMode="decimal" value={reembolso.valor} onChange={(e) => setReembolso({ ...reembolso, valor: e.target.value })} />
                  </label>
                  <label className="flex items-center gap-2 pb-2 font-semibold">
                    <input type="checkbox" checked={reembolso.notificar} onChange={(e) => setReembolso({ ...reembolso, notificar: e.target.checked })} />
                    Avisar o cliente por e-mail (Shopify)
                  </label>
                  <button type="button" className={btnPrim} disabled={ocupado} onClick={reembolsar}>Confirmar reembolso</button>
                  <button type="button" className={btnSec} disabled={ocupado} onClick={() => setReembolso(null)}>Cancelar</button>
                  <p className="m-0 w-full text-[12px] text-muted">O valor sugerido é o que a Shopify calcula para estes itens (sem frete). O estorno sai pelo mesmo meio de pagamento do pedido.</p>
                </div>
              )}

              <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-3 text-[13px]">
                <span className="font-bold text-muted">Andamento:</span>
                {t.status === "nova" && <button type="button" className={linkCls} disabled={ocupado} onClick={() => atualizar({ status: "analise" })}>Colocar em análise</button>}
                {t.status !== "aprovada" && <button type="button" className={linkCls} disabled={ocupado} onClick={() => atualizar({ status: "aprovada" }, "Solicitação aprovada.")}>Aprovar (resolver depois)</button>}
                <button type="button" className={linkCls} disabled={ocupado} title="Resolvido fora do Pharol" onClick={() => atualizar({ status: "concluida" }, "Marcada como concluída.")}>Concluir sem registrar</button>
                <button type="button" className={`${linkBase} text-ruim`} disabled={ocupado} onClick={() => { if (window.confirm("Recusar esta solicitação? Lembre de escrever o motivo na resposta para o cliente.")) atualizar({ status: "recusada" }); }}>Recusar</button>
              </div>
            </>
          )}
        </div>
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <h3 className="m-0 mb-1.5 text-sm font-extrabold">Resposta para o cliente</h3>
          <textarea className={`${inputCls} min-h-24 py-2`} value={resposta} onChange={(e) => setResposta(e.target.value)}
            placeholder="O cliente vê este recado ao consultar o protocolo na página de trocas." />
          <button type="button" className={`${btnSec} mt-2`} disabled={ocupado || resposta === t.resposta_cliente} onClick={() => atualizar({ resposta_cliente: resposta }, "Resposta salva. O cliente vê na consulta do protocolo.")}>Salvar resposta</button>
        </div>
        <div>
          <h3 className="m-0 mb-1.5 text-sm font-extrabold">Nota interna</h3>
          <textarea className={`${inputCls} min-h-24 py-2`} value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Só o time vê." />
          <button type="button" className={`${btnSec} mt-2`} disabled={!nota.trim()} onClick={salvarNota}>Adicionar nota</button>
        </div>
      </div>

      <div>
        <h3 className="m-0 mb-1.5 text-sm font-extrabold">Histórico</h3>
        {!eventos ? <p className="text-sm text-muted">Carregando…</p> : (
          <ol className="m-0 flex list-none flex-col gap-2 p-0">
            {eventos.map((e) => (
              <li key={e.id} className={`rounded-xl border px-3 py-2 text-sm ${e.tipo === "nota" ? "border-sol/60 bg-[#FFFBEA]" : e.tipo === "erro" ? "border-coral/50 bg-[#FFF3F3]" : "border-line"}`}>
                <div className="flex flex-wrap justify-between gap-2 text-[12px] text-muted">
                  <span className="font-bold">{e.quem === "cliente" ? "Cliente" : e.quem || "Pharol"}{e.tipo === "nota" ? " · nota interna" : e.publico ? " · o cliente vê" : ""}</span>
                  <span>{dataHora(e.em)}</span>
                </div>
                <div className="mt-0.5 whitespace-pre-wrap">{e.texto}</div>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Card>
  );
}

function Info({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-line px-4 py-3 text-sm">
      <div className="mb-1 text-[12px] font-bold uppercase tracking-wide text-muted">{rotulo}</div>
      {children}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------

function Indicadores({ store, tick }: { store: string; tick: number }) {
  const { period } = usePeriod();
  const v = useDataVersion();
  const [st, setSt] = useState<{ data?: Resumo; error?: string }>({});
  useEffect(() => {
    setSt({});
    supabase.rpc("trocas_resumo", { p_store: store, p_inicio: period.start, p_fim: period.end }).then(({ data, error }) =>
      setSt(error ? { error: error.message } : { data: data as Resumo }));
  }, [store, period.start, period.end, v, tick]);

  if (st.error) return <ErrorBox message={st.error} />;
  if (!st.data) return <Loading />;
  const r = st.data;
  const taxa = r.itens_vendidos > 0 ? (r.itens / r.itens_vendidos) * 100 : 0;
  const maxMotivo = Math.max(1, ...r.por_motivo.map((m) => m.n));
  const maxFam = Math.max(1, ...r.por_familia.map((m) => m.qtd));

  return (
    <>
      <p className="m-0 text-sm text-muted">{diaMes(period.start)} a {diaMes(period.end)} · pela data em que o cliente abriu a solicitação</p>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Kpi label="Solicitações" value={num(r.total)} sub={`${num(r.itens)} ${r.itens === 1 ? "item" : "itens"}`} />
        <Kpi label="Taxa de troca" value={pct(taxa)} sub={`dos ${num(r.itens_vendidos)} itens vendidos no período`} />
        <Kpi label="Abertas agora" value={num(r.abertas)} sub={r.novas ? `${num(r.novas)} sem resposta` : "nenhuma nova"} />
        <Kpi label="Reembolsado" value={money2(r.reembolsado)} sub={r.tempo_medio_h != null ? `resolve em ${r.tempo_medio_h < 48 ? `${Math.round(r.tempo_medio_h)} h` : `${Math.round(r.tempo_medio_h / 24)} dias`} em média` : undefined} />
        <Kpi
          label="Vale no lugar do reembolso"
          value={r.vale_oferecido ? pct((r.vale_aceito / r.vale_oferecido) * 100) : "—"}
          sub={r.vale_oferecido ? `${num(r.vale_aceito)} de ${num(r.vale_oferecido)} aceitaram · ${money2(r.vale_total)} em vales` : "nenhuma oferta no período"}
        />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Por motivo">
          {r.por_motivo.length === 0 ? <Empty>Sem solicitações no período.</Empty> : (
            <ul className="m-0 mt-3 flex list-none flex-col gap-2.5 p-0 text-sm">
              {r.por_motivo.map((m) => (
                <li key={m.motivo} className="flex items-center gap-3">
                  <span className="w-48 shrink-0 truncate">{m.motivo}</span>
                  <ShareBar value={m.n} max={maxMotivo} />
                  <span className="w-10 text-right font-bold">{num(m.n)}</span>
                </li>
              ))}
            </ul>
          )}
          {r.total > 0 && (
            <p className="m-0 mt-4 text-[13px] text-muted">
              Solução: {(Object.keys(SOLUCAO) as Solucao[]).filter((s) => r.por_solucao[s]).map((s) => `${SOLUCAO[s]} ${num(r.por_solucao[s]!)}`).join(" · ")}
            </p>
          )}
        </Card>
        <Card title="Produtos com mais trocas" extra="itens por família">
          {r.por_familia.length === 0 ? <Empty>Sem solicitações no período.</Empty> : (
            <ul className="m-0 mt-3 flex list-none flex-col gap-2.5 p-0 text-sm">
              {r.por_familia.map((f) => (
                <li key={f.familia} className="flex items-center gap-3">
                  <span className="w-48 shrink-0 truncate" title={f.nome ?? f.familia}><b>{f.familia}</b> {f.nome}</span>
                  <ShareBar value={f.qtd} max={maxFam} />
                  <span className="w-10 text-right font-bold">{num(f.qtd)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}

// ------------------------------------------------------------------------------------------------

function Configuracao({ store, onFechar }: { store: string; onFechar: () => void }) {
  const [c, setC] = useState<Config | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [salvo, setSalvo] = useState(false);
  useEffect(() => {
    supabase.rpc("trocas_config_ler", { p_store: store }).then(({ data, error }) => (error ? setErro(error.message) : setC(data as Config)));
  }, [store]);

  if (erro) return <ErrorBox message={erro} />;
  if (!c) return <Loading texto="Abrindo a política…" />;

  const mudaMotivo = (i: number, m: Partial<Motivo>) => setC({ ...c, motivos: c.motivos.map((x, k) => (k === i ? { ...x, ...m } : x)) });
  const alternaSol = (i: number, s: Solucao) => {
    const atual = c.motivos[i].solucoes ?? [];
    mudaMotivo(i, { solucoes: atual.includes(s) ? atual.filter((x) => x !== s) : [...atual, s] });
  };

  async function salvar() {
    if (!c) return;
    const motivos = c.motivos.filter((m) => m.nome.trim()).map((m) => ({ ...m, nome: m.nome.trim() }));
    if (!motivos.length) { setErro("Deixe pelo menos um motivo."); return; }
    if (motivos.some((m) => !m.solucoes?.length)) { setErro("Cada motivo precisa de pelo menos uma solução."); return; }
    const { error } = await supabase.rpc("trocas_config_salvar", {
      p_store: store,
      p: { ativo: c.ativo, prazo_dias: c.prazo_dias, motivos, texto_intro: c.texto_intro, discord_canal: c.discord_canal ?? "", vale_ativo: c.vale_ativo, vale_bonus: c.vale_bonus },
    });
    if (error) setErro(error.message); else { setErro(null); setSalvo(true); setTimeout(() => setSalvo(false), 2500); }
  }

  return (
    <Card title="Política de trocas" extra={<button type="button" className="font-bold" onClick={onFechar}>Fechar</button>}>
      <div className="mt-4 grid gap-4 md:grid-cols-[auto_auto_1fr]">
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" checked={c.ativo} onChange={(e) => setC({ ...c, ativo: e.target.checked })} />
          Receber solicitações na página da loja
        </label>
        <label className="flex items-center gap-2 text-sm font-semibold">
          Prazo
          <input type="number" min={1} max={365} className={`${inputCls} w-20`} value={c.prazo_dias} onChange={(e) => setC({ ...c, prazo_dias: Math.max(1, Number(e.target.value) || 1) })} />
          dias
        </label>
        <p className="m-0 self-center text-[12px] text-muted">Contados da entrega, quando a Shopify tem a data; senão, da compra.</p>
      </div>
      <label className="mt-4 block text-sm font-semibold">
        Texto no topo da página
        <textarea className={`${inputCls} mt-1 min-h-16 py-2 font-normal`} value={c.texto_intro} onChange={(e) => setC({ ...c, texto_intro: e.target.value })} />
      </label>

      <h3 className="m-0 mt-5 text-sm font-extrabold">Motivos</h3>
      <p className="m-0 mt-0.5 text-[12px] text-muted">Na ordem em que aparecem para o cliente. Marque as soluções que o cliente pode escolher em cada motivo.</p>
      <div className="mt-2 flex flex-col gap-2">
        {c.motivos.map((m, i) => (
          <div key={i} className="flex flex-wrap items-center gap-3 rounded-xl border border-line px-3 py-2 text-sm">
            <input className={`${inputCls} min-w-[220px] flex-1`} value={m.nome} onChange={(e) => mudaMotivo(i, { nome: e.target.value })} aria-label="Nome do motivo" />
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={m.foto} onChange={(e) => mudaMotivo(i, { foto: e.target.checked })} /> Foto obrigatória</label>
            {SOLUCOES_MOTIVO.map((s) => (
              <label key={s} className="flex items-center gap-1.5">
                <input type="checkbox" checked={(m.solucoes ?? []).includes(s)} onChange={() => alternaSol(i, s)} /> {s === "troca" ? "Troca" : s === "reenvio" ? "Reenvio" : "Reembolso"}
              </label>
            ))}
            <span className="ml-auto flex gap-1">
              <button type="button" className="px-1 text-muted" aria-label="Subir" disabled={i === 0}
                onClick={() => { const a = [...c.motivos]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; setC({ ...c, motivos: a }); }}>↑</button>
              <button type="button" className="px-1 text-muted" aria-label="Remover motivo" onClick={() => setC({ ...c, motivos: c.motivos.filter((_, k) => k !== i) })}>✕</button>
            </span>
          </div>
        ))}
      </div>
      <button type="button" className={`${btnSec} mt-2`} onClick={() => setC({ ...c, motivos: [...c.motivos, { nome: "", foto: false, solucoes: ["troca", "reenvio", "reembolso"] }] })}>Adicionar motivo</button>

      <h3 className="m-0 mt-5 text-sm font-extrabold">Vale-compras no lugar do reembolso</h3>
      <p className="m-0 mt-0.5 text-[12px] text-muted">Quando o cliente escolhe reembolso, a página oferece um vale no valor dos itens + o bônus.</p>
      <div className="mt-2 flex flex-wrap items-center gap-5 text-sm font-semibold">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={c.vale_ativo} onChange={(e) => setC({ ...c, vale_ativo: e.target.checked })} />
          Oferecer vale-compras
        </label>
        <label className="flex items-center gap-2">
          Bônus de R$
          <input type="number" min={0} step={1} className={`${inputCls} w-24`} value={c.vale_bonus} disabled={!c.vale_ativo}
            onChange={(e) => setC({ ...c, vale_bonus: Math.max(0, Number(e.target.value) || 0) })} />
        </label>
      </div>

      <label className="mt-5 block text-sm font-semibold">
        Canal do Discord para avisar solicitações novas (ID do canal)
        <input className={`${inputCls} mt-1 max-w-sm font-normal`} placeholder="Ex.: 1561807227365498970" value={c.discord_canal ?? ""} onChange={(e) => setC({ ...c, discord_canal: e.target.value.replace(/\D/g, "") })} />
      </label>

      <div className="mt-5 flex items-center gap-3">
        <button type="button" className={btnPrim} onClick={salvar}>Salvar política</button>
        {salvo && <span className="text-sm font-bold text-bom">Salvo!</span>}
        <span className="ml-auto text-[12px] text-muted">Próximo protocolo: {c.prefixo}-{String(c.proximo_numero).padStart(4, "0")}</span>
      </div>
    </Card>
  );
}
