// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { MovimentacaoIpc } from '../../../application/ipc-contract'
import { valoresMensais } from './serie-autorizada'

describe('Série mensal autorizada', () => {
  it('chave da leitura prevalece sobre compra/competencia do registro; ausente não é zero', () => {
    const item = { id: 1, data: '2026-02-01', competenciaEfetiva: null, valor: '-25.00', fluxoFinanceiro: { tipo: 'saida' } } as MovimentacaoIpc
    const serie = valoresMensais([2,3,4].map((mes) => ({ ano: 2026, mes })), { '2026-3': [item], '2026-4': 'erro' })
    expect(serie[0]).toMatchObject({ saidasCentavos: null, estado: 'Carregando…' })
    expect(serie[1]).toMatchObject({ mes: 3, saidasCentavos: 2500 })
    expect(serie[2]).toMatchObject({ saidasCentavos: null, estado: 'Leitura indisponível' })
    expect(valoresMensais([{ ano: 2026, mes: 3 }], { '2026-3': [] })[0]).toMatchObject({ saidasCentavos: null, estado: 'Sem movimentos mensais autorizados' })
  })
})
