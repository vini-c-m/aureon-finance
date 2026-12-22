import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import {
  guardarCopiaOcr, lerCopiaOcr, listarOcrPendentes, marcarOcrFalhou, obterOcrPendente, reconciliarOcrNoBoot, registrarOcrEmAndamento, removerCopiaOcr, removerMarcadorOcr
} from '../../app/persistence/ocr-pendente.js'
import { persistirResultadoOcr } from '../../app/persistence/repositorio-ocr-assistido.js'
import { sha256Hex } from '../../app/secrets/cifra-retencao.js'
import { impressaoTabelas } from '../../app/persistence/backup-banco.js'
import type { ResultadoOcrItau } from '../../app/ingestion/itau-ocr/contrato.js'

/** OCR interrompido nunca desaparece em silêncio: marcador persistente + cópia cifrada para retomar; sem duplicar. */
let tempDir: string
let opened: OpenedDatabase
let chave: Uint8Array
const dbPath = () => path.join(tempDir, 'aureon.db')
const pasta = () => path.join(tempDir, 'ocr-pendente')
const opcoes = () => ({ diretorio: pasta(), chave: () => ({ estado: 'ok' as const, chave }) })
const PDF = new TextEncoder().encode('%PDF-1.7 conteudo-sensivel-sintetico-ocr ' + 'x'.repeat(400))
const ID = sha256Hex(PDF)

beforeEach(() => { tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-p102-')); opened = openDatabase(dbPath()); chave = randomBytes(32) })
afterEach(async () => {
  chave.fill(0)
  await closeDatabase(opened)
  if (existsSync(tempDir)) try { rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* temporário */ }
})

function resultadoOcr(id: string): ResultadoOcrItau {
  const bbox = { x: 1, y: 2, largura: 3, altura: 4 }
  return {
    documentoFisicoId: id, paginas: 1, paginasVazias: [], linhasDocumentais: 1, lancamentosAtuais: 1, classificacoes: { A: 0, B: 1, C: 0 }, vencimento: '2026-02-10', totalImpressoCentavos: 1000,
    linhas: [{ chave: '1:e:0', documentoFisicoId: id, pagina: 1, bbox, secao: 'lancamentos-atuais', classificacao: 'B', motivoRetencao: 'ambiguidade-critica', sugestao: { data: '01/02', descricao: 'ESTAB SINTETICO', parcela: null, valorReais: 10, sinal: 'positivo' }, evidencias: [], recortePng: new Uint8Array([137, 80, 78, 71]) }]
  } as unknown as ResultadoOcrItau
}

describe('Marcador persistente e cópia cifrada', () => {
  it('app fechado no meio: ao reabrir o documento aparece como interrompido, retomável, e a cópia devolve exatamente os bytes originais', async () => {
    expect(guardarCopiaOcr(opcoes(), PDF, ID)).toBe(true)
    await registrarOcrEmAndamento(opened.db, { documentoFisicoId: ID, nomeArquivoOriginal: 'Visa Azul.pdf', temCopia: true })
    expect((await listarOcrPendentes(opened.db))[0]).toMatchObject({ estado: 'em-andamento', nomeArquivoOriginal: 'Visa Azul.pdf', temCopia: true, tentativas: 1 })

    // "Fecha o app": nenhum job está vivo na próxima abertura.
    await closeDatabase(opened)
    opened = openDatabase(dbPath())
    expect(reconciliarOcrNoBoot(opened.sqlite)).toEqual({ interrompidos: 1 })
    expect(reconciliarOcrNoBoot(opened.sqlite)).toEqual({ interrompidos: 0 }) // idempotente
    expect(await obterOcrPendente(opened.db, ID)).toMatchObject({ estado: 'interrompido', temCopia: true })
    const bytes = lerCopiaOcr(opcoes(), ID)
    expect(bytes && Buffer.from(bytes).equals(Buffer.from(PDF))).toBe(true)
  })

  it('a cópia em disco é cifrada (nunca texto puro), autenticada e presa ao id: adulterar ou trocar de documento a invalida', async () => {
    guardarCopiaOcr(opcoes(), PDF, ID)
    const arquivo = path.join(pasta(), `${ID}.enc`)
    const cru = readFileSync(arquivo)
    expect(cru.includes(Buffer.from('conteudo-sensivel-sintetico-ocr'))).toBe(false)
    expect(readdirSync(pasta()).filter((n) => n.includes('.tmp-'))).toEqual([]) // nenhum temporário órfão
    const adulterado = Buffer.from(cru); adulterado[adulterado.length - 3] = adulterado[adulterado.length - 3]! ^ 0xff
    writeFileSync(arquivo, adulterado)
    expect(lerCopiaOcr(opcoes(), ID)).toBeNull()
    writeFileSync(arquivo, cru)
    expect(lerCopiaOcr(opcoes(), ID)).not.toBeNull()
    writeFileSync(path.join(pasta(), `${'b'.repeat(64)}.enc`), cru) // cópia de OUTRO documento renomeada
    expect(lerCopiaOcr(opcoes(), 'b'.repeat(64))).toBeNull()
    // cofre/chave indisponível: não guarda nada e não lança (o OCR continua; só não será retomável).
    expect(guardarCopiaOcr({ diretorio: pasta(), chave: () => ({ estado: 'indisponivel', motivo: 'cofre-indisponivel' }) }, PDF, 'c'.repeat(64))).toBe(false)
  })

  it('OCR concluído antes do fim do processo: o marcador some no boot e a revisão persistida é preservada (sem duplicar)', async () => {
    const id = 'a'.repeat(64)
    await registrarOcrEmAndamento(opened.db, { documentoFisicoId: id, nomeArquivoOriginal: 'f.pdf', temCopia: false })
    await persistirResultadoOcr(opened.db, resultadoOcr(id), 'f.pdf') // resultado gravado, processo caiu antes de limpar o marcador
    const antes = (opened.sqlite.prepare('SELECT COUNT(*) n FROM ocr_documento').get() as { n: number }).n
    reconciliarOcrNoBoot(opened.sqlite)
    expect(await listarOcrPendentes(opened.db)).toEqual([])
    expect((opened.sqlite.prepare('SELECT COUNT(*) n FROM ocr_documento').get() as { n: number }).n).toBe(antes)
    expect((opened.sqlite.prepare('SELECT COUNT(*) n FROM ocr_linha').get() as { n: number }).n).toBe(1)
    // Reapresentar o mesmo arquivo depois é idempotente.
    await persistirResultadoOcr(opened.db, resultadoOcr(id), 'f.pdf')
    expect((opened.sqlite.prepare('SELECT COUNT(*) n FROM ocr_linha').get() as { n: number }).n).toBe(1)
  })

  it('falha do OCR fica registrada (nunca some); reenviar o mesmo arquivo reabre o MESMO registro sem duplicar; descartar remove marcador e cópia', async () => {
    guardarCopiaOcr(opcoes(), PDF, ID)
    await registrarOcrEmAndamento(opened.db, { documentoFisicoId: ID, nomeArquivoOriginal: 'v.pdf', temCopia: true })
    await marcarOcrFalhou(opened.db, ID, 'falha-worker')
    expect(await obterOcrPendente(opened.db, ID)).toMatchObject({ estado: 'falhou', codigoFalha: 'falha-worker' })
    await registrarOcrEmAndamento(opened.db, { documentoFisicoId: ID, nomeArquivoOriginal: 'v.pdf', temCopia: true }) // reenvio / retomada
    const lista = await listarOcrPendentes(opened.db)
    expect(lista).toHaveLength(1)
    expect(lista[0]).toMatchObject({ estado: 'em-andamento', tentativas: 2, codigoFalha: null })
    await removerMarcadorOcr(opened.db, ID); removerCopiaOcr(pasta(), ID)
    expect(await listarOcrPendentes(opened.db)).toEqual([])
    expect(existsSync(path.join(pasta(), `${ID}.enc`))).toBe(false)
  })

  it('o marcador não toca nenhum fato financeiro nem a contagem de documentos', async () => {
    const antes = impressaoTabelas(opened.sqlite)
    await registrarOcrEmAndamento(opened.db, { documentoFisicoId: ID, nomeArquivoOriginal: 'v.pdf', temCopia: false })
    reconciliarOcrNoBoot(opened.sqlite)
    const depois = impressaoTabelas(opened.sqlite)
    const mudaram = Object.keys(depois).filter((t) => JSON.stringify(depois[t]) !== JSON.stringify(antes[t]))
    expect(mudaram).toEqual(['ocr_processamento_pendente'])
    expect(depois['documento_fisico']!.n).toBe(0)
    expect(depois['entidade_definitiva']!.n).toBe(0)
  })
})
