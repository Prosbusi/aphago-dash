import { useState } from "react";
import { useTabela } from "../../lib/time";
import { Chip, Rotulo } from "../../components/time";

/** Modelos que têm tamanho (letras de produto_letras): Quadro e Poster. */
export const LETRAS_COM_TAMANHO = ["l", "m"];

type TamanhoPadrao = { id: string; nome: string; posicao: number };

/** Tamanhos do produto: os padrões da loja (Time › Integrações) + qualquer tamanho digitado, ex.: 50x70cm. */
export function CampoTamanhos({ valor, onChange }: { valor: string[]; onChange: (v: string[]) => void }) {
  const padroes = useTabela<TamanhoPadrao>("tamanhos_padrao", "posicao");
  const [novo, setNovo] = useState("");
  const nomes = (padroes.data ?? []).map((t) => t.nome);
  const extras = valor.filter((v) => !nomes.includes(v));
  const alterna = (t: string) => onChange(valor.includes(t) ? valor.filter((x) => x !== t) : [...valor, t]);
  const adicionar = () => {
    const t = novo.trim().replace(/\s*[x×X*]\s*/, "x");
    if (!t || valor.includes(t)) { setNovo(""); return; }
    onChange([...valor, /cm$/i.test(t) || !/^\d+x\d+$/.test(t) ? t : `${t}cm`]);
    setNovo("");
  };
  return (
    <div className="flex flex-col gap-1.5 sm:col-span-2">
      <Rotulo>Tamanhos <span className="font-normal text-muted">· padrões ou personalizado (ex.: 50x70)</span></Rotulo>
      <div className="flex flex-wrap items-center gap-2">
        {nomes.map((t) => <Chip key={t} ativo={valor.includes(t)} onClick={() => alterna(t)}>{t}</Chip>)}
        {extras.map((t) => <Chip key={t} ativo onClick={() => alterna(t)} title="Tamanho personalizado · clique para tirar">{t} ×</Chip>)}
        <span className="flex gap-1.5">
          <input value={novo} onChange={(e) => setNovo(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); adicionar(); } }}
            placeholder="Outro tamanho" aria-label="Tamanho personalizado" className="min-h-9 w-36 rounded-lg border border-line px-2 text-sm" />
          <button type="button" onClick={adicionar} disabled={!novo.trim()} className="min-h-9 rounded-lg border border-line bg-white px-3 text-[13px] font-semibold disabled:opacity-40">Adicionar</button>
        </span>
      </div>
      {valor.length === 0 && <p className="m-0 text-xs text-muted">Sem tamanho marcado, o produto nasce com todos os tamanhos do produto padrão.</p>}
    </div>
  );
}
