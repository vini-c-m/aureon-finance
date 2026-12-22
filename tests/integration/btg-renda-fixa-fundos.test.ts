import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { listarPosicoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { construirBtgSintetico, type LinhaFundoSintetica, type LinhaRendaFixaSintetica } from '../unit/ingestion/btg/fixtures.js'

/**
 * Fase 3 — BTG Renda Fixa + Fundos: fatia vertical completa (extração →
 * domínio → persistência/promoção → consulta), sintética (assinatura
 * estrutural real, sem dado real). Cobertura contra o corpus real fica em
 * `tests/golden/btg-renda-fixa-fundos.test.ts`.
 */

const DEBENTURE: LinhaRendaFixaSintetica = {
  classeAtivo: 'Debênture',
  emissor: 'EMISSOR TESTE S.A',
  ativo: 'DEB-TEST01',
  emissao: new Date(Date.UTC(2023, 4, 14)),
  vencimento: new Date(Date.UTC(2043, 4, 14)),
  liquidez: 'Não',
  diasCarenciaLiquidez: '-',
  dataInicialLiquidez: '-',
  taxa: 'IPCA + 8,20%',
  quantidade: 20,
  preco: 1316.63,
  saldoBruto: 26332.6
}

const LCA: LinhaRendaFixaSintetica = {
  classeAtivo: 'LCA',
  emissor: 'BANCO TESTE S A',
  ativo: 'LCA-TEST02',
  emissao: new Date(Date.UTC(2026, 2, 1)),
  vencimento: new Date(Date.UTC(2027, 2, 1)),
  liquidez: 'Não',
  diasCarenciaLiquidez: '-',
  dataInicialLiquidez: '-',
  taxa: '90,00% do CDI',
  quantidade: 20,
  preco: 1010.41,
  saldoBruto: 20208.17
}

const FUNDO_A: LinhaFundoSintetica = {
  nomeAtivo: 'FUNDO A - Classe CNPJ: 11.111.111/0001-11',
  dataReferencia: new Date(Date.UTC(2026, 2, 30)),
  saldoLiquidoAnterior: 1023.44,
  quantidadeCotas: 100,
  cotacaoAtual: 10.2907589,
  saldoBruto: 1029.08,
  provisaoIr: 3.65,
  provisaoIof: '-',
  saldoLiquido: 1025.43,
  variacaoNominal: 1.99
}

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-btg-rf-fundos-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('BTG Renda Fixa + Fundos (Fase 3) — fatia vertical: extração → promoção → consulta', () => {
  it('posições de Renda Fixa (Debênture + LCA) são confirmadas com classe, código e saldo corretos, nunca misturadas com Ações', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirReceita: false,
      incluirRendaFixa: true,
      linhasRendaFixa: [DEBENTURE, LCA]
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)

    const posicoes = await listarPosicoesConfirmadas(opened.db)
    expect(posicoes).toHaveLength(3) // 1 Ação + 2 Renda Fixa

    const debenture = posicoes.find((p) => p.codigoAtivo === 'DEB-TEST01')!
    expect(debenture.ativo).toBe('EMISSOR TESTE S.A')
    expect(debenture.classeAtivo).toBe('Debênture')
    expect(debenture.saldoBruto).toBe('26332.60')
    expect(debenture.quantidade).toBe(20)
    expect(debenture.dataPosicao).toBeNull() // sem evidência de data de posição (emissão/vencimento são datas do instrumento)

    const lca = posicoes.find((p) => p.codigoAtivo === 'LCA-TEST02')!
    expect(lca.classeAtivo).toBe('LCA')
    expect(lca.saldoBruto).toBe('20208.17')

    const acao = posicoes.find((p) => p.codigoAtivo === 'AAAA3')!
    expect(acao.classeAtivo).toBe('Ações') // A classe vem do banner do bloco (evidência estrutural) e nunca se mistura com Renda Fixa
  })

  it('posição de Fundos é confirmada com data-base real (Data Referência) — mesma semântica de dataPosicao da XP', async () => {
    const bytes = await construirBtgSintetico({ incluirPosicao: false, incluirReceita: false, incluirFundos: true, linhasFundos: [FUNDO_A] })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)

    const posicoes = await listarPosicoesConfirmadas(opened.db)
    expect(posicoes).toHaveLength(1)
    expect(posicoes[0]?.ativo).toBe(FUNDO_A.nomeAtivo)
    expect(posicoes[0]?.codigoAtivo).toBeNull() // sem código/ticker evidenciado neste formato
    expect(posicoes[0]?.quantidade).toBe(100) // quantidade de cotas
    expect(posicoes[0]?.saldoBruto).toBe('1029.08')
    expect(posicoes[0]?.dataPosicao).toBe('2026-03-30')
    // Cotação de alta precisão nunca é forçada em precoFechamento (string de 2 casas) — fica só no payload.
    expect(posicoes[0]?.precoFechamento).toBeNull()
  })

  it('Periodo consultável (Fase 1): Fundos filtra por mês via Data Referência; Renda Fixa nunca aparece filtrado por mês (sem evidência de posição)', async () => {
    const bytes = await construirBtgSintetico({
      incluirPosicao: false,
      incluirReceita: false,
      incluirRendaFixa: true,
      linhasRendaFixa: [DEBENTURE],
      incluirFundos: true,
      linhasFundos: [FUNDO_A]
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)

    const marco = await listarPosicoesConfirmadas(opened.db, { ano: 2026, mes: 3 })
    expect(marco).toHaveLength(1)
    expect(marco[0]?.ativo).toBe(FUNDO_A.nomeAtivo)

    const semFiltro = await listarPosicoesConfirmadas(opened.db)
    expect(semFiltro).toHaveLength(2) // Renda Fixa continua visível sem filtro de mês — ausência de período não é ausência de dado
  })

  it('reimportação do mesmo documento não duplica nenhuma das quatro capacidades', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirRendaFixa: true,
      linhasRendaFixa: [DEBENTURE],
      incluirFundos: true,
      linhasFundos: [FUNDO_A]
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)
    await processar(bytes) // reimportação

    const posicoes = await listarPosicoesConfirmadas(opened.db)
    expect(posicoes).toHaveLength(3) // 1 Ação + 1 Renda Fixa + 1 Fundo — nunca duplicado pela reimportação
  })
})
