import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterResumoHome } from '../../app/application/home.js'
import { declararCompetenciaFaturaC6 } from '../../app/persistence/repositorio-decisao-fatura-c6.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { construirFaturaC6Sintetica, LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'

/**
 * AUDITORIA — Home (total histórico, sem filtro de período): duas reemissões C6 declaradas equivalentes
 * (só uma escolhida) NÃO podem contar a mesma compra duas vezes no total histórico, mesmo a Home não
 * filtrando por mês. Se a leitura duplicar, é bug — corrigir a leitura, nunca ocultar.
 */
let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-c6-home-auditoria-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (e) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(e as Error).message}`)
    }
  }
})

function instalarCredencial(arquivo: string, senha: string): string {
  process.env['LOCALAPPDATA'] = path.join(tempDir, 'AppData')
  const dirSecrets = path.join(tempDir, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dirSecrets, { recursive: true })
  const protegido = Dpapi.protectData(Buffer.from(senha, 'utf16le'), null, 'CurrentUser')
  writeFileSync(path.join(dirSecrets, arquivo), Buffer.from(protegido).toString('hex'), 'utf-8')
  return senha
}

describe('AUDITORIA Home — reemissões C6 declaradas equivalentes não podem duplicar o total histórico', () => {
  it('Home mantém o total histórico ANTES/DEPOIS da declaração; a reemissão NÃO ESCOLHIDA nunca soma junto', async () => {
    const senha = instalarCredencial('c6-fatura-master.dpapi', 'senha-teste-home-auditoria-000')
    const bytesOriginais = await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA] })
    const bytes1 = new Uint8Array(officeCrypto.encrypt(Buffer.from(bytesOriginais), { password: senha }))
    const bytes2 = new Uint8Array([...new Uint8Array(officeCrypto.encrypt(Buffer.from(bytesOriginais), { password: senha })), 0])

    const proc = criarProcessadorComPromocaoAutomatica(opened.db)
    await proc(bytes1)
    const antes = await obterResumoHome(opened.db)
    // Confirmação inicial: a Home já conta o primeiro documento normalmente (comportamento histórico existente).
    expect(antes.saidasObservadas).toBe(1)
    expect(antes.saidasValor).toBe('50.00')

    await proc(bytes2) // segunda reemissão: mesmo conteúdo lógico, documento físico distinto
    const semDecisao = await obterResumoHome(opened.db)
    // A reexportação idêntica se resolve sozinha — uma só versão soma, sem pendência (a F6 deixava as duas fora; antes dela somavam R$ 100,00).
    expect(semDecisao.saidasObservadas).toBe(1)
    expect(semDecisao.saidasValor).toBe('50.00')

    const doc1 = identificarDocumentoFisico(bytes1).id
    const doc2 = identificarDocumentoFisico(bytes2).id
    // Declaração humana: os dois são a MESMA fatura, doc1 é o escolhido.
    await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1, doc2], documentoEscolhidoId: doc1, ano: 2026, mes: 3 })

    const comDecisao = await obterResumoHome(opened.db)
    // Depois da declaração humana, a reemissão NÃO escolhida nunca pode continuar somando junto no histórico —
    // senão o total confirmado da Home contradiz a própria decisão humana que a UI aceitou.
    expect(comDecisao.saidasObservadas).toBe(1)
    expect(comDecisao.saidasValor).toBe('50.00')
    expect(comDecisao.movimentacoesConfirmadas).toBe(antes.movimentacoesConfirmadas)
    expect(comDecisao.distribuicaoOutrasMovimentacoes).toEqual(antes.distribuicaoOutrasMovimentacoes)
    // `documentosProcessados` legitimamente reflete os 2 arquivos enviados (nunca apagados) — só os NÚMEROS
    // financeiros (Entradas/Saídas) precisam voltar a bater com o estado de um só documento.
    expect(comDecisao.documentosProcessados).toBe(2)
  })
})
