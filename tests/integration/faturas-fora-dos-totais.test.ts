import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { listarDocumentosOrganizados } from '../../app/application/documentos-historico.js'
import { listarFaturasForaDosTotais } from '../../app/persistence/repositorio-documentos.js'
import { construirItauFaturaPdfSintetico } from '../unit/ingestion/itau-fatura/pdf-sintetico.js'

/**
 * Fatura Santander cujo total NÃO confere com o próprio resumo: o documento fica guardado, nenhum lançamento vira proposta/fato, e o histórico
 * persistido sinaliza "fora dos totais" (sobrevive ao reinício porque vem do registro extraído, nunca recalculado). Fatura que confere não é sinalizada.
 */
function fatura(totalDespesas: string, semTotalDeCreditos = false): Uint8Array {
  // Sem um dos quatro totais do resumo impresso, a fatura não pode ser conferida (reconciliação "indisponível").
  const resumo = [
    { x: 10, y: 540, texto: 'Resumo da Fatura' },
    { x: 10, y: 520, texto: 'Total Despesas/Debitos no Brasil' }, { x: 205, y: 520, texto: totalDespesas },
    { x: 10, y: 500, texto: 'Total Despesas/Debitos no Exterior' }, { x: 205, y: 500, texto: '0,00' },
    { x: 10, y: 480, texto: 'Total de pagamentos' }, { x: 205, y: 480, texto: '100,00' },
    ...(semTotalDeCreditos ? [] : [{ x: 10, y: 460, texto: 'Total de creditos' }, { x: 205, y: 460, texto: '0,00' }])
  ]
  return new Uint8Array(construirItauFaturaPdfSintetico([
    { x: 10, y: 760, texto: 'Santander' },
    { x: 10, y: 740, texto: 'Ola, PESSOA TESTE! Esta e a fatura do seu cartao' },
    { x: 10, y: 720, texto: 'UNIQUE VISA contendo compras e pagamentos realizados' },
    { x: 10, y: 690, texto: 'Detalhamento da Fatura' },
    { x: 10, y: 670, texto: 'Pagamento e Demais Creditos' },
    { x: 10, y: 650, texto: 'Compra Data Descricao Parcela R$ US$' },
    { x: 33, y: 630, texto: '05/03 PAGAMENTO DE FATURA-INTERNET' }, { x: 205, y: 630, texto: '-100,00' },
    { x: 10, y: 610, texto: 'Despesas' },
    { x: 10, y: 590, texto: 'Compra Data Descricao Parcela R$ US$' },
    { x: 33, y: 570, texto: '06/03 COMPRA TESTE' }, { x: 205, y: 570, texto: '100,00' },
    ...resumo
  ]))
}

let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-fatura-fora-totais-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
})

describe('histórico de documentos — fatura fora dos totais', () => {
  it('divergente: guardada, sem proposta nem fato, sinalizada no histórico; que confere: sem sinal', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db)
    const divergente = await processar(fatura('999,00'), 'divergente.pdf')
    const confere = await processar(fatura('100,00'), 'confere.pdf')
    expect(divergente.reconhecido && divergente.modelo === 'fatura-santander' && divergente.reconciliacao).toBe('divergente')
    expect(confere.reconhecido && confere.modelo === 'fatura-santander' && confere.reconciliacao).toBe('exata')
    if (!divergente.reconhecido || divergente.modelo !== 'fatura-santander' || !confere.reconhecido || confere.modelo !== 'fatura-santander') return

    // Só a fatura que confere gerou proposta e fato; a divergente ficou como evidência.
    expect(opened.sqlite.prepare('SELECT COUNT(*) n FROM item_proposto').pluck().get()).toBe(1)
    expect(opened.sqlite.prepare('SELECT COUNT(*) n FROM entidade_definitiva').pluck().get()).toBe(1)

    const fora = await listarFaturasForaDosTotais(opened.db)
    expect([...fora.entries()]).toEqual([[divergente.documentoFisicoId!, 'nao-confere-com-resumo']])

    const historico = await listarDocumentosOrganizados(opened.db)
    const porNome = new Map(historico.map((d) => [d.nomeArquivoOriginal, d]))
    expect(porNome.get('divergente.pdf')?.foraDosTotais).toEqual({ motivo: 'nao-confere-com-resumo', revisaoDisponivel: true }) // a fatura retida tem revisão humana disponível
    expect(porNome.get('confere.pdf')?.foraDosTotais).toBeUndefined()
  })

  it('sem resumo legível na fatura: nada a comparar, então os lançamentos lidos entram e o documento não fica fora dos totais', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db)
    const semResumo = await processar(fatura('100,00', true), 'sem-resumo.pdf')
    expect(semResumo.reconhecido && semResumo.modelo === 'fatura-santander' && semResumo.reconciliacao).toBe('indisponivel')
    const historico = await listarDocumentosOrganizados(opened.db)
    expect(historico.find((d) => d.nomeArquivoOriginal === 'sem-resumo.pdf')?.foraDosTotais).toBeUndefined()
    expect(opened.sqlite.prepare('SELECT COUNT(*) n FROM entidade_definitiva').pluck().get()).toBe(1) // COMPRA TESTE; o pagamento nunca vira proposta
    expect((semResumo as { diferencaDespesasCentavos?: number | null }).diferencaDespesasCentavos).toBeNull() // sem resumo não há diferença a informar
  })

  it('a leitura é estável: relê o mesmo resultado a cada chamada (nada é recalculado nem gravado)', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db)
    await processar(fatura('999,00'), 'divergente.pdf')
    const antes = JSON.stringify(await listarDocumentosOrganizados(opened.db))
    const registros = opened.sqlite.prepare('SELECT COUNT(*) n FROM registro_extraido').pluck().get()
    expect(JSON.stringify(await listarDocumentosOrganizados(opened.db))).toBe(antes)
    expect(opened.sqlite.prepare('SELECT COUNT(*) n FROM registro_extraido').pluck().get()).toBe(registros)
  })
})
