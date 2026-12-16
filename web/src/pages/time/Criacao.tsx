import { useCallback, useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import { MARCAS, useTabela, type Produto } from "../../lib/time";
import { Card } from "../../components/ui";
import { btnPrim, btnSec, inputCls, Rotulo, type Recado } from "../../components/time";

// Criação do produto na Shopify pelo Claude (função criar-produto), no lugar do envio ao Grok.
// 1. "Criar com o Claude": o Claude escreve título e descrição de cada modelo a partir da ficha e do produto padrão.
// 2. O time revisa/edita e clica "Criar na Shopify": o Pharol duplica o padrão, troca textos e tags, deixa não listado.

const STATUS: Record<string, string> = { ACTIVE: "Ativo", DRAFT: "Rascunho", UNLISTED: "Não listado", ARCHIVED: "Arquivado" };
type Achado = { product_id: string; title: string; status: string; online_url: string | null; letra: string | null; codigo: string | null };
type Texto = { letra: string; modelo: string; codigo: string; padrao: string; titulo: string; descricao_html: string; seo_titulo?: string; seo_descricao?: string };
type Criado = { letra: string; codigo: string; titulo: string; admin_url: string; avisos: string[] };

async function chamar<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("criar-produto", { body });
  if (error) {
    let msg = error.message;
    try { const b = await (error as { context?: Response }).context?.json(); if (b?.erro) msg = b.erro; } catch { /* sem corpo */ }
    throw new Error(msg);
  }
  if ((data as { erro?: string })?.erro) throw new Error((data as { erro: string }).erro);
  return data as T;
}

/** Dentro do cartão do produto: criar na Shopify com o Claude e ver o que já existe com o código. */
export function CriacaoPainel({ p, setRecado, onRecarregar }: { p: Produto; setRecado: (r: Recado) => void; onRecarregar: () => void }) {
  const [achados, setAchados] = useState<Achado[] | null>(null);
  const [etapa, setEtapa] = useState<"parado" | "escrevendo" | "revisar" | "criando">("parado");
  const [textos, setTextos] = useState<Texto[]>([]);
  const [avisos, setAvisos] = useState<string[]>([]);
  const [obs, setObs] = useState("");
  const [criados, setCriados] = useState<Criado[] | null>(null);

  const carregar = useCallback(() => {
    supabase.rpc("lancamento_shopify", { p_codigo: p.codigo }).then(({ data }) => setAchados((data ?? []) as Achado[]));
  }, [p.codigo]);
  useEffect(() => { carregar(); }, [carregar]);

  const escrever = async () => {
    setEtapa("escrevendo"); setCriados(null);
    try {
      const r = await chamar<{ modelos: Texto[]; avisos: string[]; observacoes: string }>({ acao: "escrever", id: p.id });
      setTextos(r.modelos); setAvisos(r.avisos ?? []); setObs(r.observacoes ?? ""); setEtapa("revisar");
    } catch (e) { setEtapa("parado"); setRecado({ tipo: "erro", texto: e instanceof Error ? e.message : String(e) }); }
  };
  const criar = async () => {
    setEtapa("criando");
    try {
      const r = await chamar<{ criados: Criado[]; erros: string[] }>({ acao: "criar", id: p.id, textos });
      setCriados(r.criados); setEtapa("parado"); onRecarregar(); setTimeout(carregar, 60000);
      setRecado(r.erros.length
        ? { tipo: r.criados.length ? "aviso" : "erro", texto: `${r.criados.length} criado(s). Não deu: ${r.erros.join(" · ")}` }
        : { tipo: "ok", texto: `${r.criados.length} produto(s) criados na Shopify da ${MARCAS[p.marca]}, não listados.` });
    } catch (e) { setEtapa("revisar"); setRecado({ tipo: "erro", texto: e instanceof Error ? e.message : String(e) }); }
  };
  const copiarFicha = async () => {
    const { data, error } = await supabase.rpc("lancamento_ficha", { p_id: p.id });
    if (error) { setRecado({ tipo: "erro", texto: error.message }); return; }
    await navigator.clipboard?.writeText(JSON.stringify(data, null, 2));
    setRecado({ tipo: "ok", texto: "Ficha copiada." });
  };
  // Grok: continua cuidando do Customily e das demais etapas enquanto o fluxo novo é definido
  const [enviandoGrok, setEnviandoGrok] = useState(false);
  const enviarGrok = async () => {
    setEnviandoGrok(true);
    const { data: req, error } = await supabase.rpc("lancamento_enviar_grok", { p_id: p.id });
    if (error) { setEnviandoGrok(false); setRecado({ tipo: "erro", texto: error.message }); return; }
    type Resp = { status?: number; erro?: string; corpo?: string };
    let resp: Resp | null = null;
    for (let i = 0; i < 6 && !resp; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const { data } = await supabase.rpc("grok_resposta", { p_req: req });
      if (data) resp = data as Resp;
    }
    setEnviandoGrok(false);
    onRecarregar();
    if (!resp) setRecado({ tipo: "aviso", texto: "Enviado. O Grok ainda não respondeu; confira no chat dele." });
    else if (resp.status && resp.status < 300) setRecado({ tipo: "ok", texto: `${p.codigo} enviado ao Grok da ${MARCAS[p.marca]}.` });
    else setRecado({ tipo: "erro", texto: `O Grok recusou (${resp.status ?? "sem resposta"}): ${resp.erro ?? resp.corpo ?? ""}` });
  };
  const enviadoGrok = p.checks.includes("grok.enviado");
  const muda = (i: number, k: keyof Texto, v: string) => setTextos((t) => t.map((x, j) => (j === i ? { ...x, [k]: v } : x)));

  return (
    <div className="rounded-xl border border-line p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 text-sm font-bold">Grok, Claude e Shopify</h3>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnSec} onClick={copiarFicha}>Copiar ficha</button>
          <button type="button" className={btnSec} disabled={enviandoGrok} onClick={enviarGrok}
            title="O Grok cria o Customily e as demais etapas">
            {enviandoGrok ? "Enviando…" : enviadoGrok ? "Enviar de novo ao Grok" : "Enviar para o Grok"}
          </button>
          {etapa !== "revisar" && (
            <button type="button" className={btnPrim} disabled={etapa !== "parado"} onClick={escrever}>
              {etapa === "escrevendo" ? "O Claude está escrevendo…" : etapa === "criando" ? "Criando…" : "Criar com o Claude"}
            </button>
          )}
        </div>
      </div>
      <p className="mb-0 mt-2 text-xs text-muted">
        <b className="text-ink">Grok:</b> Customily e as demais etapas, como antes. <b className="text-ink">Claude:</b> o Claude escreve título e descrição de cada modelo a partir da ficha, seguindo o produto padrão do modelo. Você revisa e o Pharol cria
        na Shopify uma cópia do padrão (variantes, preços, opções), sem imagens, <b>não listada</b>, com as tags <b className="font-mono text-ink">{p.codigo}</b> e{" "}
        <b className="font-mono text-ink">{p.codigo}-letra</b>.
      </p>

      {etapa === "revisar" || etapa === "criando" ? (
        <div className="mt-3 flex flex-col gap-3">
          {avisos.map((a) => <p key={a} className="m-0 rounded-lg bg-[#FBEFD0] px-3 py-2 text-xs text-[#8A5A00]">{a}</p>)}
          {obs && <p className="m-0 text-xs text-muted"><strong className="text-ink">O Claude pede para conferir:</strong> {obs}</p>}
          {textos.map((t, i) => (
            <div key={t.letra} className="rounded-lg border border-line p-3">
              <div className="text-xs text-muted"><b className="font-mono text-ink">{t.codigo}</b> · {t.modelo} · cópia de “{t.padrao}”</div>
              <label className="mt-2 block"><Rotulo>Título</Rotulo>
                <input className={`${inputCls} mt-1`} value={t.titulo} onChange={(e) => muda(i, "titulo", e.target.value)} />
              </label>
              <details className="mt-2">
                <summary className="cursor-pointer text-[13px] font-semibold">Descrição (prévia)</summary>
                <div className="prose-sm mt-2 max-h-72 overflow-auto rounded-lg bg-soft p-3 text-[13px]" dangerouslySetInnerHTML={{ __html: t.descricao_html }} />
                <label className="mt-2 block text-xs font-semibold">Editar HTML
                  <textarea rows={6} className={`${inputCls} mt-1 py-2 font-mono text-xs`} value={t.descricao_html} onChange={(e) => muda(i, "descricao_html", e.target.value)} />
                </label>
                <label className="mt-2 block text-xs font-semibold">Título SEO
                  <input className={`${inputCls} mt-1`} value={t.seo_titulo ?? ""} onChange={(e) => muda(i, "seo_titulo", e.target.value)} />
                </label>
                <label className="mt-2 block text-xs font-semibold">Descrição SEO
                  <input className={`${inputCls} mt-1`} value={t.seo_descricao ?? ""} onChange={(e) => muda(i, "seo_descricao", e.target.value)} />
                </label>
              </details>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnPrim} disabled={etapa === "criando" || !textos.length} onClick={criar}>
              {etapa === "criando" ? "Criando na Shopify…" : `Criar ${textos.length} na Shopify (não listado)`}
            </button>
            <button type="button" className={btnSec} disabled={etapa === "criando"} onClick={escrever}>Escrever de novo</button>
            <button type="button" className={btnSec} disabled={etapa === "criando"} onClick={() => setEtapa("parado")}>Cancelar</button>
          </div>
        </div>
      ) : null}

      {criados && criados.length > 0 && (
        <ul className="m-0 mt-3 list-none space-y-1 p-0 text-[13px]">
          {criados.map((c) => (
            <li key={c.letra}>
              <b className="font-mono">{c.codigo}</b> <a href={c.admin_url} target="_blank" rel="noreferrer">{c.titulo}</a>
              {c.avisos.length > 0 && <span className="ml-1 text-xs text-[#8A5A00]">· {c.avisos.join("; ")}</span>}
            </li>
          ))}
          <li className="text-xs text-muted">Falta: imagens/mockups, Customily e ativar quando estiver pronto.</li>
        </ul>
      )}

      <div className="mt-3">
        <div className="text-xs font-semibold text-muted">Na Shopify com este código</div>
        {achados === null ? <p className="mt-1 text-xs text-muted">Carregando…</p> : achados.length === 0 ? (
          <p className="mt-1 text-xs text-muted">Nenhum produto ainda.</p>
        ) : (
          <ul className="m-0 mt-1 list-none space-y-1 p-0 text-[13px]">
            {achados.map((a) => (
              <li key={a.product_id} className="flex flex-wrap items-center gap-2">
                <span className={`rounded px-1.5 font-mono text-xs font-bold ${a.codigo ? "bg-soft" : "bg-[#FBE0DD] text-ruim"}`}>{a.codigo ?? "sem tag de modelo"}</span>
                {a.online_url ? <a href={a.online_url} target="_blank" rel="noreferrer" className="hover:underline">{a.title}</a> : <span>{a.title}</span>}
                <span className="text-xs text-muted">{STATUS[a.status] ?? a.status}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

type Padrao = { store: string; letra: string; product_id: string; titulo: string | null; atualizado_por: string | null };
type Letra = { letra: string; modelo: string };
type Opcao = { product_id: string; title: string; letra: string; store: string; status: string };
type Status = { tem_chave: boolean; final: string | null; modelo: string };
type TamanhoPadrao = { id: string; nome: string; posicao: number };

/** Time › Integrações (admin): chave do Claude, produto padrão de cada modelo e tamanhos padrão. */
export function ClaudeConfig() {
  const [st, setSt] = useState<Status | null>(null);
  const [chave, setChave] = useState("");
  const [modelo, setModelo] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  // modelo_padrao e produto_letras não têm coluna id (useTabela ordena por id), então leitura direta
  const [padroes, setPadroes] = useState<{ data?: Padrao[] }>({});
  const [letras, setLetras] = useState<{ data?: Letra[] }>({});
  const [versao, setVersao] = useState(0);
  useEffect(() => {
    supabase.from("modelo_padrao").select("*").then(({ data }) => setPadroes({ data: (data ?? []) as Padrao[] }));
    supabase.from("produto_letras").select("letra,modelo").order("letra").then(({ data }) => setLetras({ data: (data ?? []) as Letra[] }));
  }, [versao]);
  const tams = useTabela<TamanhoPadrao>("tamanhos_padrao", "posicao");
  const [opcoes, setOpcoes] = useState<Opcao[]>([]);
  const [novoTam, setNovoTam] = useState("");

  const carregar = useCallback(() => {
    supabase.rpc("claude_config_status").then(({ data }) => { setSt(data as Status); setModelo((data as Status)?.modelo ?? ""); });
  }, []);
  useEffect(() => {
    carregar();
    // produtos com código e modelo, para escolher o padrão
    supabase.from("v_produto_codigos").select("product_id,title,letra,store,status").neq("status", "ARCHIVED").order("title").limit(5000)
      .then(({ data }) => setOpcoes((data ?? []) as Opcao[]));
  }, [carregar]);

  const salvarChave = async () => {
    const { error } = await supabase.rpc("claude_config_salvar", { p_token: chave || null, p_modelo: modelo || null });
    setMsg(error ? `Erro: ${error.message}` : "Configuração do Claude salva."); setChave(""); carregar();
  };
  const trocarPadrao = async (store: string, letra: string, product_id: string) => {
    const o = opcoes.find((x) => x.product_id === product_id);
    const { error } = product_id
      ? await supabase.from("modelo_padrao").upsert({ store, letra, product_id, titulo: o?.title ?? null, atualizado_por: "tela", updated_at: new Date().toISOString() })
      : await supabase.from("modelo_padrao").delete().eq("store", store).eq("letra", letra);
    setMsg(error ? `Erro: ${error.message}` : "Produto padrão salvo."); setVersao((v) => v + 1);
  };
  const addTam = async () => {
    const nome = novoTam.trim().replace(/\s*[x×X*]\s*/, "x");
    if (!nome) return;
    const { error } = await supabase.from("tamanhos_padrao").insert({ nome: /^\d+x\d+$/.test(nome) ? `${nome}cm` : nome, posicao: (tams.data?.length ?? 0) + 1 });
    setMsg(error ? `Erro: ${error.message}` : null); setNovoTam(""); tams.recarregar();
  };
  const tirarTam = async (id: string) => { await supabase.from("tamanhos_padrao").delete().eq("id", id); tams.recarregar(); };

  return (
    <Card title="Criação de produtos com o Claude">
      {msg && <p role="status" className="mt-2 text-sm font-semibold">{msg}</p>}
      <div className="mt-3 grid gap-5 md:grid-cols-2">
        <div>
          <h3 className="m-0 text-sm font-bold">Chave da API da Anthropic</h3>
          <p className="mt-1 text-xs text-muted">Crie em console.anthropic.com › API Keys. Fica só no banco; a tela mostra apenas o final.
            {st?.tem_chave ? <> Chave atual: <b className="font-mono">…{st.final}</b>.</> : <b className="text-ruim"> Nenhuma chave salva.</b>}</p>
          <input className={`${inputCls} mt-2 font-mono`} type="password" autoComplete="off" placeholder="sk-ant-…" value={chave} onChange={(e) => setChave(e.target.value)} />
          <label className="mt-2 block text-xs font-semibold">Modelo
            <input className={`${inputCls} mt-1 font-mono`} value={modelo} onChange={(e) => setModelo(e.target.value)} />
          </label>
          <button type="button" className={`${btnPrim} mt-3`} disabled={!chave.trim() && modelo === st?.modelo} onClick={salvarChave}>Salvar</button>
        </div>
        <div>
          <h3 className="m-0 text-sm font-bold">Tamanhos padrão (quadros e pôsteres)</h3>
          <p className="mt-1 text-xs text-muted">Aparecem para marcar no cadastro do produto. O time também pode digitar um tamanho só daquele produto.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {(tams.data ?? []).map((t) => (
              <span key={t.id} className="flex items-center gap-1 rounded-full border border-line bg-white px-3 py-1 text-[13px]">
                {t.nome}<button type="button" aria-label={`Tirar ${t.nome}`} className="font-bold text-muted" onClick={() => tirarTam(t.id)}>×</button>
              </span>
            ))}
          </div>
          <div className="mt-2 flex gap-2">
            <input className={`${inputCls} w-40`} placeholder="ex.: 50x70" value={novoTam} onChange={(e) => setNovoTam(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addTam(); }} />
            <button type="button" className={btnSec} disabled={!novoTam.trim()} onClick={addTam}>Adicionar</button>
          </div>
        </div>
      </div>
      <h3 className="mb-0 mt-6 text-sm font-bold">Produto padrão de cada modelo</h3>
      <p className="mt-1 text-xs text-muted">O produto novo nasce como cópia deste (variantes, preços, opções e a estrutura da descrição). O ideal é um produto feito só para ser padrão.
        Os atuais vieram do mais vendido de cada modelo nos últimos 90 dias.</p>
      <div className="mt-2 grid gap-4 md:grid-cols-2">
        {(["aphago", "abrasso"] as const).map((store) => (
          <div key={store}>
            <div className="text-[13px] font-bold">{store === "aphago" ? "Aphago" : "Abrasso"}</div>
            <ul className="m-0 mt-1 list-none p-0">
              {(letras.data ?? []).map((l) => {
                const atual = (padroes.data ?? []).find((x) => x.store === store && x.letra === l.letra);
                const lista = opcoes.filter((o) => o.store === store && o.letra === l.letra);
                return (
                  <li key={l.letra} className="flex items-center gap-2 border-t border-soft py-1.5 text-[13px]">
                    <span className="w-36 shrink-0 font-semibold">{l.modelo}</span>
                    <select aria-label={`Padrão de ${l.modelo} na ${store}`} className="min-h-8 min-w-0 flex-auto rounded-md border border-line px-1.5 text-[13px]"
                      value={atual?.product_id ?? ""} onChange={(e) => trocarPadrao(store, l.letra, e.target.value)}>
                      <option value="">— sem padrão —</option>
                      {atual && !lista.some((o) => o.product_id === atual.product_id) && <option value={atual.product_id}>{atual.titulo ?? atual.product_id}</option>}
                      {lista.map((o) => <option key={o.product_id} value={o.product_id}>{o.title}{o.status !== "ACTIVE" ? ` (${STATUS[o.status] ?? o.status})` : ""}</option>)}
                    </select>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </Card>
  );
}
