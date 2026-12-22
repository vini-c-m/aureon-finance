import { describe, expect, it } from 'vitest'
import { obterInstituicao, obterRotuloFormatoInstituicao } from '../../app/domain/instituicao.js'

/** D11 (b) /: rótulo pelo FORMATO só onde a marca não é provada; nunca substitui a instituição provada. */
describe('instituição × rótulo de formato', () => {
  it('formatos sem marca provada recebem rótulo de formato; a instituição continua null', () => {
    expect(obterInstituicao('lancamento-banco-a')).toBeNull()
    expect(obterRotuloFormatoInstituicao('lancamento-banco-a')).toBe('Extrato BB')
    expect(obterRotuloFormatoInstituicao('lancamento-fatura-c6')).toBe('Fatura C6')
    expect(obterRotuloFormatoInstituicao('lancamento-fatura-itau')).toBe('Fatura Itaú')
  })
  it('marca provada: instituição de verdade e NENHUM rótulo de formato; formato desconhecido: nada', () => {
    expect(obterInstituicao('lancamento-c6')).toBe('C6')
    expect(obterRotuloFormatoInstituicao('lancamento-c6')).toBeNull()
    expect(obterRotuloFormatoInstituicao('lancamento-santander')).toBeNull()
    expect(obterRotuloFormatoInstituicao('formato-inexistente')).toBeNull()
  })
})
