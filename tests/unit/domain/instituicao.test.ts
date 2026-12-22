import { describe, expect, it } from 'vitest'
import { obterInstituicao } from '../../../app/domain/instituicao.js'

describe('instituicao — só quando o detector do formato verifica marca real (F3-C, auditado por formato)', () => {
  it('C6 Extrato: evidência real ("EXTRATO DE CONTA CORRENTE C6 BANK") -> "C6"', () => {
    expect(obterInstituicao('lancamento-c6')).toBe('C6')
  })

  it('Banco A: detector só verifica aba/cabeçalho, nenhuma marca -> null', () => {
    expect(obterInstituicao('lancamento-banco-a')).toBeNull()
  })

  it('C6 Fatura: detector só verifica prefixo "Nome: " + cabeçalho, nenhuma string "C6" -> null', () => {
    expect(obterInstituicao('lancamento-fatura-c6')).toBeNull()
  })

  it('Itaú: detector só verifica rótulos genéricos e máscara de cartão, nenhuma string "Itaú" -> null', () => {
    expect(obterInstituicao('lancamento-fatura-itau')).toBeNull()
  })

  it('BTG (posição e receita): detector só verifica título genérico "Renda Variável" -> null', () => {
    expect(obterInstituicao('posicao-btg')).toBeNull()
    expect(obterInstituicao('receita-btg')).toBeNull()
  })

  it('tipo de origem desconhecido -> null, nunca lança', () => {
    expect(obterInstituicao('formato-inexistente')).toBeNull()
  })
})
