import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterResultadoRealizadoMensal, listarPeriodosDisponiveisResultadoRealizado } from '../../app/application/resultado-realizado.js'
import { construirOperacoesFinalizadasSintetico } from '../unit/ingestion/operacoes-finalizadas/fixtures.js'

/**
 * Agregação mensal de Resultado Realizado.
 * Cobre a distinção obrigatória entre ausência de vigente (A) e vigente com
 * zero operações no mês (B), a não-participação de snapshots históricos, e
 * o contrato de sinal de `perdasRealizadas` (magnitude, nunca negativo).
 * Fixture 100% sintética — bloco base cobre março/abril/junho/julho/setembro
 * de 2021 (ver `tests/unit/ingestion/operacoes-finalizadas/fixtures.ts`).
 */

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-resultado-realizado-mensal-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
    }
  }
})

describe('Ausência de vigente (A) vs vigente com zero operações no mês (B) — nunca confundidas', () => {
  it('(A) sem snapshot vigente: obterResultadoRealizadoMensal e listarPeriodosDisponiveis devolvem vigente:false explícito, nunca zeros', async () => {
    const mensal = await obterResultadoRealizadoMensal(opened.db, { ano: 2026, mes: 3 })
    expect(mensal).toEqual({ vigente: false })

    const periodos = await listarPeriodosDisponiveisResultadoRealizado(opened.db)
    expect(periodos).toEqual({ vigente: false, periodos: [] })
  })

  it('(B) snapshot vigente existe, mas mês solicitado não tem nenhuma operação: agregado R$ 0,00 é legítimo, vigente:true', async () => {
    const bytes = construirOperacoesFinalizadasSintetico() // datas do bloco base: 2021, nenhuma em 2030
    await criarProcessadorComPromocaoAutomatica(opened.db)(bytes)

    const mensal = await obterResultadoRealizadoMensal(opened.db, { ano: 2030, mes: 1 })
    expect(mensal.vigente).toBe(true)
    if (mensal.vigente) {
      expect(mensal.quantidadeTotalOperacoes).toBe(0)
      expect(mensal.resultadoLiquido).toBe('0.00')
      expect(mensal.ganhosRealizados).toBe('0.00')
      expect(mensal.perdasRealizadas).toBe('0.00')
      expect(mensal.operacoes).toHaveLength(0)
    }
  })
})

describe('Agregação mensal — snapshots históricos nunca participam', () => {
  it('mês com só perdas: agregados reconciliam e o snapshot A anterior nunca entra na soma de B', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db)

    const bytesA = construirOperacoesFinalizadasSintetico({
      linhasExtras: [
        // Operação exclusiva de A, no mesmo mês que operações de B — nunca deveria aparecer depois que B for vigente.
        '<tr><td>SO-EM-A</td><td>Comprado</td><td>15/07/2021</td><td>Ações</td><td>CorretoraTeste</td><td>R$ 9,00</td><td>90</td><td>R$ 9,00</td><td>R$ 810,00</td><td>R$ 900,00</td><td>90,00 %</td></tr>'
      ]
    })
    await processar(bytesA)

    const bytesB = construirOperacoesFinalizadasSintetico() // vira vigente automaticamente, substitui A
    await processar(bytesB)

    // Julho/2021 no snapshot B (bloco base): só DUPX02 x2 (-25,00 cada) — SO-EM-A (só existe em A) nunca aparece.
    const julho2021 = await obterResultadoRealizadoMensal(opened.db, { ano: 2021, mes: 7 })
    expect(julho2021.vigente).toBe(true)
    if (julho2021.vigente) {
      expect(julho2021.quantidadeTotalOperacoes).toBe(2)
      expect(julho2021.operacoes.some((o) => o.ativo === 'SO-EM-A')).toBe(false)
      expect(julho2021.operacoes.every((o) => o.ativo === 'DUPX02')).toBe(true)
      // -25.00 * 2 = -50.00 — inteiramente perda, nenhum ganho.
      expect(julho2021.resultadoLiquido).toBe('-50.00')
      expect(julho2021.ganhosRealizados).toBe('0.00')
      expect(julho2021.perdasRealizadas).toBe('50.00') // magnitude positiva
      expect(julho2021.quantidadeOperacoesPerda).toBe(2)
      expect(julho2021.quantidadeOperacoesGanho).toBe(0)
    }
  })

  it('mês com ganho E perda no mesmo período: resultadoLiquido = ganhos - perdas (magnitude), contagens reconciliam com o total', async () => {
    const bytes = construirOperacoesFinalizadasSintetico({
      linhasExtras: [
        '<tr><td>GANHO-MAR</td><td>Comprado</td><td>15/03/2021</td><td>Ações</td><td>CorretoraTeste</td><td>R$ 1,00</td><td>10</td><td>R$ 2,00</td><td>R$ 20,00</td><td>R$ 10,00</td><td>100,00 %</td></tr>',
        '<tr><td>PERDA-MAR</td><td>Comprado</td><td>20/03/2021</td><td>Ações</td><td>CorretoraTeste</td><td>R$ 2,00</td><td>10</td><td>R$ 1,50</td><td>R$ 15,00</td><td>-R$ 4,00</td><td>-25,00 %</td></tr>'
      ]
    })
    await criarProcessadorComPromocaoAutomatica(opened.db)(bytes)

    // SINTX01 (do bloco base) também é 10/03/2021 — mesmo mês, resultado R$ 5,00.
    const marco2021 = await obterResultadoRealizadoMensal(opened.db, { ano: 2021, mes: 3 })
    expect(marco2021.vigente).toBe(true)
    if (marco2021.vigente) {
      expect(marco2021.quantidadeTotalOperacoes).toBe(3) // GANHO-MAR, PERDA-MAR, SINTX01
      expect(marco2021.quantidadeOperacoesGanho).toBe(2)
      expect(marco2021.quantidadeOperacoesPerda).toBe(1)
      expect(marco2021.quantidadeOperacoesZero).toBe(0)
      expect(marco2021.quantidadeOperacoesGanho + marco2021.quantidadeOperacoesPerda + marco2021.quantidadeOperacoesZero).toBe(
        marco2021.quantidadeTotalOperacoes
      )
      expect(marco2021.ganhosRealizados).toBe('15.00') // 10.00 + 5.00
      expect(marco2021.perdasRealizadas).toBe('4.00') // magnitude
      expect(marco2021.resultadoLiquido).toBe('11.00') // 15.00 - 4.00
      // Operação negativa permanece negativa no drill-down.
      const perdaMar = marco2021.operacoes.find((o) => o.ativo === 'PERDA-MAR')
      expect(perdaMar?.resultado).toBe('-4.00')
    }
  })
})

describe('Períodos disponíveis — derivados só de datas reais do snapshot vigente', () => {
  it('não fabrica mês intermediário sem evidência', async () => {
    const bytes = construirOperacoesFinalizadasSintetico({
      linhasExtras: [
        '<tr><td>SO-EM-NOVEMBRO</td><td>Comprado</td><td>05/11/2021</td><td>Ações</td><td>CorretoraTeste</td><td>R$ 1,00</td><td>10</td><td>R$ 1,00</td><td>R$ 10,00</td><td>R$ 1,00</td><td>1,00 %</td></tr>'
      ]
    })
    await criarProcessadorComPromocaoAutomatica(opened.db)(bytes)

    const periodos = await listarPeriodosDisponiveisResultadoRealizado(opened.db)
    expect(periodos.vigente).toBe(true)
    // Bloco base cobre 2021-03, 2021-04, 2021-06, 2021-07, 2021-09 — mais a extra em 2021-11.
    expect(periodos.periodos.some((p) => p.ano === 2021 && p.mes === 11)).toBe(true)
    // Nunca inclui um mês sem nenhuma operação real (ex.: outubro/2021).
    expect(periodos.periodos.some((p) => p.ano === 2021 && p.mes === 10)).toBe(false)
    // Ordenado cronologicamente.
    for (let i = 1; i < periodos.periodos.length; i++) {
      const anterior = periodos.periodos[i - 1]!
      const atual = periodos.periodos[i]!
      expect(atual.ano > anterior.ano || (atual.ano === anterior.ano && atual.mes > anterior.mes)).toBe(true)
    }
  })
})
