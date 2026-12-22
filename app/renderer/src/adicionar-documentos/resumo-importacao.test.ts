import { describe, expect, it } from 'vitest'
import type { ProcessarArquivoResult } from '../../../application/ipc-contract'
import type { DocumentoEmFila } from './importacao-store'
import { inteiramenteJaNaBase, resumirImportacao, totalDe } from './resumo-importacao'

/**
 * O resumo da importação nunca apresenta uma reapresentação como registro novo. Dados 100% sintéticos; a marca `reaproveitado` é a que o backend devolve
 * quando reconstrói o resultado a partir do que já está gravado (nada é escrito de novo).
 */
let n = 0
const linha = (resultado: ProcessarArquivoResult | undefined, estado: DocumentoEmFila['estado'] = resultado?.reconhecido ? 'concluido' : 'nao_processado'): DocumentoEmFila => ({
  chave: `k${n++}`, nomeArquivo: `arquivo-${n}.x`, estado, ...(resultado ? { resultado } : {})
})

const extrato = (reaproveitado: boolean, extra: Partial<Extract<ProcessarArquivoResult, { modelo: 'capacidade-unica' }>> = {}): ProcessarArquivoResult => ({
  reconhecido: true, modelo: 'capacidade-unica', origem: 'conta', formato: 'Extrato de conta corrente', movimentacoesPreparadas: 3, movimentacoesPromovidas: 3, reaproveitado, ...extra
})
const ativos = (reaproveitado: boolean): ProcessarArquivoResult => ({
  reconhecido: true, modelo: 'multi-capacidade', formato: 'Carteira de ativos', capacidades: [{ capacidade: 'posicao', sucesso: true, quantidadePreparada: 4, reaproveitado }]
})
const invalido: ProcessarArquivoResult = { reconhecido: false, mensagem: 'Este tipo de documento ainda não é suportado pelo Aureon.' }

describe('ResumirImportacao', () => {
  it('extrato sobreposto: separa novas, já contabilizadas e aguardando decisão', () => {
    const r = resumirImportacao([linha(extrato(false, { movimentacoesPreparadas: 10, movimentacoesPromovidas: 3, movimentacoesJaNosTotais: 5, movimentacoesAguardandoDecisao: 2 }))])
    expect([r.novos.movimentacoes, r.jaNaBase.movimentacoes, r.aguardando.movimentacoes]).toEqual([3, 5, 2])
  })

  it('importação inicial: tudo é novo; nada "já na base"', () => {
    const r = resumirImportacao([linha(extrato(false)), linha(ativos(false))])
    expect(r.arquivos).toEqual({ enviados: 2, novos: 2, jaNaBase: 0, recusados: 0, resolvidosDepois: 0, emAndamento: 0 })
    expect(r.novos.movimentacoes).toBe(3)
    expect(r.novos.posicoes).toBe(4)
    expect(totalDe(r.jaNaBase)).toBe(0)
  })

  it('reimportação idêntica (cenário do QA): os novos NÃO dobram; a segunda apresentação vai para "já na base"', () => {
    const r = resumirImportacao([linha(extrato(false)), linha(ativos(false)), linha(extrato(true)), linha(ativos(true))])
    expect(r.arquivos).toEqual({ enviados: 4, novos: 2, jaNaBase: 2, recusados: 0, resolvidosDepois: 0, emAndamento: 0 })
    expect(r.novos.movimentacoes).toBe(3) // antes: "Movimentações: 6"
    expect(r.novos.posicoes).toBe(4) // antes: "Posições: 8"
    expect(r.jaNaBase.movimentacoes).toBe(3)
    expect(r.jaNaBase.posicoes).toBe(4)
  })

  it('só reapresentações (ex.: depois de reiniciar): zero registros novos', () => {
    const r = resumirImportacao([linha(extrato(true)), linha(ativos(true))])
    expect(totalDe(r.novos)).toBe(0)
    expect(r.arquivos.novos).toBe(0)
    expect(r.arquivos.jaNaBase).toBe(2)
  })

  it('lote misto com inválido, pendente e em andamento: cada arquivo cai em exatamente um grupo', () => {
    const r = resumirImportacao([
      linha(extrato(false)), linha(extrato(true)), linha(invalido), linha(undefined, 'aguardando'), linha(undefined, 'identificando'),
      linha({ reconhecido: false, mensagem: 'x', exigeConfirmacaoOcr: { paginas: 2 } }, 'aguardando_ocr')
    ])
    expect(r.arquivos).toEqual({ enviados: 6, novos: 1, jaNaBase: 1, recusados: 1, resolvidosDepois: 0, emAndamento: 3 })
    expect(r.arquivos.novos + r.arquivos.jaNaBase + r.arquivos.recusados + r.arquivos.emAndamento).toBe(r.arquivos.enviados)
    expect(r.novos.movimentacoes).toBe(3)
  })

  it('arquivo novo com processamento pendente: conta só o que já entrou nos totais (promovidas), não o que foi extraído', () => {
    const r = resumirImportacao([linha(extrato(false, { movimentacoesPreparadas: 131, movimentacoesPromovidas: 5 }))])
    expect(r.novos.movimentacoes).toBe(5)
  })

  it('conta, cartão e fatura Itaú nunca se somam no mesmo total', () => {
    const r = resumirImportacao([
      linha(extrato(false)),
      linha(extrato(false, { origem: 'cartao', movimentacoesPreparadas: 51, movimentacoesPromovidas: 51 })),
      linha({ reconhecido: true, modelo: 'fatura-itau', formato: 'Fatura de cartão Itaú', lancamentosCorrentesPreparados: 84, parcelasFuturasIdentificadas: 39, portadoresIdentificados: 2, reaproveitado: false } as ProcessarArquivoResult)
    ])
    expect(r.novos).toMatchObject({ movimentacoes: 3, lancamentosFatura: 51, lancamentosFaturaItau: 84, parcelasFuturasItau: 39 })
  })

  it('documento com várias partes: cada parte tem a sua marca (a nova conta como nova; a repetida, como já na base); o arquivo é "novo"', () => {
    const parcial: ProcessarArquivoResult = {
      reconhecido: true, modelo: 'multi-capacidade', formato: 'Posição e receita BTG',
      capacidades: [
        { capacidade: 'posicao', sucesso: true, quantidadePreparada: 10, reaproveitado: true },
        { capacidade: 'receita', sucesso: true, quantidadePreparada: 2, reaproveitado: false },
        { capacidade: 'posicao-fundos', sucesso: false, mensagem: 'falhou', reaproveitado: false },
        { capacidade: 'conferencia-sumario', sucesso: true, quantidadePreparada: 7, reaproveitado: false } // só conferência: nunca entra em contagem
      ]
    }
    const r = resumirImportacao([linha(parcial)])
    expect(inteiramenteJaNaBase(parcial)).toBe(false)
    expect(r.arquivos.novos).toBe(1)
    expect(r.jaNaBase.posicoes).toBe(10)
    expect(r.novos.receitas).toBe(2)
    expect(totalDe(r.novos)).toBe(2)
  })

  it('lista vazia: nada a resumir', () => {
    const r = resumirImportacao([])
    expect(r.arquivos.enviados).toBe(0)
    expect(totalDe(r.novos) + totalDe(r.jaNaBase)).toBe(0)
  })
})
