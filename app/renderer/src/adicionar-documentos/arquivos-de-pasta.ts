/**
 * Documentos de uma PASTA (arrastada ou escolhida em "Selecionar pasta"), percorrida recursivamente, sem limite de seleção do diálogo do Windows.
 * Só extensões de documento que o Aureon lê (o reconhecimento continua sendo pelo conteúdo, no processo principal); arquivos ocultos/temporários ficam
 * de fora. Nada é lido aqui além da lista e dos bytes que a fila já enviaria.
 */
const EXTENSOES_ACEITAS = ['.pdf', '.xlsx', '.xls', '.xlsm', '.csv', '.htm', '.html']

export function arquivoAceito(nome: string): boolean {
  const n = nome.toLowerCase()
  if (n.startsWith('.') || n.startsWith('~$')) return false
  return EXTENSOES_ACEITAS.some((e) => n.endsWith(e))
}

/** Arquivos de uma seleção de pasta (`<input webkitdirectory>`): filtrados e em ordem estável pelo caminho relativo. */
export function filtrarSelecaoDePasta(files: ArrayLike<File>): File[] {
  return Array.from(files)
    .filter((f) => arquivoAceito(f.name))
    .sort((a, b) => ((a as File & { webkitRelativePath?: string }).webkitRelativePath ?? a.name).localeCompare((b as File & { webkitRelativePath?: string }).webkitRelativePath ?? b.name, 'pt-BR'))
}

export interface Entrada { isFile: boolean; isDirectory: boolean; name: string; file?: (ok: (f: File) => void, erro: (e: unknown) => void) => void; createReader?: () => { readEntries: (ok: (e: Entrada[]) => void, erro: (e: unknown) => void) => void } }

async function lerEntrada(entrada: Entrada, saida: File[], profundidade: number): Promise<void> {
  if (profundidade > 12) return
  if (entrada.isFile && entrada.file) {
    if (!arquivoAceito(entrada.name)) return
    const f = await new Promise<File | null>((res) => entrada.file!((x) => res(x), () => res(null)))
    if (f) saida.push(f)
    return
  }
  if (entrada.isDirectory && entrada.createReader) {
    const leitor = entrada.createReader()
    // readEntries devolve em lotes: lê até vir vazio
    for (;;) {
      const lote = await new Promise<Entrada[]>((res) => leitor.readEntries((e) => res(e), () => res([])))
      if (lote.length === 0) break
      for (const e of lote) await lerEntrada(e, saida, profundidade + 1)
    }
  }
}

const entradasDe = (dados: DataTransfer): Array<Entrada | null> =>
  Array.from(dados.items ?? []).map((i) => (typeof (i as DataTransferItem & { webkitGetAsEntry?: () => Entrada | null }).webkitGetAsEntry === 'function' ? (i as DataTransferItem & { webkitGetAsEntry: () => Entrada | null }).webkitGetAsEntry() : null))

/** Há pasta entre os itens soltos? (As entradas precisam ser lidas DURANTE o evento de soltar.) */
export function temPastaNoArraste(dados: DataTransfer): boolean {
  return entradasDe(dados).some((e) => e?.isDirectory === true)
}

/** Itens soltos na área (arquivos e/ou pastas). Sem pasta (ou sem a API de entradas), devolve os arquivos soltos, como antes. */
export async function arquivosDoArraste(dados: DataTransfer, entradasCapturadas?: Array<Entrada | null>): Promise<File[]> {
  const entradas = entradasCapturadas ?? entradasDe(dados)
  if (!entradas.some((e) => e?.isDirectory)) return Array.from(dados.files)
  const saida: File[] = []
  for (const e of entradas) if (e) await lerEntrada(e, saida, 0)
  return saida
}

export { entradasDe }
