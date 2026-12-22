import { describe, expect, it } from 'vitest'
import { avaliarIntegridadeImportacao, comIntegridade } from '../../../app/application/integridade-importacao.js'
import { comProgresso, informarProgresso, limitarTaxa } from '../../../app/application/progresso-importacao.js'
import type { ProcessarArquivoResult } from '../../../app/application/ipc-contract.js'

const conta = (over: Record<string, unknown> = {}): ProcessarArquivoResult => ({ reconhecido: true, modelo: 'capacidade-unica', origem: 'conta', formato: 'F', movimentacoesPreparadas: 10, reaproveitado: false, ...over }) as ProcessarArquivoResult

describe('integridade da importação (3.2)', () => {
  it('não reconhecido → rejeitado; nunca parece sucesso', () => {
    expect(avaliarIntegridadeImportacao({ reconhecido: false, mensagem: 'x' })).toMatchObject({ nivel: 'rejeitado' })
  })

  it('capacidade única: integral, parcial (promoção incompleta) e zero movimentações exigindo conferência', () => {
    expect(avaliarIntegridadeImportacao(conta())).toMatchObject({ nivel: 'integral' })
    expect(avaliarIntegridadeImportacao(conta({ movimentacoesPromovidas: 10 }))).toMatchObject({ nivel: 'integral' })
    expect(avaliarIntegridadeImportacao(conta({ movimentacoesPromovidas: 7 }))).toMatchObject({ nivel: 'parcial', mensagem: expect.stringContaining('3 ainda aguardam') })
    expect(avaliarIntegridadeImportacao(conta({ movimentacoesPreparadas: 0 }))).toMatchObject({ nivel: 'exige-conferencia' })
  })

  it('Extrato com saldo diário que não fecha é importado (integral) e a mensagem informa os dias e a opção manual', () => {
    expect(avaliarIntegridadeImportacao(conta({ diasComSaldoDivergente: 2 }))).toMatchObject({ nivel: 'integral', mensagem: expect.stringContaining('não fecha em 2 dias') })
    expect(avaliarIntegridadeImportacao(conta({ diasComSaldoDivergente: 1 }))?.mensagem).toMatch(/adicionar a movimentação manualmente/)
    expect(avaliarIntegridadeImportacao(conta({ diasComSaldoDivergente: 0 }))?.mensagem).toMatch(/integralmente/)
  })

  it('falha de promoção vira parcial, com a orientação de reenviar sem duplicar — mesmo com tudo "preparado"', () => {
    const r = avaliarIntegridadeImportacao(conta({ promocaoFalhou: true }))
    expect(r).toMatchObject({ nivel: 'parcial' })
    expect(r?.mensagem).toMatch(/não duplica/)
  })

  it('contagem de linhas medida pelo leitor é repassada, sem estimativa', () => {
    const linhas = { lidas: 12, aproveitadas: 10, ignoradas: 2, rejeitadas: 0 }
    expect(avaliarIntegridadeImportacao(conta({ contagemLinhas: linhas }))?.linhas).toEqual(linhas)
    expect(avaliarIntegridadeImportacao(conta())?.linhas).toBeUndefined()
  })

  it('multi-capacidade: integral, parcial (alguma falhou) e rejeitado (todas falharam)', () => {
    const ok = { capacidade: 'posicao', sucesso: true, quantidadePreparada: 3, reaproveitado: false }
    const falha = { capacidade: 'receita', sucesso: false, mensagem: 'm', reaproveitado: false }
    const m = (capacidades: unknown[]) => ({ reconhecido: true, modelo: 'multi-capacidade', formato: 'F', capacidades }) as ProcessarArquivoResult
    expect(avaliarIntegridadeImportacao(m([ok, ok]))).toMatchObject({ nivel: 'integral' })
    expect(avaliarIntegridadeImportacao(m([ok, falha]))).toMatchObject({ nivel: 'parcial' })
    expect(avaliarIntegridadeImportacao(m([falha, falha]))).toMatchObject({ nivel: 'rejeitado' })
    expect(avaliarIntegridadeImportacao(m([]))).toMatchObject({ nivel: 'rejeitado' })
  })

  it('fatura Santander retida ou divergente exige conferência; exata é integral', () => {
    const s = (over: Record<string, unknown>) => ({ reconhecido: true, modelo: 'fatura-santander', formato: 'F', reconciliacao: 'exata', lancamentosRetidosPorDivergencia: 0, reaproveitado: false, ...over }) as ProcessarArquivoResult
    expect(avaliarIntegridadeImportacao(s({}))).toMatchObject({ nivel: 'integral' })
    expect(avaliarIntegridadeImportacao(s({ reconciliacao: 'divergente', lancamentosRetidosPorDivergencia: 4 }))).toMatchObject({ nivel: 'exige-conferencia', mensagem: expect.stringContaining('4 lançamentos aguardam') })
    expect(avaliarIntegridadeImportacao(s({ retidaPorPossivelReapresentacao: true }))).toMatchObject({ nivel: 'exige-conferencia' })
  })

  it('Fatura divergente com todas as linhas importadas é integral — a diferença com o resumo impresso é só informativa', () => {
    const s = (over: Record<string, unknown>) => ({ reconhecido: true, modelo: 'fatura-santander', formato: 'F', reconciliacao: 'divergente', lancamentosRetidosPorDivergencia: 0, reaproveitado: false, ...over }) as ProcessarArquivoResult
    expect(avaliarIntegridadeImportacao(s({ diferencaDespesasCentavos: 17_210 }))).toMatchObject({ nivel: 'integral', mensagem: expect.stringContaining('R$ 172,10 abaixo do total impresso') })
    expect(avaliarIntegridadeImportacao(s({ lancamentosRetidosPorDivergencia: 2, diferencaDespesasCentavos: 17_210 }))).toMatchObject({ nivel: 'exige-conferencia', mensagem: expect.stringContaining('R$ 172,10 abaixo') })
  })

  it('OCR em andamento não tem desfecho; OCR com pendências exige conferência', () => {
    const o = (over: Record<string, unknown>) => ({ reconhecido: true, modelo: 'ocr-assistido', formato: 'F', documentoFisicoId: 'd', jobId: 'j', reaproveitado: false, ...over }) as ProcessarArquivoResult
    expect(avaliarIntegridadeImportacao(o({ estado: 'processando' }))).toBeUndefined()
    expect(avaliarIntegridadeImportacao(o({ estado: 'aguardando-revisao', resumo: { pendentes: 3 } }))).toMatchObject({ nivel: 'exige-conferencia' })
  })

  it('comIntegridade só acrescenta o campo e não altera o resto', () => {
    const base = conta()
    expect(comIntegridade(base)).toEqual({ ...base, integridade: expect.objectContaining({ nivel: 'integral' }) })
  })
})

describe('progresso real (3.4)', () => {
  it('sem contexto é no-op; com contexto cada fluxo recebe só os seus eventos, mesmo intercalados', async () => {
    informarProgresso('leitura') // não lança
    const a: string[] = []
    const b: string[] = []
    const tarefa = (log: string[], etapas: Array<'leitura' | 'ocr'>) =>
      comProgresso((etapa, atual, total) => log.push(`${etapa}:${atual ?? '-'}/${total ?? '-'}`), async () => {
        for (const e of etapas) {
          await new Promise((r) => setTimeout(r, 1))
          informarProgresso(e, e === 'ocr' ? 1 : undefined, e === 'ocr' ? 2 : undefined)
        }
      })
    await Promise.all([tarefa(a, ['leitura', 'ocr']), tarefa(b, ['ocr'])])
    expect(a).toEqual(['leitura:-/-', 'ocr:1/2'])
    expect(b).toEqual(['ocr:1/2'])
  })

  it('um erro no emissor nunca derruba o processamento', async () => {
    await expect(comProgresso(() => { throw new Error('x') }, async () => { informarProgresso('leitura'); return 7 })).resolves.toBe(7)
  })

  it('limitarTaxa: mudança de etapa e último passo passam; o resto respeita o intervalo', () => {
    let t = 0
    const vistos: string[] = []
    const emissor = limitarTaxa((e, a, tot) => vistos.push(`${e}:${a ?? '-'}/${tot ?? '-'}`), 100, () => t)
    emissor('leitura'); t += 10
    emissor('ocr', 0, 4); t += 10 // mudou de etapa: passa
    emissor('ocr', 1, 4); t += 10 // dentro do intervalo: descartado
    emissor('ocr', 2, 4); t += 200 // descartado
    emissor('ocr', 3, 4); t += 10 // depois do intervalo: passa
    emissor('ocr', 4, 4) // último passo: sempre passa
    expect(vistos).toEqual(['leitura:-/-', 'ocr:0/4', 'ocr:3/4', 'ocr:4/4'])
  })
})
