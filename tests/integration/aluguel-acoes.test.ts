import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { obterAluguelAcoesAnual } from '../../app/application/aluguel-acoes.js'
import { CONTA_SINTETICA_A, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'

/**
 * Aluguel Ações — líquido do período (Pacote 4 ETAPA 3, D6/D7). Fixtures 100% sintéticas.
 * Líquido = TaxaRemuneracao + ReembolsoCustodia − IR − Emolumentos − Corretagem (tudo em módulo na
 * extração; o sinal só existe aqui, nunca no valor armazenado).
 */

const CHAVE = new Uint8Array(32).fill(7)

let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-aluguel-acoes-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

async function importarMaio(movimentos: Parameters<typeof linhasExtratoContaCorrente>[2]) {
  const bytes = await construirBtgSintetico({
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 100, movimentos),
    capa: { ...CONTA_SINTETICA_A, periodoInicio: '01/05/26', periodoFim: '31/05/26', emitidoEm: '01/06/26 09:00' }
  })
  await criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })(bytes)
}

describe('Aluguel Ações — líquido do período (Pacote 4 ETAPA 3)', () => {
  it('líquido = bruto (taxa+reembolso) menos descontos (IR+emolumentos+corretagem); nunca por ativo, só o agregado', async () => {
    await importarMaio([
      { data: '2026-05-02', descricao: 'TAXA REMUNERAÇÃO - BTC TEST3', valor: 10 },
      { data: '2026-05-02', descricao: 'IR - BTC TEST3', valor: -2 },
      { data: '2026-05-03', descricao: 'LIQ BOLSA (CORRETAGEM BTC ALUGUEL)', valor: -0.5 },
      { data: '2026-05-04', descricao: 'TAXA EMOLUMENTOS - BTC TEST3', valor: -0.3 },
      { data: '2026-05-05', descricao: 'REEMBOLSO DE CUSTÓDIA REMUNERADA - ALUGUEL', valor: 0.01 }
    ])
    const r = await obterAluguelAcoesAnual(opened.db, 2026)
    if (r.estado !== 'disponivel') return expect.fail(`esperava disponivel, veio ${r.estado}`)
    // 10 + 0.01 - 2 - 0.5 - 0.3 = 7.21
    expect(r.liquido).toBe('7.21')
    expect(r.quantidade).toBe(5)
    expect(r.porComponente.map((c) => [c.componente, c.total])).toEqual([
      ['TaxaRemuneracao', '10.00'],
      ['Ir', '2.00'],
      ['Emolumentos', '0.30'],
      ['Corretagem', '0.50'],
      ['ReembolsoCustodia', '0.01']
    ])
  })

  it('líquido pode ser NEGATIVO (descontos do período maiores que os créditos) — nunca tratado como erro nem como zero', async () => {
    await importarMaio([
      { data: '2026-05-02', descricao: 'TAXA REMUNERAÇÃO - BTC TEST3', valor: 1 },
      { data: '2026-05-03', descricao: 'LIQ BOLSA (CORRETAGEM BTC ALUGUEL)', valor: -5 }
    ])
    const r = await obterAluguelAcoesAnual(opened.db, 2026)
    if (r.estado !== 'disponivel') return expect.fail('esperava disponivel')
    expect(r.liquido).toBe('-4.00')
  })

  it('sem nenhum extrato vigente: estado indisponível explícito (nunca zero implícito)', async () => {
    const r = await obterAluguelAcoesAnual(opened.db, 2026)
    expect(r).toEqual({ estado: 'indisponivel', motivo: 'sem-extrato-vigente' })
  })

  it('identidade de conta bloqueada é estado explícito — nunca lista vazia nem zero', async () => {
    await importarMaio([{ data: '2026-05-02', descricao: 'TAXA REMUNERAÇÃO - BTC TEST3', valor: 1 }])
    opened.sqlite.exec('DELETE FROM identidade_conta_referencia')
    expect(await obterAluguelAcoesAnual(opened.db, 2026)).toEqual({ estado: 'identidade-bloqueada', motivo: 'sem-referencia' })
  })

  it('Dividendo/JCP e Aluguel Ações nunca se misturam — cada um no seu próprio fato, mesmo no mesmo documento', async () => {
    await importarMaio([
      { data: '2026-05-02', descricao: 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3', valor: 50 },
      { data: '2026-05-03', descricao: 'TAXA REMUNERAÇÃO - BTC TEST3', valor: 10 }
    ])
    const r = await obterAluguelAcoesAnual(opened.db, 2026)
    if (r.estado !== 'disponivel') return expect.fail('esperava disponivel')
    expect(r.liquido).toBe('10.00') // só a taxa, nunca o dividendo
    expect(r.quantidade).toBe(1)
  })

  it('reapresentar o mesmo documento não duplica o líquido (idempotência)', async () => {
    const movimentos = [
      { data: '2026-05-02', descricao: 'TAXA REMUNERAÇÃO - BTC TEST3', valor: 10 },
      { data: '2026-05-03', descricao: 'IR - BTC TEST3', valor: -2 }
    ]
    await importarMaio(movimentos)
    await importarMaio(movimentos)
    const r = await obterAluguelAcoesAnual(opened.db, 2026)
    if (r.estado !== 'disponivel') return expect.fail('esperava disponivel')
    expect(r.liquido).toBe('8.00')
    expect(r.quantidade).toBe(2) // mesmo hash de bytes = mesmo documento = não duplica
  })
})
