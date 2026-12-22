import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { comProgresso } from '../../app/application/progresso-importacao.js'
import { comIntegridade } from '../../app/application/integridade-importacao.js'

/**
 *  No pipeline real (banco descartável): contagem de linhas do extrato, desfecho de integridade, falha de promoção que não parece
 * sucesso, reapresentação sem duplicar e etapas de progresso reais emitidas em ordem.
 */
const falhaPromocao = vi.hoisted(() => ({ ativa: false }))
vi.mock('../../app/application/promover-pendentes.js', async (original) => {
  const real = await original<typeof import('../../app/application/promover-pendentes.js')>()
  return { ...real, promoverItensElegiveis: async (...args: Parameters<typeof real.promoverItensElegiveis>) => { if (falhaPromocao.ativa) throw new Error('falha simulada'); return real.promoverItensElegiveis(...args) } }
})
const { criarProcessadorComPromocaoAutomatica } = await import('../../app/application/processar-documento-completo.js')

let dir: string
let opened: OpenedDatabase
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-integridade-'))
  opened = openDatabase(path.join(dir, 'a.db'))
  falhaPromocao.ativa = false
})
afterEach(async () => {
  await closeDatabase(opened)
  try { if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* Windows pode segurar o handle por instantes */ }
})
const total = (tabela: string) => (opened.sqlite.prepare(`SELECT COUNT(*) n FROM ${tabela}`).get() as { n: number }).n
let bytes: Uint8Array
beforeEach(async () => {
  // Marcadores de saldo (ignorados de propósito) + 2 movimentações. Bytes idênticos em todas as chamadas = mesma identidade documental.
  bytes = await construirBancoASintetico([
    ['01/03/2026', 'SALDO ANTERIOR', '', '', '0,00', ''],
    ['02/03/2026', 'Compra Teste', 'Loja', '1', '-50,00', 'Saída'],
    ['03/03/2026', 'Deposito Teste', 'Origem', '2', '70,00', 'Entrada'],
    ['03/03/2026', 'S A L D O', '', '', '20,00', '']
  ])
})

describe('integridade e progresso no pipeline', () => {
  it('extrato: conta linhas lidas/aproveitadas/ignoradas, importa integralmente e etapas reais chegam em ordem', async () => {
    const proc = criarProcessadorComPromocaoAutomatica(opened.db)
    const etapas: string[] = []
    const r = comIntegridade(await comProgresso((e) => etapas.push(e), () => proc(bytes, 'e.xlsx')))
    expect(r).toMatchObject({ reconhecido: true, modelo: 'capacidade-unica', contagemLinhas: { lidas: 4, aproveitadas: 2, ignoradas: 2, rejeitadas: 0 } })
    expect((r as { integridade?: { nivel: string } }).integridade?.nivel).toBe('integral')
    expect(etapas).toEqual(['leitura', 'extracao', 'gravacao', 'interpretacao'])
    expect(total('entidade_definitiva')).toBe(2)
  })

  it('promoção falha: o documento fica gravado mas o desfecho é PARCIAL (nunca sucesso); reenviar conclui sem duplicar', async () => {
    const proc = criarProcessadorComPromocaoAutomatica(opened.db)
    falhaPromocao.ativa = true
    const r1 = comIntegridade(await proc(bytes, 'e.xlsx')) as { promocaoFalhou?: boolean; integridade?: { nivel: string; mensagem: string } }
    expect(r1.promocaoFalhou).toBe(true)
    expect(r1.integridade?.nivel).toBe('parcial')
    expect(total('item_proposto')).toBe(2)
    expect(total('entidade_definitiva')).toBe(0) // não entrou nos totais — e o resultado não finge que entrou

    falhaPromocao.ativa = false
    const r2 = comIntegridade(await proc(bytes, 'e.xlsx')) as { promocaoFalhou?: boolean; integridade?: { nivel: string } }
    expect(r2.promocaoFalhou).toBeUndefined()
    expect(total('item_proposto')).toBe(2) // nada duplicado
    expect(total('entidade_definitiva')).toBe(2)
    expect(r2.integridade?.nivel).toBe('integral')
  })

  it('reapresentar o mesmo documento já importado não duplica nada', async () => {
    const proc = criarProcessadorComPromocaoAutomatica(opened.db)
    await proc(bytes, 'e.xlsx')
    await proc(bytes, 'e.xlsx')
    expect(total('entidade_definitiva')).toBe(2)
    expect(total('item_proposto')).toBe(2)
  })
})
