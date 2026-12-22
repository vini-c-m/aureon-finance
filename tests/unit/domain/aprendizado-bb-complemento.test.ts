import { describe, expect, it } from 'vitest'
import { derivarPadrao, normalizarComplementoBancoA } from '../../../app/domain/aprendizado-classificacao-transacao.js'

/**
 * O detalhe do PIX no extrato BB é "dd/mm hh:mm <documento da contraparte> NOME": data, hora e documento mudam (ou identificam uma pessoa) e nunca devem fazer parte da identidade
 * do aprendizado — a contraparte é o NOME, como no extrato Santander. O documento (CPF/CNPJ) também não entra na chave (dado pessoal). Nomes inventados.
 */
describe('normalizarComplementoBancoA', () => {
  it('remove data, hora e o documento de 9+ dígitos que antecedem o nome', () => {
    expect(normalizarComplementoBancoA('05/05 10:01 98947303453 FULANO DE TESTE')).toBe('FULANO DE TESTE')
    expect(normalizarComplementoBancoA('21/11 08:33 12345678000199 EMPRESA TESTE LTDA')).toBe('EMPRESA TESTE LTDA')
    expect(normalizarComplementoBancoA('05/05 10:01 FULANO DE TESTE')).toBe('FULANO DE TESTE')
  })
  it('sem o padrão, devolve o texto como está; vazio vira null', () => {
    expect(normalizarComplementoBancoA('CONTRAPARTE QUALQUER')).toBe('CONTRAPARTE QUALQUER')
    expect(normalizarComplementoBancoA('05/05 10:01')).toBeNull()
    expect(normalizarComplementoBancoA(null)).toBeNull()
    expect(normalizarComplementoBancoA('  ')).toBeNull()
  })
  it('dígitos que fazem parte do nome (menos de 9) são preservados', () => {
    expect(normalizarComplementoBancoA('05/05 10:01 LOJA 24 HORAS')).toBe('LOJA 24 HORAS')
  })
})

describe('derivarPadrao com o complemento do BB normalizado', () => {
  const evento = (complemento: string | null) => ({ origemTipo: 'lancamento-banco-a', descricao: 'Pix - Enviado', complemento, fluxoSemTipo: { tipo: 'saida' as const } as any })
  it('duas datas/horas/documentos diferentes da MESMA contraparte dão a MESMA chave (N2: candidata, ativa na 2ª decisão)', () => {
    const a = derivarPadrao({ ...evento(normalizarComplementoBancoA('05/05 10:01 98947303453 FULANO DE TESTE')) })
    const b = derivarPadrao({ ...evento(normalizarComplementoBancoA('06/06 09:12 11122233344 FULANO DE TESTE')) })
    expect(a).toMatchObject({ elegivel: true, nivel: 'N2', modo: 'exata' })
    expect(a).toEqual(b)
  })
  it('contrapartes diferentes continuam diferentes; sem nome o padrão é inelegível (genérico)', () => {
    const a = derivarPadrao({ ...evento(normalizarComplementoBancoA('05/05 10:01 FULANO DE TESTE')) })
    const c = derivarPadrao({ ...evento(normalizarComplementoBancoA('05/05 10:01 CICRANO DE TESTE')) })
    expect(a).not.toEqual(c)
    expect(derivarPadrao({ ...evento(normalizarComplementoBancoA('05/05 10:01')) })).toMatchObject({ elegivel: false })
  })
})
