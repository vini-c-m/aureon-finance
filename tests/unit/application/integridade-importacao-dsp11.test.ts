import { describe, expect, it } from 'vitest'
import { avaliarIntegridadeImportacao } from '../../../app/application/integridade-importacao.js'
import type { ProcessarArquivoResult } from '../../../app/application/ipc-contract.js'

/** Linha que já está nos totais não é "processamento pendente"; linha retida depende de decisão; só o resto está realmente pendente. */
const r = (extra: Record<string, unknown>) =>
  ({ reconhecido: true, modelo: 'capacidade-unica', origem: 'extrato', formato: 'Extrato', movimentacoesPreparadas: 10, reaproveitado: false, ...extra }) as unknown as ProcessarArquivoResult

describe('Destino das linhas não promovidas', () => {
  it('extrato estendido: as repetidas já estão nos totais e o documento é integral', () => {
    const i = avaliarIntegridadeImportacao(r({ movimentacoesPromovidas: 3, movimentacoesJaNosTotais: 7 }))
    expect(i).toMatchObject({ nivel: 'integral', mensagem: expect.stringContaining('7 já estavam nos totais') })
    expect(i?.mensagem).not.toContain('processamento')
  })

  it('linha retida pede decisão e nunca aparece como integral', () => {
    expect(avaliarIntegridadeImportacao(r({ movimentacoesPromovidas: 3, movimentacoesJaNosTotais: 5, movimentacoesAguardandoDecisao: 2 }))).toMatchObject({ nivel: 'exige-conferencia', mensagem: expect.stringContaining('2 movimentações aguardam a sua decisão') })
  })

  it('promoção interrompida continua parcial, contando só o que realmente falta', () => {
    expect(avaliarIntegridadeImportacao(r({ movimentacoesPromovidas: 3, movimentacoesJaNosTotais: 5 }))).toMatchObject({ nivel: 'parcial', mensagem: expect.stringContaining('2 ainda aguardam') })
  })
})
