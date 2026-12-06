// Troca um código de produto no nome dos anúncios do Meta (ex.: AP0227 -> AP0214) e no histórico do Pharol.
// Corpo: { "store": "aphago" | "abrasso", "de": "AP0227", "para": "AP0214", "simular"?: true }
// Usa o token salvo no Pharol (meta_tokens, precisa de ads_management). Chamada pelo banco (run_sync), com x-sync-key.
// Só mexe em anúncios cujo nome tem o código "de" como palavra solta ou entre parênteses (com ou sem -letra).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const GRAPH = "https://graph.facebook.com/v24.0";
const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const CODIGO = /^(AP|AB)\d{4}$/;

Deno.serve(async (req) => {
  const { data: ok } = await supabase.rpc("check_sync_key", { k: req.headers.get("x-sync-key") ?? "" });
  if (ok !== true) return new Response("unauthorized", { status: 401 });

  const { store, de, para, simular } = await req.json().catch(() => ({}));
  if (!store || !CODIGO.test(de ?? "") || !CODIGO.test(para ?? "") || de === para) {
    return Response.json({ erro: "informe store, de e para (ex.: AP0227 -> AP0214)" }, { status: 400 });
  }
  const { data: tk } = await supabase.from("meta_tokens").select("token").eq("store", store).maybeSingle();
  const token = tk?.token ?? Deno.env.get(`META_ACCESS_TOKEN_${String(store).toUpperCase()}`);
  if (!token) return Response.json({ erro: "sem token do Meta para a loja" }, { status: 400 });

  // código "de" solto (separado por não-letra/número) ou com -letra; mantém o que vier depois
  const re = new RegExp(`(^|[^A-Za-z0-9])${de}(?=(-[A-Za-z])?([^A-Za-z0-9]|$))`, "gi");
  const trocar = (nome: string) => nome.replace(re, (_m, antes: string) => `${antes}${para}`);

  // anúncios atuais (meta_anuncios) + nomes antigos do histórico (ad_spend)
  const { data: atuais } = await supabase.from("meta_anuncios").select("ad_id, nome").eq("store", store).ilike("nome", `%${de}%`);
  const { data: hist } = await supabase.from("ad_spend").select("ad_id, ad_name").eq("store", store).eq("platform", "meta").ilike("ad_name", `%${de}%`);
  const ids = new Set<string>([...(atuais ?? []).map((a) => a.ad_id), ...(hist ?? []).map((h) => h.ad_id)]);

  const resultado: { ad_id: string; antes: string | null; depois: string | null; meta: string }[] = [];
  for (const id of ids) {
    // nome atual direto do Meta (o do Pharol pode estar atrasado)
    const r = await fetch(`${GRAPH}/${id}?fields=name&access_token=${token}`);
    const atual = await r.json();
    if (!r.ok) { resultado.push({ ad_id: id, antes: null, depois: null, meta: `erro ao ler: ${atual?.error?.message ?? r.status}` }); continue; }
    const antes: string = atual.name;
    const depois = trocar(antes);
    if (depois === antes) { resultado.push({ ad_id: id, antes, depois, meta: "nome no Meta já sem o código" }); continue; }
    if (simular) { resultado.push({ ad_id: id, antes, depois, meta: "simulado" }); continue; }
    const w = await fetch(`${GRAPH}/${id}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ name: depois, access_token: token }),
    });
    const wj = await w.json();
    resultado.push({ ad_id: id, antes, depois, meta: w.ok && wj?.success !== false ? "renomeado" : `erro: ${wj?.error?.message ?? w.status}` });
  }

  // histórico do Pharol: troca o código nos nomes antigos (o gasto antigo passa a contar no código novo)
  let historico = 0;
  if (!simular) {
    const unicos = [...new Map((hist ?? []).map((h) => [`${h.ad_id}|${h.ad_name}`, h])).values()];
    for (const h of unicos) {
      const novo = trocar(h.ad_name);
      if (novo !== h.ad_name) {
        const { count } = await supabase.from("ad_spend").update({ ad_name: novo }, { count: "exact" })
          .eq("store", store).eq("platform", "meta").eq("ad_id", h.ad_id).eq("ad_name", h.ad_name);
        historico += count ?? 0;
      }
    }
    for (const r of resultado) {
      if (r.meta === "renomeado" && r.depois) await supabase.from("meta_anuncios").update({ nome: r.depois }).eq("ad_id", r.ad_id);
    }
  }
  return Response.json({ store, de, para, simular: !!simular, anuncios: resultado, linhas_historico: historico });
});
