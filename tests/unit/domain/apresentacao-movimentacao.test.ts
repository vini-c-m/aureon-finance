import { describe, expect, it } from 'vitest'
import { compreenderApresentacaoAusente } from '../../../app/domain/apresentacao-movimentacao.js'
import { determinarFluxoFinanceiro, type FluxoFinanceiro } from '../../../app/domain/fluxo-financeiro.js'

const SAIDA: FluxoFinanceiro = { tipo: 'saida' }
const ENTRADA: FluxoFinanceiro = { tipo: 'entrada' }

describe('apresentacao-movimentacao — compreenderApresentacaoAusente (— organização financeira)', () => {
  it('saída via PIX: meio comprovado, finalidade explicitamente não identificada', () => {
    expect(compreenderApresentacaoAusente(SAIDA, 'PIX - ENVIADO')).toEqual({
      principal: 'Saída via PIX',
      secundario: 'Finalidade não identificada',
      meio: 'pix'
    })
  })

  it('entrada via PIX', () => {
    expect(compreenderApresentacaoAusente(ENTRADA, 'PIX - RECEBIDO')).toEqual({
      principal: 'Entrada via PIX',
      secundario: 'Finalidade não identificada',
      meio: 'pix'
    })
  })

  it('entrada via TED', () => {
    expect(compreenderApresentacaoAusente(ENTRADA, 'RECEBIMENTO DE TED')).toEqual({
      principal: 'Entrada via TED',
      secundario: 'Finalidade não identificada',
      meio: 'ted'
    })
  })

  it('correção pós-demo: saída via boleto (auditoria Santander real)', () => {
    expect(compreenderApresentacaoAusente(SAIDA, 'PAGAMENTO DE BOLETO OUTROS BANCOS')).toEqual({
      principal: 'Saída via boleto',
      secundario: 'Finalidade não identificada',
      meio: 'boleto'
    })
  })

  it('meio desconhecido: só direção, sem segundo texto inventado', () => {
    expect(compreenderApresentacaoAusente(SAIDA, 'BB CONSÓRCIO - PRESTAÇÃO')).toEqual({
      principal: 'Saída não classificada',
      secundario: null,
      meio: null
    })
  })

  it('nunca inventa finalidade específica (nunca produz algo como "Despesa" ou uma Categoria)', () => {
    const resultado = compreenderApresentacaoAusente(SAIDA, 'PIX - ENVIADO')
    expect(resultado.principal).not.toMatch(/despesa|receita|categoria/i)
    expect(resultado.secundario).not.toMatch(/despesa|receita/i)
  })

  it('Compra de fatura (sinal cru POSITIVO) é Saída, nunca "Entrada não classificada" — direção pelo fluxo canônico', () => {
    for (const origem of ['lancamento-fatura-c6', 'lancamento-fatura-itau', 'lancamento-fatura-santander']) {
      const fluxo = determinarFluxoFinanceiro(origem, 12345, null)
      expect(compreenderApresentacaoAusente(fluxo, 'LOJA TESTE')).toEqual({ principal: 'Saída não classificada', secundario: null, meio: null })
    }
  })

  it('Extrato mantém o sinal como direção (valor positivo = Entrada, negativo = Saída)', () => {
    expect(compreenderApresentacaoAusente(determinarFluxoFinanceiro('lancamento-santander', 20000, null), 'CREDITO QA').principal).toBe('Entrada não classificada')
    expect(compreenderApresentacaoAusente(determinarFluxoFinanceiro('lancamento-santander', -4000, null), 'COMPRA QA').principal).toBe('Saída não classificada')
  })

  it('Valor negativo em fatura (crédito/pagamento/estorno não identificado) NÃO declara Entrada nem Saída', () => {
    const fluxo = determinarFluxoFinanceiro('lancamento-fatura-itau', -12345, null)
    expect(fluxo).toEqual({ tipo: 'ambiguo', motivo: 'credito-fatura-sem-contrato' })
    const r = compreenderApresentacaoAusente(fluxo, 'PAGAMENTO FATURA')
    expect(r).toEqual({ principal: 'Crédito na fatura', secundario: 'Natureza não identificada (pagamento, estorno ou ajuste)', meio: null })
    expect(`${r.principal} ${r.secundario}`).not.toMatch(/entrada|saída|saida/i)
  })

  it('Origem não reconhecida também não inventa direção', () => {
    const r = compreenderApresentacaoAusente({ tipo: 'ambiguo', motivo: 'origem-nao-reconhecida' }, 'X')
    expect(r.principal).toBe('Movimentação sem sentido definido')
    expect(r.principal).not.toMatch(/entrada|saída/i)
  })
})
