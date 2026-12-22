import { describe, expect, it } from 'vitest'
import { resumirFluxoFinanceiro } from '../../../app/domain/fluxo-financeiro.js'
import {
  classificarParcelaFaturaC6,
  resumirDespesasIdentificadas,
  situacaoDasDespesas,
  subtotalDespesasIdentificadas,
  type ItemDespesa,
  type ParcelaFaturaC6
} from '../../../app/domain/despesas-identificadas.js'
import type { TipoEconomico } from '../../../app/domain/classificacao.js'

// Compra de fatura C6 sem outra indicação é À VISTA ("Única"); nas demais origens não há parcela.
const item = (
  origemTipo: string,
  centavos: number,
  tipoEconomico: TipoEconomico | null = null,
  parcelaFatura: ParcelaFaturaC6 | null = origemTipo === 'lancamento-fatura-c6' ? 'avista' : null
): ItemDespesa => ({ origemTipo, centavos, tipoEconomico, parcelaFatura })

describe('despesas-identificadas — resumirDespesasIdentificadas', () => {
  it('parcela 1: Despesa explícita conta uma vez, seja qual for a origem e o sinal', () => {
    const r = resumirDespesasIdentificadas([item('lancamento-banco-a', -5000, 'Despesa'), item('lancamento-fatura-c6', 3000, 'Despesa'), item('lancamento-fatura-itau', 2000, 'Despesa')])
    expect(r.despesaExplicita).toEqual({ quantidade: 3, centavos: 10000 })
    expect(r.compraFaturaC6).toEqual({ quantidade: 0, centavos: 0 })
  })

  it('parcela 2: compra positiva da fatura C6 sem tipo conta; Despesa explícita na mesma origem NÃO conta duas vezes', () => {
    const r = resumirDespesasIdentificadas([item('lancamento-fatura-c6', 10050), item('lancamento-fatura-c6', 2500, 'Despesa')])
    expect(r.compraFaturaC6).toEqual({ quantidade: 1, centavos: 10050 })
    expect(r.despesaExplicita).toEqual({ quantidade: 1, centavos: 2500 })
    expect(subtotalDespesasIdentificadas(r)).toEqual({ quantidade: 2, centavos: 12550 })
  })

  it('compra C6 com Tipo de exclusão (pagamento, transferência, aporte, resgate, estorno) nunca é despesa', () => {
    for (const tipo of ['PagamentoFatura', 'TransferenciaInterna', 'AporteInvestimento', 'ResgateInvestimento'] as const) {
      const r = resumirDespesasIdentificadas([item('lancamento-fatura-c6', 5000, tipo)])
      expect(subtotalDespesasIdentificadas(r).quantidade).toBe(0)
      expect(Object.values(r.foraDoSubtotal).every((c) => c.quantidade === 0)).toBe(true)
    }
    // Linha positiva de fatura marcada como estorno é Saída comum, sem prova de despesa; o crédito é o estorno recebido
    expect(resumirDespesasIdentificadas([item('lancamento-fatura-c6', 5000, 'Estorno')]).foraDoSubtotal.outrasSaidasSemProva).toEqual({ quantidade: 1, centavos: 5000 })
    expect(resumirDespesasIdentificadas([item('lancamento-fatura-c6', -5000, 'Estorno')]).foraDoSubtotal.estornos).toEqual({ quantidade: 1, centavos: 5000 })
  })

  it('pagamento C6 excluído (PagamentoFatura no extrato) não entra em lugar nenhum — evita dupla contagem com as compras da fatura', () => {
    const r = resumirDespesasIdentificadas([item('lancamento-c6', -105000, 'PagamentoFatura'), item('lancamento-fatura-c6', 105000)])
    expect(r.compraFaturaC6).toEqual({ quantidade: 1, centavos: 105000 })
    expect(r.foraDoSubtotal.saidasExtratoSemTipo.quantidade).toBe(0)
  })

  it('saída de extrato sem tipo fica FORA do subtotal (inclui pagamento de cartão sem padrão reconhecido, saque, aplicação, boleto, PIX)', () => {
    const r = resumirDespesasIdentificadas([item('lancamento-santander', -7000), item('lancamento-banco-a', -300), item('lancamento-c6', -1)])
    expect(r.foraDoSubtotal.saidasExtratoSemTipo).toEqual({ quantidade: 3, centavos: 7301 })
    expect(subtotalDespesasIdentificadas(r).quantidade).toBe(0)
  })

  it('entrada, Receita explícita, transferência, aporte e resgate não aparecem no bloco', () => {
    const r = resumirDespesasIdentificadas([
      item('lancamento-banco-a', 120000),
      item('lancamento-banco-a', 100, 'Receita'),
      item('lancamento-banco-a', -20000, 'TransferenciaInterna'),
      item('lancamento-banco-a', -30000, 'AporteInvestimento'),
      item('lancamento-banco-a', 30000, 'ResgateInvestimento')
    ])
    expect(subtotalDespesasIdentificadas(r).quantidade).toBe(0)
    expect(Object.values(r.foraDoSubtotal).every((c) => c.quantidade === 0)).toBe(true)
  })

  it('estornos ficam à parte, sem abatimento: o subtotal continua bruto', () => {
    const r = resumirDespesasIdentificadas([item('lancamento-fatura-c6', 5000), item('lancamento-c6', 5000, 'Estorno'), item('lancamento-banco-a', -300, 'Estorno')])
    expect(r.compraFaturaC6.centavos).toBe(5000)
    expect(subtotalDespesasIdentificadas(r).centavos).toBe(5000) // nenhum abatimento
    expect(r.foraDoSubtotal.estornos).toEqual({ quantidade: 1, centavos: 5000 }) // só o recebido; o envio devolvido é Saída
    expect(r.foraDoSubtotal.outrasSaidasSemProva).toEqual({ quantidade: 1, centavos: 300 })
  })

  it('crédito de fatura sem contrato é declarado como ambíguo, nunca somado nem abatido', () => {
    const r = resumirDespesasIdentificadas([item('lancamento-fatura-c6', -20000), item('lancamento-fatura-itau', -100)])
    expect(r.foraDoSubtotal.creditosFaturaAmbiguos).toEqual({ quantidade: 2, centavos: 20100 })
    expect(subtotalDespesasIdentificadas(r).quantidade).toBe(0)
  })

  it('compra Itaú positiva sem tipo entra em `compraFaturaItau` ("competência Itaú por vencimento") — um item só chega aqui já com competência confirmada', () => {
    const r = resumirDespesasIdentificadas([item('lancamento-fatura-itau', 4000)])
    expect(r.compraFaturaItau).toEqual({ quantidade: 1, centavos: 4000 })
    expect(r.foraDoSubtotal.outrasSaidasSemProva).toEqual({ quantidade: 0, centavos: 0 })
    expect(subtotalDespesasIdentificadas(r).quantidade).toBe(1)
  })

  it('a entrada do domínio não tem Categoria: categoria nunca é prova de natureza', () => {
    const chaves = Object.keys(item('lancamento-banco-a', -1))
    expect(chaves).not.toContain('categoria')
    expect(chaves).not.toContain('subcategoria')
  })

  it('reconciliação: parcelas + saídas fora do subtotal == Saídas do contrato de fluxo (nada perdido, nada duplicado)', () => {
    const itens: ItemDespesa[] = [
      item('lancamento-banco-a', -5000, 'Despesa'),
      item('lancamento-banco-a', -2000),
      item('lancamento-santander', -3300),
      item('lancamento-fatura-c6', 10050),
      item('lancamento-fatura-c6', 700, 'Despesa'),
      item('lancamento-fatura-itau', 9900),
      item('lancamento-c6', -105000, 'PagamentoFatura'),
      item('lancamento-banco-a', -400, 'TransferenciaInterna'),
      item('lancamento-fatura-c6', -8000),
      item('lancamento-c6', 250, 'Estorno'),
      item('lancamento-banco-a', 500000)
    ]
    const d = resumirDespesasIdentificadas(itens)
    const f = resumirFluxoFinanceiro(itens)
    const saidasDoBloco =
      d.despesaExplicita.centavos +
      d.compraFaturaC6.centavos +
      d.compraFaturaItau.centavos +
      d.foraDoSubtotal.saidasExtratoSemTipo.centavos +
      d.foraDoSubtotal.outrasSaidasSemProva.centavos
    expect(saidasDoBloco).toBe(f.saidasCentavos)
    const qtd =
      d.despesaExplicita.quantidade +
      d.compraFaturaC6.quantidade +
      d.compraFaturaItau.quantidade +
      d.foraDoSubtotal.saidasExtratoSemTipo.quantidade +
      d.foraDoSubtotal.outrasSaidasSemProva.quantidade
    expect(qtd).toBe(f.saidasQuantidade)
    expect(d.foraDoSubtotal.estornos.centavos).toBe(f.estornos.centavos)
    expect(d.foraDoSubtotal.creditosFaturaAmbiguos.centavos).toBe(f.ambiguos.centavos)
  })
})

describe('despesas-identificadas — coberturaCartao.pagamentosSemVinculoComprovado (nunca vínculo por data, valor, emissor ou descrição)', () => {
  it('pagamento de cartão Santander SOZINHO (sem nenhuma fatura importada) conta', () => {
    const r = resumirDespesasIdentificadas([item('lancamento-santander', -15713, 'PagamentoFatura')])
    expect(r.coberturaCartao.pagamentosSemVinculoComprovado).toEqual({ quantidade: 1, centavos: 15713 })
  })

  it('pagamento de cartão Santander CONTINUA contando mesmo com uma fatura C6 (outro emissor) importada no período — coexistência nunca é vínculo', () => {
    const r = resumirDespesasIdentificadas([item('lancamento-santander', -15713, 'PagamentoFatura'), item('lancamento-fatura-c6', 10050)])
    expect(r.coberturaCartao.pagamentosSemVinculoComprovado).toEqual({ quantidade: 1, centavos: 15713 })
  })

  it('pagamento de cartão C6 CONTINUA contando mesmo com a fatura C6 do MESMO período presente — a presença de uma fatura NUNCA basta para suprimir o aviso, nem por valor, nem por emissor', () => {
    const r = resumirDespesasIdentificadas([item('lancamento-c6', -10050, 'PagamentoFatura'), item('lancamento-fatura-c6', 10050)]) // mesmo valor, mesmo emissor — ainda assim sem vínculo comprovado
    expect(r.coberturaCartao.pagamentosSemVinculoComprovado).toEqual({ quantidade: 1, centavos: 10050 })
  })

  it('pagamento de cartão C6 sozinho (nenhuma fatura C6 no período) também conta — mesmo resultado com ou sem fatura presente', () => {
    const r = resumirDespesasIdentificadas([item('lancamento-c6', -10050, 'PagamentoFatura')])
    expect(r.coberturaCartao.pagamentosSemVinculoComprovado).toEqual({ quantidade: 1, centavos: 10050 })
  })

  it('múltiplos pagamentos somam corretamente; Despesa/Receita/Estorno/outros tipos nunca contam aqui', () => {
    const r = resumirDespesasIdentificadas([
      item('lancamento-santander', -5000, 'PagamentoFatura'),
      item('lancamento-c6', -3000, 'PagamentoFatura'),
      item('lancamento-banco-a', -1000, 'Despesa'),
      item('lancamento-santander', -400, 'Estorno')
    ])
    expect(r.coberturaCartao.pagamentosSemVinculoComprovado).toEqual({ quantidade: 2, centavos: 8000 })
  })
})

describe('despesas-identificadas — compras da fatura C6 ("resolução humana C6": competência vem de decisão, não de parcela nem de data de compra)', () => {
  const c6 = (parcela: ParcelaFaturaC6 | null, centavos = 5000, tipo: TipoEconomico | null = null) => item('lancamento-fatura-c6', centavos, tipo, parcela)

  it('compra à vista conta integralmente — item só chega aqui com competência já confirmada pela consulta (decisão ativa)', () => {
    const r = resumirDespesasIdentificadas([c6('avista', 10000), c6('avista', 2500)])
    expect(r.compraFaturaC6).toEqual({ quantidade: 2, centavos: 12500 })
    expect(r.foraDoSubtotal.parcelasFaturaCompetenciaNaoConfirmada).toEqual({ quantidade: 0, centavos: 0 })
  })

  it('parcela (1/n, k/n) também conta integralmente — a parcela deixou de gatear o subtotal: só a decisão humana decide se o item chega aqui', () => {
    const r = resumirDespesasIdentificadas([c6('avista', 10000), c6('primeira', 3000), c6('posterior', 2500), c6('posterior', 700)])
    expect(r.compraFaturaC6).toEqual({ quantidade: 4, centavos: 16200 })
    expect(r.foraDoSubtotal.parcelasFaturaCompetenciaNaoConfirmada).toEqual({ quantidade: 0, centavos: 0 }) // nunca mais populado por este caminho
    expect(subtotalDespesasIdentificadas(r)).toEqual({ quantidade: 4, centavos: 16200 })
  })

  it('parcela ilegível ou ausente também conta — a informação de parcela não é mais usada para decidir prova de competência aqui (isso é responsabilidade da consulta/decisão)', () => {
    const r = resumirDespesasIdentificadas([c6('desconhecida', 700), c6(null, 300)])
    expect(r.compraFaturaC6).toEqual({ quantidade: 2, centavos: 1000 })
  })

  it('Despesa explícita continua contando à parte, independente da parcela', () => {
    const r = resumirDespesasIdentificadas([c6('posterior', 3000, 'Despesa'), c6('primeira', 1000, 'Despesa')])
    expect(r.despesaExplicita).toEqual({ quantidade: 2, centavos: 4000 })
    expect(r.compraFaturaC6.quantidade).toBe(0)
  })

  it('parcela com Tipo de exclusão (pagamento, estorno) segue as regras de exclusão, independente da parcela', () => {
    const r = resumirDespesasIdentificadas([c6('posterior', 3000, 'PagamentoFatura'), c6('posterior', -2000, 'Estorno')])
    expect(r.compraFaturaC6.quantidade).toBe(0)
    expect(r.foraDoSubtotal.estornos).toEqual({ quantidade: 1, centavos: 2000 })
  })

  it('a reconciliação com as Saídas do contrato bate exatamente: todas as compras C6 (qualquer parcela) somam no subtotal', () => {
    const itens = [c6('avista', 10000), c6('primeira', 3000), c6('posterior', 2500), item('lancamento-banco-a', -700)]
    const d = resumirDespesasIdentificadas(itens)
    const f = resumirFluxoFinanceiro(itens)
    const somaBloco =
      d.despesaExplicita.centavos + d.compraFaturaC6.centavos + d.foraDoSubtotal.parcelasFaturaCompetenciaNaoConfirmada.centavos + d.foraDoSubtotal.saidasExtratoSemTipo.centavos + d.foraDoSubtotal.outrasSaidasSemProva.centavos
    expect(somaBloco).toBe(f.saidasCentavos)
    expect(f.saidasCentavos).toBe(16200)
    expect(d.compraFaturaC6.centavos).toBe(15500) // as três compras C6 (10000+3000+2500), todas provadas
  })

  it('classificarParcelaFaturaC6: só "Única" e fração com inteiros válidos; nunca deriva nada de k/n', () => {
    expect(classificarParcelaFaturaC6({ tipo: 'unica', textoOriginal: 'Única' })).toBe('avista')
    expect(classificarParcelaFaturaC6({ tipo: 'parcelada', parcelaAtual: 1, totalParcelas: 10, textoOriginal: '1/10' })).toBe('primeira')
    expect(classificarParcelaFaturaC6({ tipo: 'parcelada', parcelaAtual: 2, totalParcelas: 10, textoOriginal: '2/10' })).toBe('posterior')
    expect(classificarParcelaFaturaC6({ tipo: 'parcelada', parcelaAtual: 10, totalParcelas: 10, textoOriginal: '10/10' })).toBe('posterior')
    for (const ruim of [null, undefined, 'x', 3, {}, { tipo: 'parcelada' }, { tipo: 'parcelada', parcelaAtual: 0 }, { tipo: 'parcelada', parcelaAtual: 1.5 }, { tipo: 'outra' }]) {
      expect(classificarParcelaFaturaC6(ruim)).toBe('desconhecida')
    }
  })
})

describe('despesas-identificadas — situacaoDasDespesas (fonte incerta/ausente nunca vira R$ 0,00)', () => {
  const base = { temTransacoesNoMes: true, santanderIncerto: false, santanderExcluidoDosTotais: false, c6Incerto: false, movimentacoesNosTotais: 5, integridadeCompleta: true }

  it('mês sem transações: sem-movimentacoes', () => {
    expect(situacaoDasDespesas({ ...base, temTransacoesNoMes: false })).toEqual({ situacao: 'sem-movimentacoes', motivo: 'sem-movimentacoes-no-mes' })
  })
  it('leitura confiável: disponível', () => {
    expect(situacaoDasDespesas(base)).toEqual({ situacao: 'disponivel', motivo: null })
  })
  it('Santander incerto com filtro ativo e outras fontes nos totais: cobertura parcial', () => {
    expect(situacaoDasDespesas({ ...base, santanderIncerto: true, santanderExcluidoDosTotais: true })).toEqual({ situacao: 'cobertura-parcial', motivo: 'vigencia-santander-nao-confirmada' })
  })
  it('Santander incerto com filtro ativo e nada seguro nos totais: indisponível', () => {
    expect(situacaoDasDespesas({ ...base, santanderIncerto: true, santanderExcluidoDosTotais: true, movimentacoesNosTotais: 0 })).toEqual({ situacao: 'indisponivel', motivo: 'vigencia-santander-nao-confirmada' })
  })
  it('Santander incerto com filtro desligado (possível duplicidade): indisponível — valor nunca exibido', () => {
    expect(situacaoDasDespesas({ ...base, santanderIncerto: true })).toEqual({ situacao: 'indisponivel', motivo: 'vigencia-santander-nao-confirmada' })
  })
  it('promoção incompleta: cobertura parcial', () => {
    expect(situacaoDasDespesas({ ...base, integridadeCompleta: false })).toEqual({ situacao: 'cobertura-parcial', motivo: 'processamento-pendente' })
  })
  it('falha ao ler decisão C6 com outras fontes nos totais: cobertura parcial', () => {
    expect(situacaoDasDespesas({ ...base, c6Incerto: true })).toEqual({ situacao: 'cobertura-parcial', motivo: 'competencia-c6-nao-confirmada' })
  })
  it('falha ao ler decisão C6 sem nada seguro nos totais: indisponível — nunca R$ 0,00', () => {
    expect(situacaoDasDespesas({ ...base, c6Incerto: true, movimentacoesNosTotais: 0 })).toEqual({ situacao: 'indisponivel', motivo: 'competencia-c6-nao-confirmada' })
  })
})
