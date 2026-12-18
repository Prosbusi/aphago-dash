// Leitura da fatura do cartão Nubank em PDF, no navegador (o arquivo não sai do computador).
// Cada compra vem numa linha: "28 SET  •••• 3201  Shopify*  R$ 294,72" (linhas de IOF e NuTag vêm sem cartão).
// As linhas de baixo ("USD 54.77", "Conversão: …") e os resumos da fatura não começam com data e ficam de fora.
import type { Loja, Secao } from "./financeiro";

/** Cartões virtuais do Nubank: loja de cada um ou ignorar (decidido em 18/12/2026). */
// secao/fornecedor/descricao: tudo o que passa no cartão vira esse lançamento sozinho (7326 é só para o frete das canecas).
export const CARTOES: Record<string, { nome: string; store?: Loja; secao?: Secao; fornecedor?: string; descricao?: string; ignorar?: boolean }> = {
  "5513": { nome: "Familia", store: "aphago" },
  "7326": { nome: "Camila Frete", store: "aphago", secao: "frete", fornecedor: "Cramos", descricao: "Frete Caneca" },
  "4095": { nome: "Abrasso", store: "abrasso" },
  "2508": { nome: "Cartão 2508", store: "abrasso", secao: "gastos_extras" },
  "4121": { nome: "Pitelli Bot", ignorar: true },
  "9145": { nome: "21Million", ignorar: true },
  "3201": { nome: "Scaled", ignorar: true },
  "6150": { nome: "ECOM PITELLI", ignorar: true },
};

export type LinhaFatura = { dia: string; cartao: string | null; descricao: string; valor: number };

const MESES = ["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT", "NOV", "DEZ"];
const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");

/** Texto do PDF montado em linhas (itens com a mesma altura na página viram uma linha, da esquerda para a direita). */
async function linhasDoPdf(buf: ArrayBuffer): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist");
  const worker = await import("pdfjs-dist/build/pdf.worker.min.js?url");
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  const out: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const conteudo = await page.getTextContent();
    const itens: { x: number; y: number; s: string }[] = [];
    for (const it of conteudo.items) {
      if (!("str" in it) || !it.str.trim()) continue;
      itens.push({ x: it.transform[4], y: it.transform[5], s: it.str });
    }
    itens.sort((a, b) => b.y - a.y || a.x - b.x);
    let atual: typeof itens = [];
    const fechar = () => {
      if (atual.length) out.push(atual.sort((a, b) => a.x - b.x).map((i) => i.s.trim()).join(" ").replace(/\s+/g, " ").trim());
      atual = [];
    };
    for (const it of itens) {
      if (atual.length && Math.abs(atual[0].y - it.y) > 3) fechar();
      atual.push(it);
    }
    fechar();
  }
  return out;
}

/** Lê a fatura: compras (positivas) e créditos (negativos), com o final do cartão quando a linha traz. */
export async function lerFaturaPdf(f: File, anoPadrao: number): Promise<{ linhas: LinhaFatura[]; textoLinhas: number }> {
  const textos = await linhasDoPdf(await f.arrayBuffer());
  if (!textos.length) throw new Error("Não achei texto no PDF (pode ser uma imagem escaneada). Baixe a fatura de novo pelo app ou site do Nubank.");

  // ano de referência: a data com ano mais recente impressa na fatura (vencimento / fechamento)
  let ref: { ano: number; mes: number } | null = null;
  for (const t of textos) {
    for (const m of semAcento(t).toUpperCase().matchAll(/\b(\d{1,2})\s+(JAN|FEV|MAR|ABR|MAI|JUN|JUL|AGO|SET|OUT|NOV|DEZ)\w*\.?\s+(?:DE\s+)?(20\d{2})\b/g)) {
      const c = { ano: Number(m[3]), mes: MESES.indexOf(m[2]) + 1 };
      if (!ref || c.ano * 12 + c.mes > ref.ano * 12 + ref.mes) ref = c;
    }
  }
  const refAno = ref?.ano ?? anoPadrao;
  const refMes = ref?.mes ?? 12;

  const linhas: LinhaFatura[] = [];
  const re = /^(\d{1,2})\s+(JAN|FEV|MAR|ABR|MAI|JUN|JUL|AGO|SET|OUT|NOV|DEZ)\s+(?:[^\w\s]{0,8}\s*(\d{4})\s+)?(.+?)\s+([−–-])?\s*R\$\s*([−–-])?\s*([\d.]+,\d{2})$/;
  for (const bruto of textos) {
    const t = bruto.replace(/\u00a0/g, " ");
    const m = semAcento(t).toUpperCase().match(re);
    if (!m) continue;
    // a descrição sai do texto original (com maiúsculas e acentos), na mesma posição
    const original = t.match(/^(\d{1,2})\s+\S+\s+(?:[^\w\s]{0,8}\s*\d{4}\s+)?(.+?)\s+[−–-]?\s*R\$/);
    const mes = MESES.indexOf(m[2]) + 1;
    const ano = mes > refMes ? refAno - 1 : refAno;
    const valor = Number(m[7].replace(/\./g, "").replace(",", ".")) * (m[5] || m[6] ? -1 : 1);
    linhas.push({
      dia: `${ano}-${String(mes).padStart(2, "0")}-${m[1].padStart(2, "0")}`,
      cartao: m[3] ?? null,
      descricao: (original?.[2] ?? m[4]).trim(),
      valor,
    });
  }
  if (!linhas.length) throw new Error("Não achei compras no PDF. Se for a fatura do Nubank, me mande o arquivo para ajustar a leitura.");
  return { linhas, textoLinhas: textos.length };
}
