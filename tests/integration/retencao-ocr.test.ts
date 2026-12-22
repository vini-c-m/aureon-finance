import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { reterSemFalhar } from '../../app/application/processar-com-retencao.js'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { persistirResultadoOcr } from '../../app/persistence/repositorio-ocr-assistido.js'
import { ErroRetencao, lerDocumentoRetido, reterDocumento, type OpcoesRetencao } from '../../app/persistence/retencao-documental.js'
import { resolverChaveRetencao } from '../../app/secrets/chave-retencao.js'
import { sha256Hex } from '../../app/secrets/cifra-retencao.js'
import type { CofreSegredos } from '../../app/secrets/chave-identidade-conta.js'
import type { ClassificacaoOcr, LinhaOcrItau, ResultadoOcrItau } from '../../app/ingestion/itau-ocr/contrato.js'

/**
 * Faturas Itaú lidas por OCR (PDF raster) seguem um caminho próprio em `app/main`: o documento só existe em `documento_fisico`
 * depois de `persistirResultadoOcr`, e fica PENDENTE DE REVISÃO por tempo indeterminado. A retenção ocorre logo após essa
 * persistência e na reapresentação do PDF já persistido; estes testes cobrem exatamente essa sequência, com dados sintéticos.
 */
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

const PDF_SINTETICO = new Uint8Array(Buffer.from('%PDF-1.4 sintetico raster itau — conteudo-ficticio-para-teste ' + 'x'.repeat(3000)))
const DOCUMENTO_ID = sha256Hex(PDF_SINTETICO)

function linha(chave: string, ordem: number, classificacao: ClassificacaoOcr, valorReais: number): LinhaOcrItau {
  const bbox = { x: 100, y: 200 + ordem * 70, largura: 700, altura: 65 }
  const sugestao = { data: `0${ordem + 1}/02`, descricao: `ESTABELECIMENTO SINTETICO ${ordem + 1}`, parcela: null, valorReais, sinal: 'positivo' as const }
  return {
    chave, documentoFisicoId: DOCUMENTO_ID, pagina: 1, bbox, secao: 'lancamentos-atuais', classificacao,
    motivoRetencao: classificacao === 'A' ? null : 'ambiguidade-critica', sugestao,
    evidencias: [
      { campo: 'data', bbox, textoEscolhido: sugestao.data, origem: 'ocr', motivoRetencao: null, leituras: [{ texto: sugestao.data, confianca: 90, variante: 'cinza-contraste' }] },
      { campo: 'descricao', bbox, textoEscolhido: sugestao.descricao, origem: 'ocr', motivoRetencao: null, leituras: [{ texto: sugestao.descricao, confianca: 80, variante: 'cinza-contraste' }] },
      { campo: 'valor', bbox, textoEscolhido: valorReais.toFixed(2).replace('.', ','), origem: 'ocr', motivoRetencao: null, leituras: [{ texto: valorReais.toFixed(2), confianca: 85, variante: 'cinza-contraste' }] }
    ],
    recortePng: new Uint8Array([137, 80, 78, 71])
  }
}

const resultadoOcr = (): ResultadoOcrItau => ({
  documentoFisicoId: DOCUMENTO_ID, paginas: 1, paginasVazias: [], linhasDocumentais: 2, lancamentosAtuais: 2,
  classificacoes: { A: 0, B: 2, C: 0 }, vencimento: '2026-02-10', totalImpressoCentavos: 1200,
  linhas: [linha('1:e:0', 0, 'B', 10), linha('1:e:1', 1, 'B', 2)] // Classe A entra sozinha; aqui as duas esperam a revisão humana
})

let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-retencao-ocr-'))
  opened = openDatabase(path.join(tempDir, 'aureon-teste.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (opened.sqlite.open) opened.sqlite.close()
  rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const opcoes = (): OpcoesRetencao => ({
  db: opened.db,
  diretorio: path.join(tempDir, 'retencao'),
  chave: (permitirGerar) => resolverChaveRetencao({ diretorioDoBanco: tempDir, permitirGerar, cofre })
})
const retentor = { reter: (b: Uint8Array) => reterDocumento(opcoes(), b) }
const contar = (tabela: string) => (opened.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${tabela}`).get() as { n: number }).n
const estadoOcr = () => JSON.stringify({ doc: opened.sqlite.prepare('SELECT * FROM ocr_documento').all(), linhas: opened.sqlite.prepare('SELECT chave, classificacao FROM ocr_linha ORDER BY chave').all() })

describe('retenção de faturas por OCR (inclusive pendentes de revisão)', () => {
  it('PDF persistido e pendente de revisão é retido, recuperável, sem tocar nas linhas OCR nem em fatos financeiros', async () => {
    await persistirResultadoOcr(opened.db, resultadoOcr(), 'nome-original-NAO-GUARDAR.pdf')
    expect(contar('ocr_documento')).toBe(1)
    expect(contar('entidade_definitiva')).toBe(0) // ainda pendente: nada promovido
    const antes = estadoOcr()
    const falhas: string[] = []
    expect(await reterSemFalhar(retentor, PDF_SINTETICO, (c) => falhas.push(c))).toBe(true)
    expect(falhas).toEqual([])
    expect(contar('documento_retido')).toBe(1)
    expect(Buffer.compare(lerDocumentoRetido(opcoes(), DOCUMENTO_ID), Buffer.from(PDF_SINTETICO))).toBe(0)
    expect(estadoOcr()).toBe(antes)
    expect(contar('entidade_definitiva')).toBe(0)
    expect(JSON.stringify(opened.sqlite.prepare('SELECT * FROM documento_retido').all())).not.toContain('NAO-GUARDAR')
  })

  it('reapresentação do mesmo PDF não duplica retenção nem altera o OCR; PDF persistido antes da retenção é retido ao reapresentar', async () => {
    await persistirResultadoOcr(opened.db, resultadoOcr()) // fluxo anterior à retenção: persistido e nunca retido
    expect(contar('documento_retido')).toBe(0)
    const antes = estadoOcr()
    expect(await reterSemFalhar(retentor, PDF_SINTETICO)).toBe(true)
    expect(await reterSemFalhar(retentor, PDF_SINTETICO)).toBe(true)
    expect(contar('documento_retido')).toBe(1)
    expect(estadoOcr()).toBe(antes)
  })

  it('sem registro do documento (OCR ainda não persistido ou descartado): nada é retido e não é tratado como falha', async () => {
    const falhas: string[] = []
    expect(await reterSemFalhar(retentor, PDF_SINTETICO, (c) => falhas.push(c))).toBe(false)
    expect(falhas).toEqual([])
    expect(contar('documento_retido')).toBe(0)
  })

  it('falha de retenção devolve false, reporta só o código e não altera o OCR persistido', async () => {
    await persistirResultadoOcr(opened.db, resultadoOcr())
    const antes = estadoOcr()
    const falhas: string[] = []
    const quebrado = { reter: async () => { throw new ErroRetencao('sem-espaco') } }
    expect(await reterSemFalhar(quebrado, PDF_SINTETICO, (c) => falhas.push(c))).toBe(false)
    expect(falhas).toEqual(['sem-espaco'])
    expect(estadoOcr()).toBe(antes)
    expect(contar('documento_retido')).toBe(0)
    expect(await reterSemFalhar(retentor, PDF_SINTETICO)).toBe(true) // reapresentação posterior retém
  })
})
