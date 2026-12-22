import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { IPC_CHANNELS } from '../../../app/application/ipc-contract.js'
import { validarPeriodoRendas } from '../../../app/application/rendas-recebidas.js'

/**
 * Wiring de Meus Proventos: application → IPC → preload → renderer.
 * O processo principal não é importável sem Electron, então a consistência dos
 * canais é verificada sobre o código-fonte; o fluxo real é coberto pelo E2E
 * Electron (`tests/e2e/meus-proventos.spec.ts`).
 */
const ler = (relativo: string) => readFileSync(path.resolve(process.cwd(), relativo), 'utf8')

describe('IPC de rendas recebidas', () => {
  it('canais declarados, ligados no preload e registrados no processo principal com a aplicação', () => {
    expect(IPC_CHANNELS.rendasRecebidasPeriodosDisponiveis).toBe('rendasRecebidas:periodosDisponiveis')
    expect(IPC_CHANNELS.rendasRecebidasMensal).toBe('rendasRecebidas:mensal')

    const preload = ler('app/preload/index.ts')
    expect(preload).toMatch(/rendasRecebidas: \{[\s\S]*rendasRecebidasPeriodosDisponiveis[\s\S]*rendasRecebidasMensal/)

    const main = ler('app/main/index.ts')
    expect(main).toMatch(/handle\(IPC_CHANNELS\.rendasRecebidasPeriodosDisponiveis[\s\S]*listarPeriodosRendasRecebidas\(db\.db\)/)
    expect(main).toMatch(/handle\(IPC_CHANNELS\.rendasRecebidasMensal[\s\S]*obterRendasRecebidasMensal\(db\.db, validarPeriodoRendas\(periodo\)\)/)
    // Erro técnico propaga (estado de erro na UI) — nunca vira dado zerado.
    expect(main).toMatch(/falha ao obter rendas recebidas do mês[\s\S]*throw error/)
  })

  it('a UI de Meus Proventos consome só rendasRecebidas: nem receita-investimento legado nem Valores em Trânsito, nem cálculo monetário', () => {
    // Só código: comentários explicam o que NÃO usar e não contam.
    const ui = ler('app/renderer/src/patrimonio/MeusProventos.tsx').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(ui).toContain('window.aureon.rendasRecebidas.periodosDisponiveis')
    expect(ui).toContain('window.aureon.rendasRecebidas.mensal')
    expect(ui).not.toMatch(/listarReceitas|patrimonio\./)
    expect(ui).not.toMatch(/dataLiquidacao|tipoProvento|Valores em Trânsito/i)
    // Só apresentação: sem aritmética sobre valores monetários (parse numérico, reduce/soma).
    expect(ui).not.toMatch(/parseFloat|Number\(|\.reduce\(|toFixed|\* 100|\/ 100/)
  })

  it('validarPeriodoRendas rejeita período malformado na fronteira do IPC', () => {
    expect(validarPeriodoRendas({ ano: 2026, mes: 5 })).toEqual({ ano: 2026, mes: 5 })
    for (const ruim of [null, undefined, {}, { ano: 2026 }, { ano: 2026, mes: 13 }, { ano: 2026, mes: 0 }, { ano: '2026', mes: 5 }, { ano: 2026.5, mes: 5 }]) {
      expect(() => validarPeriodoRendas(ruim)).toThrow('período inválido')
    }
  })
})
