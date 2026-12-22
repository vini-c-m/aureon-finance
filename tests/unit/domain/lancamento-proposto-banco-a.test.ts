import { describe, expect, it } from 'vitest'
import { paraLancamentoPropostoBancoA } from '../../../app/domain/lancamento-proposto-banco-a.js'
import type { RegistroExtraidoContaCorrenteBancoA } from '../../../app/domain/registro-extraido.js'

function construirRegistro(overrides: Partial<RegistroExtraidoContaCorrenteBancoA> = {}): RegistroExtraidoContaCorrenteBancoA {
  return {
    documentoFisicoId: 'doc-teste',
    provenancia: { aba: 'Movimentações', linha: 5 },
    dataLancamento: '2026-03-05',
    descricaoLancamento: 'Compra Teste',
    detalheLancamento: 'Detalhe teste',
    identificadorDocumentoBanco: '12345',
    valorNormalizado: -50.5,
    direcaoDeclarada: 'Saida',
    ...overrides
  }
}

describe('paraLancamentoPropostoBancoA', () => {
  it('transformação 1:1 pura — nenhum campo é descartado ou inventado', () => {
    const registro = construirRegistro()
    const proposta = paraLancamentoPropostoBancoA(registro)

    expect(proposta).toEqual({
      documentoFisicoId: 'doc-teste',
      data: '2026-03-05',
      descricaoLancamento: 'Compra Teste',
      detalheLancamento: 'Detalhe teste',
      identificadorDocumentoBanco: '12345',
      valor: -50.5,
      direcaoDeclarada: 'Saida'
    })
  })

  it('preserva ausência (null) de detalhe/identificador/direção declarada sem inventar valor', () => {
    const registro = construirRegistro({
      detalheLancamento: null,
      identificadorDocumentoBanco: null,
      direcaoDeclarada: null
    })
    const proposta = paraLancamentoPropostoBancoA(registro)

    expect(proposta.detalheLancamento).toBeNull()
    expect(proposta.identificadorDocumentoBanco).toBeNull()
    expect(proposta.direcaoDeclarada).toBeNull()
  })

  it('nunca inclui proveniência — Proposta não carrega aba/linha (F2-A: proveniência fica só na evidência)', () => {
    const proposta = paraLancamentoPropostoBancoA(construirRegistro())
    expect(proposta).not.toHaveProperty('provenancia')
  })
})
