import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { declararCompetencia } from '../../app/persistence/repositorio-competencia.js'
import { construirItauFaturaPdfSintetico } from '../unit/ingestion/itau-fatura/pdf-sintetico.js'

function faturaSintetica(): Uint8Array {
  return new Uint8Array(construirItauFaturaPdfSintetico([
    { x: 10, y: 760, texto: 'Santander' },
    { x: 10, y: 740, texto: 'Ola, PESSOA TESTE! Esta e a fatura do seu cartao' },
    { x: 10, y: 720, texto: 'UNIQUE VISA contendo compras e pagamentos realizados' },
    { x: 10, y: 690, texto: 'Detalhamento da Fatura' },
    { x: 10, y: 670, texto: 'Pagamento e Demais Creditos' },
    { x: 10, y: 650, texto: 'Compra Data Descricao Parcela R$ US$' },
    { x: 33, y: 630, texto: '05/03 PAGAMENTO DE FATURA-INTERNET' },
    { x: 205, y: 630, texto: '-100,00' },
    { x: 10, y: 610, texto: 'Despesas' },
    { x: 10, y: 590, texto: 'Compra Data Descricao Parcela R$ US$' },
    { x: 33, y: 570, texto: '06/03 COMPRA TESTE' },
    { x: 205, y: 570, texto: '100,00' },
    { x: 10, y: 540, texto: 'Resumo da Fatura' },
    { x: 10, y: 520, texto: 'Total Despesas/Debitos no Brasil' }, { x: 205, y: 520, texto: '100,00' },
    { x: 10, y: 500, texto: 'Total Despesas/Debitos no Exterior' }, { x: 205, y: 500, texto: '0,00' },
    { x: 10, y: 480, texto: 'Total de pagamentos' }, { x: 205, y: 480, texto: '100,00' },
    { x: 10, y: 460, texto: 'Total de creditos' }, { x: 205, y: 460, texto: '0,00' }
  ]))
}

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-santander-fatura-integracao-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
})

describe('Santander fatura — persistência e competência', () => {
  it('pagamento não vira proposta e compra sem competência não entra em total mensal; declaração humana a torna visível', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db)
    const resultado = await processar(faturaSintetica(), 'fatura-sintetica.pdf')
    expect(resultado.reconhecido && resultado.modelo === 'fatura-santander').toBe(true)
    if (!resultado.reconhecido || resultado.modelo !== 'fatura-santander') return
    expect(resultado.pagamentosIdentificados).toBe(1)
    expect(resultado.precisaCompetenciaDeclarada).toBe(true)
    expect(opened.sqlite.prepare('SELECT COUNT(*) n FROM item_proposto').pluck().get()).toBe(1)
    expect(await listarTransacoesConfirmadas(opened.db, { ano: 2026, mes: 3 })).toHaveLength(0)
    expect((await listarTransacoesConfirmadas(opened.db)).length).toBe(1)

    const declarada = await declararCompetencia(opened.db, resultado.documentoFisicoId!, 0, { ano: 2026, mes: 3 })
    expect(declarada.sucesso).toBe(true)
    expect(await listarTransacoesConfirmadas(opened.db, { ano: 2026, mes: 3 })).toHaveLength(1)
  })

  it('falha durante um registro reverte documento, processamento, evidência e proposta juntos', async () => {
    opened.sqlite.exec(`CREATE TRIGGER falha_santander_fatura BEFORE INSERT ON registro_extraido
      WHEN NEW.tipo = 'santander-fatura-lancamento' BEGIN SELECT RAISE(ABORT, 'falha simulada'); END`)
    const processar = criarProcessadorComPersistencia(opened.db)
    await expect(processar(faturaSintetica(), 'fatura-sintetica.pdf')).rejects.toThrow()
    for (const tabela of ['documento_fisico', 'documento_processamento', 'registro_extraido', 'item_proposto']) {
      expect(opened.sqlite.prepare(`SELECT COUNT(*) n FROM ${tabela}`).pluck().get()).toBe(0)
    }
  })
})
