import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { comRetencao, deveReterResultado, type Retentor } from '../../app/application/processar-com-retencao.js'
import type { ProcessarArquivoResult } from '../../app/application/ipc-contract.js'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { ErroRetencao, lerDocumentoRetido, reterDocumento, type OpcoesRetencao } from '../../app/persistence/retencao-documental.js'
import { resolverChaveRetencao, type ResultadoChaveRetencao } from '../../app/secrets/chave-retencao.js'
import { sha256Hex } from '../../app/secrets/cifra-retencao.js'
import type { CofreSegredos } from '../../app/secrets/chave-identidade-conta.js'
import { construirAtivosOoxmlSintetico } from '../unit/ingestion/ativos/fixtures.js'

/** Cofre sintético (o real exige Electron). */
const PREFIXO = 'SELADO:'
const cofre: CofreSegredos = {
  disponivel: () => true,
  selar: (t) => Buffer.from(PREFIXO + Buffer.from(t, 'utf8').reverse().toString('latin1'), 'latin1'),
  abrir: (c) => {
    const s = c.toString('latin1')
    if (!s.startsWith(PREFIXO)) throw new Error('decifra')
    return Buffer.from(s.slice(PREFIXO.length), 'latin1').reverse().toString('utf8')
  }
}

let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-retencao-fluxo-'))
  opened = openDatabase(path.join(tempDir, 'aureon-teste.db'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (opened.sqlite.open) opened.sqlite.close() // Kysely só fecha o handle se chegou a consultar; testes puramente sintáticos não consultam
  rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const opcoes = (chave?: (g: boolean) => ResultadoChaveRetencao): OpcoesRetencao => ({
  db: opened.db,
  diretorio: path.join(tempDir, 'retencao'),
  chave: chave ?? ((permitirGerar) => resolverChaveRetencao({ diretorioDoBanco: tempDir, permitirGerar, cofre }))
})

/** Contagem de tudo que é fato/estado financeiro: a retenção não pode alterar NADA disto. */
function fatosFinanceiros(): Record<string, number> {
  const tabelas = ['documento_fisico', 'documento_processamento', 'registro_extraido', 'item_proposto', 'entidade_definitiva']
  return Object.fromEntries(tabelas.map((t) => [t, (opened.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n]))
}
const retidos = () => (opened.sqlite.prepare('SELECT COUNT(*) AS n FROM documento_retido').get() as { n: number }).n

describe('retenção integrada ao fluxo de importação', () => {
  it('documento financeiro reconhecido é retido depois de persistido; bytes recuperáveis idênticos aos submetidos', async () => {
    const bytes = await construirAtivosOoxmlSintetico()
    const falhas: string[] = []
    const processar = comRetencao(criarProcessadorComPromocaoAutomatica(opened.db), { reter: (b) => reterDocumento(opcoes(), b) }, (c) => falhas.push(c))
    const resultado = await processar(bytes, 'nome-com-dado-pessoal-NAO-DEVE-SER-GUARDADO.xlsx')
    expect(resultado.reconhecido).toBe(true)
    expect(falhas).toEqual([])
    expect(retidos()).toBe(1)
    expect(Buffer.compare(lerDocumentoRetido(opcoes(), sha256Hex(bytes)), Buffer.from(bytes))).toBe(0)
    // o nome original do arquivo nunca é guardado na retenção
    const linha = JSON.stringify(opened.sqlite.prepare('SELECT * FROM documento_retido').all())
    expect(linha).not.toContain('NAO-DEVE-SER-GUARDADO')
  })

  it('o resultado financeiro devolvido e os fatos persistidos são IDÊNTICOS com e sem retenção', async () => {
    const bytes = await construirAtivosOoxmlSintetico()
    const plano = criarProcessadorComPromocaoAutomatica(opened.db)
    await plano(bytes, 'a.xlsx') // primeira apresentação, sem retenção
    const fatosAntes = fatosFinanceiros()
    const referencia = await plano(bytes, 'a.xlsx') // reapresentação sem retenção
    const comRet = await comRetencao(criarProcessadorComPromocaoAutomatica(opened.db), { reter: (b) => reterDocumento(opcoes(), b) })(bytes, 'a.xlsx')
    expect(comRet).toEqual(referencia) // comparação integral (não um espalhamento que sempre passa)
    expect(retidos()).toBe(1)
    expect(fatosFinanceiros()).toEqual(fatosAntes)
  })

  it('documento ANTIGO (importado antes da retenção) é retido ao ser reapresentado, sem duplicar fatos financeiros', async () => {
    const bytes = await construirAtivosOoxmlSintetico()
    await criarProcessadorComPromocaoAutomatica(opened.db)(bytes, 'antigo.xlsx') // fluxo legado, sem retenção
    expect(retidos()).toBe(0)
    const fatosAntes = fatosFinanceiros()
    const processar = comRetencao(criarProcessadorComPromocaoAutomatica(opened.db), { reter: (b) => reterDocumento(opcoes(), b) })
    await processar(bytes, 'antigo.xlsx')
    expect(retidos()).toBe(1)
    expect(fatosFinanceiros()).toEqual(fatosAntes)
    await processar(bytes, 'antigo.xlsx') // e de novo: nada muda
    expect(retidos()).toBe(1)
    expect(fatosFinanceiros()).toEqual(fatosAntes)
  })

  it('arquivo não reconhecido NÃO é retido', async () => {
    const reter = vi.fn()
    const processar = comRetencao(criarProcessadorComPromocaoAutomatica(opened.db), { reter } as Retentor)
    const resultado = await processar(new Uint8Array(Buffer.from('isto não é um documento financeiro conhecido')), 'x.bin')
    expect(resultado.reconhecido).toBe(false)
    expect(reter).not.toHaveBeenCalled()
    expect(retidos()).toBe(0)
  })

  it('planilhas de referência (plano de contas/taxonomia) não são documentos financeiros: nunca retidas', () => {
    const referencia = { reconhecido: true, modelo: 'referencia-despesas' } as unknown as ProcessarArquivoResult
    const referenciaInv = { reconhecido: true, modelo: 'referencia-investimentos' } as unknown as ProcessarArquivoResult
    const financeiro = { reconhecido: true, modelo: 'multi-capacidade' } as unknown as ProcessarArquivoResult
    expect(deveReterResultado(referencia)).toBe(false)
    expect(deveReterResultado(referenciaInv)).toBe(false)
    expect(deveReterResultado(financeiro)).toBe(true)
    expect(deveReterResultado({ reconhecido: false, mensagem: 'x' } as ProcessarArquivoResult)).toBe(false)
  })

  it('falha de retenção nunca altera nem desfaz o resultado financeiro: só reporta o código; a próxima apresentação retém', async () => {
    const bytes = await construirAtivosOoxmlSintetico()
    const plano = criarProcessadorComPromocaoAutomatica(opened.db)
    await plano(bytes, 'a.xlsx')
    const referencia = await plano(bytes, 'a.xlsx')
    const fatosAntes = fatosFinanceiros()

    const falhas: string[] = []
    const logs = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    for (const codigo of ['sem-espaco', 'chave-indisponivel', 'armazenamento', 'cifra'] as const) {
      const processar = comRetencao(criarProcessadorComPromocaoAutomatica(opened.db), { reter: async () => { throw new ErroRetencao(codigo) } }, (c) => falhas.push(c))
      const r = await processar(bytes, 'a.xlsx')
      expect(r).toEqual(referencia)
    }
    expect(falhas).toEqual(['sem-espaco', 'chave-indisponivel', 'armazenamento', 'cifra'])
    expect(retidos()).toBe(0)
    expect(fatosFinanceiros()).toEqual(fatosAntes)

    const processar = comRetencao(criarProcessadorComPromocaoAutomatica(opened.db), { reter: (b) => reterDocumento(opcoes(), b) }, (c) => falhas.push(c))
    await processar(bytes, 'a.xlsx')
    expect(retidos()).toBe(1)
    expect(falhas).toHaveLength(4)
    expect(fatosFinanceiros()).toEqual(fatosAntes)
    expect(logs).not.toHaveBeenCalled()
  })

  it('erro inesperado do retentor (não tipado) também não escapa nem vaza detalhe', async () => {
    const bytes = await construirAtivosOoxmlSintetico()
    const falhas: string[] = []
    const processar = comRetencao(criarProcessadorComPromocaoAutomatica(opened.db), { reter: async () => { throw new Error(`SEGREDO-NA-MENSAGEM ${Buffer.from(bytes).toString('hex').slice(0, 16)}`) } }, (c) => falhas.push(c))
    const r = await processar(bytes, 'a.xlsx')
    expect(r.reconhecido).toBe(true)
    expect(falhas).toEqual(['armazenamento'])
    expect(JSON.stringify(falhas)).not.toContain('SEGREDO')
  })

  it('chave de retenção indisponível no fluxo real: importação segue íntegra, nada retido, código reportado', async () => {
    const bytes = await construirAtivosOoxmlSintetico()
    const falhas: string[] = []
    const processar = comRetencao(
      criarProcessadorComPromocaoAutomatica(opened.db),
      { reter: (b) => reterDocumento(opcoes(() => ({ estado: 'indisponivel', motivo: 'cofre-indisponivel' })), b) },
      (c) => falhas.push(c)
    )
    const r = await processar(bytes, 'a.xlsx')
    expect(r.reconhecido).toBe(true)
    expect(falhas).toEqual(['chave-indisponivel'])
    expect(retidos()).toBe(0)
    expect(fatosFinanceiros().documento_fisico).toBe(1)
  })
})
