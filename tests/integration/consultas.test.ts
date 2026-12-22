import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { obterResumoPendencias } from '../../app/application/avaliar-pendencias.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { aplicarDecisao, buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { listarPosicoesConfirmadas, listarReceitasConfirmadas, listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { construirBtgSintetico } from '../unit/ingestion/btg/fixtures.js'
import { construirBancoASintetico, LINHA_MOVIMENTO_1, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-consultas-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
    }
  }
})

describe('consultas de Movimentações/Patrimônio — só entidade definitiva confirmada', () => {
  it('item apenas proposto (nunca confirmado) não aparece em Movimentações', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)

    const movimentacoes = await listarTransacoesConfirmadas(opened.db)
    expect(movimentacoes).toHaveLength(0)
  })

  it('provento sem data ("a receber") não aparece como receita; com a data informada antes (legado) e confirmado, aparece', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'A', qtde: 1, precoFechamento: 1, precoMedio: 1, saldoBruto: 1 }],
      linhasTransito: [{ data: 'N/D', descricao: 'DIVIDENDOS - A', valor: 5 }]
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)

    // receita ainda pendente: não aparece
    expect(await listarReceitasConfirmadas(opened.db)).toHaveLength(0)
    expect(await listarPosicoesConfirmadas(opened.db)).toHaveLength(0) // posição pronta mas ainda NÃO confirmada

    const resumo = await obterResumoPendencias(opened.db)
    const posicaoId = resumo.itensProntos[0]!.itemPropostoId
    const receitaId = (await buscarItensPropostos(opened.db)).find((i) => i.tipo === 'receita-btg')!.itemPropostoId

    await confirmarItem(opened.db, posicaoId)
    const posicoes = await listarPosicoesConfirmadas(opened.db)
    expect(posicoes).toHaveLength(1)
    expect(posicoes[0]!.codigoAtivo).toBe('AAAA3')

    // receita: ainda pendente, tentar confirmar direto é bloqueado, nunca aparece
    expect((await confirmarItem(opened.db, receitaId)).confirmado).toBe(false)
    expect(await listarReceitasConfirmadas(opened.db)).toHaveLength(0)

await aplicarDecisao(opened.db, { tipo: 'btg-receita-data-liquidacao-ausente', chaveSemantica: null, itensPropostoIds: [receitaId], resposta: { dataLiquidacao: '2026-03-10' } })
    await confirmarItem(opened.db, receitaId)
    const receitas = await listarReceitasConfirmadas(opened.db)
    expect(receitas).toHaveLength(1)
    expect(receitas[0]!.tipoProvento).toBe('Dividendo')

    // Separação semântica: posição nunca aparece nas receitas, nem vice-versa.
    expect(await listarPosicoesConfirmadas(opened.db)).toHaveLength(1)
    expect(await listarReceitasConfirmadas(opened.db)).toHaveLength(1)
  })

  it('confirmação repetida e reimportação do mesmo documento não duplicam a listagem', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const itemId = (await buscarItensPropostos(opened.db))[0]!.itemPropostoId

    await confirmarItem(opened.db, itemId)
    await confirmarItem(opened.db, itemId) // repetida
    await processar(bytes) // reimportação dos mesmos bytes

    const movimentacoes = await listarTransacoesConfirmadas(opened.db)
    expect(movimentacoes).toHaveLength(1)
    expect(movimentacoes[0]!.valor).toMatch(/^-?\d+\.\d{2}$/)
  })

  it('valor monetário sai como string decimal exata, nunca number fracionário no contrato', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const itemId = (await buscarItensPropostos(opened.db))[0]!.itemPropostoId
    await confirmarItem(opened.db, itemId)

    const [movimentacao] = await listarTransacoesConfirmadas(opened.db)
    expect(typeof movimentacao!.valor).toBe('string')
  })

  it('close/reopen: transação confirmada continua aparecendo na consulta após reabrir o banco', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1])
    const dbPath = path.join(tempDir, 'closereopen.db')
    await closeDatabase(opened)
    opened = openDatabase(dbPath)

    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const itemId = (await buscarItensPropostos(opened.db))[0]!.itemPropostoId
    await confirmarItem(opened.db, itemId)
    await closeDatabase(opened)

    opened = openDatabase(dbPath)
    const movimentacoes = await listarTransacoesConfirmadas(opened.db)
    expect(movimentacoes).toHaveLength(1)
  })
})
