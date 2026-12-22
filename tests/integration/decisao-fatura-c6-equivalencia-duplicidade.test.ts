import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { declararCompetenciaFaturaC6 } from '../../app/persistence/repositorio-decisao-fatura-c6.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { construirFaturaC6Sintetica, LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'

/**
 * AUDITORIA: duas reemissões (uploads distintos, mesmo conteúdo lógico) declaradas EQUIVALENTES para o
 * mesmo mês — a compra deve entrar UMA ÚNICA vez no Financeiro. Nunca deduz equivalência por final de
 * cartão, nome de aba, valor ou descrição: só a declaração humana explícita decide.
 */
let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-c6-equivalencia-'))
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

describe('AUDITORIA — duas reemissões C6 declaradas equivalentes no mesmo mês', () => {
  it('a compra de R$ 50,00 entra UMA ÚNICA vez no Financeiro de março/2026, nunca duas', async () => {
    const senha = instalarCredencial('c6-fatura-master.dpapi', 'senha-teste-equivalencia-000')
    const bytesOriginais = await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA] })
    const bytes1 = new Uint8Array(officeCrypto.encrypt(Buffer.from(bytesOriginais), { password: senha }))
    // Reemissão: MESMO conteúdo lógico, bytes cifrados DIFERENTES (hash diferente — documento físico distinto).
    const bytes2 = new Uint8Array(officeCrypto.encrypt(Buffer.from(bytesOriginais), { password: senha }))
    const bytes2Variante = new Uint8Array([...bytes2, 0])

    const proc = criarProcessadorComPromocaoAutomatica(opened.db)
    await proc(bytes1)
    await proc(bytes2Variante)
    const doc1 = identificarDocumentoFisico(bytes1).id
    const doc2 = identificarDocumentoFisico(bytes2Variante).id
    expect(doc1).not.toBe(doc2) // dois documentos físicos distintos, mesma compra real

    // Declaração humana: os dois documentos são a MESMA fatura (reemissão), mês março/2026 — só doc1 é o ESCOLHIDO.
    await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1, doc2], documentoEscolhidoId: doc1, ano: 2026, mes: 3 })

    const f = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    // Uma reemissão declarada equivalente NUNCA pode contar a mesma compra duas vezes.
    expect(f.despesasIdentificadas.parcelas.compraFaturaC6).toEqual({ quantidade: 1, total: '50.00' })
    expect(f.fluxo.saidasValor).toBe('50.00')
    expect(f.fluxo.saidasQuantidade).toBe(1)
  })

  it('trocar o escolhido (doc2 em vez de doc1) move a competência sem nunca somar os dois juntos', async () => {
    const senha = instalarCredencial('c6-fatura-master.dpapi', 'senha-teste-equivalencia-troca-000')
    const bytesOriginais = await construirFaturaC6Sintetica({ linhas: [LINHA_UNICA] })
    const bytes1 = new Uint8Array(officeCrypto.encrypt(Buffer.from(bytesOriginais), { password: senha }))
    const bytes2 = new Uint8Array([...new Uint8Array(officeCrypto.encrypt(Buffer.from(bytesOriginais), { password: senha })), 0])

    const proc = criarProcessadorComPromocaoAutomatica(opened.db)
    await proc(bytes1)
    await proc(bytes2)
    const doc1 = identificarDocumentoFisico(bytes1).id
    const doc2 = identificarDocumentoFisico(bytes2).id

    await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1, doc2], documentoEscolhidoId: doc1, ano: 2026, mes: 3 })
    const antes = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    expect(antes.despesasIdentificadas.parcelas.compraFaturaC6).toEqual({ quantidade: 1, total: '50.00' })

    // Troca o escolhido para doc2 (nova decisão invalida a antiga automaticamente por documento já coberto).
    await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1, doc2], documentoEscolhidoId: doc2, ano: 2026, mes: 3 })
    const depois = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    // Ainda UMA única compra contada — nunca as duas juntas.
    expect(depois.despesasIdentificadas.parcelas.compraFaturaC6).toEqual({ quantidade: 1, total: '50.00' })
    expect(depois.fluxo.saidasValor).toBe('50.00')
  })
})
