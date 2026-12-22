import { describe, expect, it } from 'vitest'
import { arquivoAceito, arquivosDoArraste, filtrarSelecaoDePasta } from './arquivos-de-pasta'

/** Pasta arrastada ou escolhida — recursiva, só documentos, ocultos/temporários fora. Nomes fictícios. */
const arquivo = (nome: string, caminho = nome) => Object.assign(new File(['x'], nome), { webkitRelativePath: caminho })
const entradaArquivo = (nome: string) => ({ isFile: true, isDirectory: false, name: nome, file: (ok: (f: File) => void) => ok(arquivo(nome)) })
const entradaPasta = (nome: string, filhos: unknown[]) => {
  let lido = false
  return { isFile: false, isDirectory: true, name: nome, createReader: () => ({ readEntries: (ok: (e: unknown[]) => void) => { ok(lido ? [] : filhos); lido = true } }) }
}

describe('documentos de uma pasta', () => {
  it('aceita só extensões de documento; ignora ocultos e temporários do Office', () => {
    expect(['a.pdf', 'b.XLSX', 'c.html', 'd.csv'].every(arquivoAceito)).toBe(true)
    expect(['.oculto.pdf', '~$planilha.xlsx', 'foto.jpg', 'notas.txt'].some(arquivoAceito)).toBe(false)
  })
  it('seleção de pasta: filtra e ordena pelo caminho', () => {
    const r = filtrarSelecaoDePasta([arquivo('z.pdf', 'docs/z.pdf'), arquivo('img.png', 'docs/img.png'), arquivo('a.xlsx', 'docs/sub/a.xlsx')])
    expect(r.map((f) => f.name)).toEqual(['a.xlsx', 'z.pdf'])
  })
  it('pasta arrastada: percorre subpastas; sem pasta, devolve os arquivos soltos', async () => {
    const pasta = entradaPasta('mar', [entradaArquivo('extrato.pdf'), entradaArquivo('foto.jpg'), entradaPasta('faturas', [entradaArquivo('fatura.pdf')])])
    const dados = { items: [{ webkitGetAsEntry: () => pasta }], files: [] } as unknown as DataTransfer
    expect((await arquivosDoArraste(dados)).map((f) => f.name).sort()).toEqual(['extrato.pdf', 'fatura.pdf'])
    const solto = arquivo('solto.pdf')
    const soltos = { items: [{ webkitGetAsEntry: () => entradaArquivo('solto.pdf') }], files: [solto] } as unknown as DataTransfer
    expect(await arquivosDoArraste(soltos)).toEqual([solto])
  })
})
