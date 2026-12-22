import { describe, expect, it } from 'vitest'
import { chaveNomeCarteira, DadoCarteiraInvalidoError, normalizarChaveAtivo, normalizarNomeCarteira, parsePercentualParticipacao } from '../../../app/domain/carteira-usuario.js'

describe('carteira-usuario (domínio)', () => {
  it('normaliza o nome e compara sem caixa/acento', () => {
    expect(normalizarNomeCarteira('  Longo   prazo ')).toBe('Longo prazo')
    expect(chaveNomeCarteira('Aposentadoria')).toBe(chaveNomeCarteira(' aposentádoria '.trim()))
  })
  it('recusa nome vazio, longo e com caractere de controle', () => {
    expect(() => normalizarNomeCarteira('   ')).toThrow(DadoCarteiraInvalidoError)
    expect(() => normalizarNomeCarteira('x'.repeat(61))).toThrow(DadoCarteiraInvalidoError)
    expect(() => normalizarNomeCarteira('a\nb')).toThrow(DadoCarteiraInvalidoError)
    expect(() => normalizarChaveAtivo(undefined)).toThrow(DadoCarteiraInvalidoError)
  })
  it.each([
    ['12', 1200],
    ['12,5', 1250],
    ['12.5%', 1250],
    ['33,33', 3333],
    ['0', 0],
    ['100', 10000],
    [' 7,05 % ', 705]
  ])('percentual %s → %i pontos-base', (texto, esperado) => {
    expect(parsePercentualParticipacao(texto)).toBe(esperado)
  })
  it.each(['', 'abc', '100,01', '101', '-1', '1,234', '1e2', '1,2,3'])('percentual inválido %j é recusado (nunca arredonda nem adivinha)', (texto) => {
    expect(() => parsePercentualParticipacao(texto)).toThrow(DadoCarteiraInvalidoError)
  })
})
