import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { chaveDoFato } from '../../app/domain/equivalencia-fatos.js'
import { construirItauFaturaPdfSintetico } from '../unit/ingestion/itau-fatura/pdf-sintetico.js'

/**
 * Por que a associação de cartão da fatura Santander NÃO foi alterada (investigação de identidade, banco descartável).
 *
 * `cartaoObservado` faz parte do payload do item proposto e, portanto, da IDENTIDADE FINANCEIRA do fato (`chaveDoFato`, equivalência por
 * multiconjunto — `app/domain/equivalencia-fatos.ts`). Documentos já importados guardam o cartão atribuído pela regra antiga ("último cabeçalho da
 * mesma coluna"). Se a regra mudasse, a reapresentação de uma fatura já importada, em arquivo de bytes diferentes, deixaria de ser reconhecida como
 * o mesmo conjunto de fatos e DUPLICARIA propostas/fatos — sem migração lógica comprovadamente segura, a associação fica como está.
 * Estes testes fixam esse comportamento: são a prova do risco, não uma funcionalidade.
 */
function fatura(cartao: string, extra = ''): Uint8Array {
  return new Uint8Array(construirItauFaturaPdfSintetico([
    { x: 10, y: 760, texto: 'Santander' },
    { x: 10, y: 740, texto: 'Ola, PESSOA TESTE! Esta e a fatura do seu cartao' },
    { x: 10, y: 720, texto: 'UNIQUE VISA contendo compras e pagamentos realizados' },
    { x: 10, y: 690, texto: 'Detalhamento da Fatura' },
    { x: 10, y: 680, texto: `PESSOA TESTE - ${cartao}` },
    { x: 10, y: 670, texto: 'Pagamento e Demais Creditos' },
    { x: 10, y: 650, texto: 'Compra Data Descricao Parcela R$ US$' },
    { x: 33, y: 630, texto: '05/03 PAGAMENTO DE FATURA-INTERNET' }, { x: 205, y: 630, texto: '-100,00' },
    { x: 10, y: 610, texto: 'Despesas' },
    { x: 10, y: 590, texto: 'Compra Data Descricao Parcela R$ US$' },
    { x: 33, y: 570, texto: '06/03 COMPRA TESTE' }, { x: 205, y: 570, texto: '100,00' },
    { x: 10, y: 540, texto: 'Resumo da Fatura' },
    { x: 10, y: 520, texto: 'Total Despesas/Debitos no Brasil' }, { x: 205, y: 520, texto: '100,00' },
    { x: 10, y: 500, texto: 'Total Despesas/Debitos no Exterior' }, { x: 205, y: 500, texto: '0,00' },
    { x: 10, y: 480, texto: 'Total de pagamentos' }, { x: 205, y: 480, texto: '100,00' },
    { x: 10, y: 460, texto: 'Total de creditos' }, { x: 205, y: 460, texto: '0,00' },
    ...(extra ? [{ x: 10, y: 440, texto: extra }] : [])
  ]))
}

describe('chave financeira', () => {
  it('o cartão observado participa da chave do fato: só ele muda e a chave muda', () => {
    const base = { natureza: 'compra', cartaoObservado: '5228 XXXX XXXX 6101', dataOriginal: '06/03', descricao: 'COMPRA TESTE', valorReais: 100 }
    expect(chaveDoFato(base)).toBe(chaveDoFato({ ...base }))
    expect(chaveDoFato({ ...base, cartaoObservado: '5228 XXXX XXXX 9999' })).not.toBe(chaveDoFato(base))
  })
})

describe('identidade financeira da fatura Santander e o cartão observado', () => {
  let tempDir: string
  let opened: OpenedDatabase
  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-identidade-cartao-'))
    opened = openDatabase(path.join(tempDir, 'aureon.db'))
  })
  afterEach(async () => {
    await closeDatabase(opened)
    if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
  })
  
  const propostas = () => opened.sqlite.prepare('SELECT COUNT(*) n FROM item_proposto').pluck().get() as number

  it('controle: o MESMO conteúdo em arquivo de bytes diferentes é reconhecido como o mesmo conjunto de fatos — nada duplica', async () => {
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(fatura('5228 XXXX XXXX 6101'), 'original.pdf')
    expect(propostas()).toBe(1)
    await processar(fatura('5228 XXXX XXXX 6101', 'rodape irrelevante'), 'reexportada.pdf')
    expect(propostas()).toBe(1)
  })

  it('mudar a associação de cartão faz a reapresentação da fatura já importada NÃO ser reconhecida: duplicaria o fato — por isso a associação não foi alterada', async () => {
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(fatura('5228 XXXX XXXX 6101'), 'estado-anterior.pdf')
    expect(propostas()).toBe(1)
    await processar(fatura('5228 XXXX XXXX 9999'), 'mesma-fatura-outro-cartao.pdf')
    expect(propostas()).toBe(2) // mesmo fato financeiro, identidade diferente → duplicação
  })
})
