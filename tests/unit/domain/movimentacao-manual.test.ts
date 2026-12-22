import { describe, expect, it } from 'vitest'
import { candidatosDeCoincidencia, MovimentacaoManualInvalidaError, validarChaveSolicitacao, validarDadosMovimentacaoManual, validarMotivoCancelamento } from '../../../app/domain/movimentacao-manual'

/** M1/T1: validação sem inferência e coincidência determinística (mesma data, valor com sinal e instituição). */
const base = { descricao: '  Mercado   do bairro ', valorCentavos: -5000, data: '2026-03-10', instituicao: ' C6 ' }

describe('validarDadosMovimentacaoManual', () => {
  it('normaliza espaços e aceita saída (negativa) e entrada (positiva)', () => {
    expect(validarDadosMovimentacaoManual(base)).toEqual({ descricao: 'Mercado do bairro', valorCentavos: -5000, data: '2026-03-10', instituicao: 'C6' })
    expect(validarDadosMovimentacaoManual({ ...base, valorCentavos: 100, instituicao: undefined }).instituicao).toBeNull()
    expect(validarDadosMovimentacaoManual({ ...base, instituicao: '  ' }).instituicao).toBeNull()
  })

  it.each([
    ['descrição vazia', { descricao: ' ' }, 'descricao'],
    ['descrição longa demais', { descricao: 'x'.repeat(201) }, 'descricao'],
    ['valor zero', { valorCentavos: 0 }, 'valor'],
    ['valor fracionário', { valorCentavos: 10.5 }, 'valor'],
    ['valor em texto', { valorCentavos: '50' }, 'valor'],
    ['data inexistente', { data: '2026-02-30' }, 'data'],
    ['data fora do formato', { data: '10/03/2026' }, 'data']
  ])('recusa %s (nada é adivinhado)', (_nome, parcial, campo) => {
    try {
      validarDadosMovimentacaoManual({ ...base, ...parcial })
      throw new Error('deveria recusar')
    } catch (e) {
      expect(e).toBeInstanceOf(MovimentacaoManualInvalidaError)
      expect((e as MovimentacaoManualInvalidaError).campo).toBe(campo)
    }
  })

  it('chave e motivo são obrigatórios', () => {
    expect(() => validarChaveSolicitacao(' ')).toThrow(MovimentacaoManualInvalidaError)
    expect(validarChaveSolicitacao(' abc ')).toBe('abc')
    expect(() => validarMotivoCancelamento('')).toThrow(MovimentacaoManualInvalidaError)
    expect(validarMotivoCancelamento(' lancei  errado ')).toBe('lancei errado')
  })
})

describe('candidatosDeCoincidencia (T1)', () => {
  const l = (entidadeId: number, p: Partial<{ data: string; centavos: number; instituicao: string }> = {}) => ({ entidadeId, data: '2026-03-10', centavos: -5000, instituicao: 'C6', ...p })
  const manual = { data: '2026-03-10', valorCentavos: -5000, instituicao: 'C6' as string | null }

  it('exige mesma data, mesmo valor COM sinal e mesma instituição; ordena por id', () => {
    const r = candidatosDeCoincidencia(manual, [l(9), l(3), l(4, { data: '2026-03-11' }), l(5, { centavos: 5000 }), l(6, { centavos: -5001 }), l(7, { instituicao: 'Santander' })])
    expect(r.map((x) => x.entidadeId)).toEqual([3, 9])
  })

  it('instituição ausente na manual casa com qualquer; comparação sem acento/caixa', () => {
    expect(candidatosDeCoincidencia({ ...manual, instituicao: null }, [l(1, { instituicao: 'Santander' })])).toHaveLength(1)
    expect(candidatosDeCoincidencia({ ...manual, instituicao: 'ITAÚ' }, [l(1, { instituicao: 'itau' })])).toHaveLength(1)
  })

  it('sem lançamento de extrato igual, não há candidato', () => {
    expect(candidatosDeCoincidencia(manual, [])).toEqual([])
  })
})
