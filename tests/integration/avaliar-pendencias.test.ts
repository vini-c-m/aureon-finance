import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, checkForeignKeys, checkIntegrity, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { obterResumoPendencias, aplicarDecisaoEReavaliar } from '../../app/application/avaliar-pendencias.js'
import { aplicarDecisao, buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { listarProventosAReceber } from '../../app/persistence/repositorio-proventos-a-receber.js'
import { construirBtgSintetico } from '../unit/ingestion/btg/fixtures.js'

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-avaliacao-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      // No Windows, o handle nativo do SQLite às vezes só é liberado pelo SO um instante
      // depois do close() acima (mesmo padrão de tests/integration/database.test.ts) —
      // limpeza é conveniência, não parte do que este teste verifica.
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
    }
  }
})

describe('motor de avaliação — persistência real F2-A + F2-B (SQLite disposable)', () => {
  it('proposta pronta (BTG posição) e provento sem data ("a receber") coexistem: nenhuma decisão humana é pedida', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'A', qtde: 1, precoFechamento: 1, precoMedio: 1, saldoBruto: 1 }],
      linhasTransito: [{ data: 'N/D', descricao: 'DIVIDENDOS - A', valor: 5 }]
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    const resultado = await processar(bytes)
    expect(resultado.reconhecido).toBe(true)

    const resumo = await obterResumoPendencias(opened.db)
    expect(resumo.prontas).toBe(1) // a posição (a receita sem data não é "pronta" nem decisão)
    expect(resumo.necessitaDecisao).toBe(0)
    expect(resumo.grupos).toHaveLength(0)
    const aReceber = await listarProventosAReceber(opened.db)
    expect(aReceber).toHaveLength(1)
    expect(aReceber[0]).toMatchObject({ descricao: 'DIVIDENDOS - A', valor: 5, titular: null })
  })

  it('decisão legada (data informada por uma pessoa antes da regra "a receber") continua valendo: o item passa a pronto; sem grupo pendente a aplicação nova é recusada', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [],
      linhasTransito: [{ data: 'N/D', descricao: 'DIVIDENDOS - A', valor: 5 }]
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)

    const antes = await obterResumoPendencias(opened.db)
    expect(antes.necessitaDecisao).toBe(0)
    expect(antes.prontas).toBe(0)
    const itemId = (await buscarItensPropostos(opened.db))[0]!.itemPropostoId

    // sem decisão pendente, a aplicação pela fila é recusada (nada é persistido)
    const recusada = await aplicarDecisaoEReavaliar(opened.db, {
      tipo: 'btg-receita-data-liquidacao-ausente',
      itensPropostoIds: [itemId],
      resposta: { dataLiquidacao: '2026-03-10' }
    })
    expect(recusada.aplicado).toBe(false)
    expect(opened.sqlite.prepare('SELECT COUNT(*) as n FROM decisao_humana').get()).toEqual({ n: 0 })

    // decisão já gravada (histórico do usuário): preservada e respeitada
    const legada = await aplicarDecisao(opened.db, { tipo: 'btg-receita-data-liquidacao-ausente', chaveSemantica: null, itensPropostoIds: [itemId], resposta: { dataLiquidacao: '2026-03-10' } })
    expect(legada.reaproveitado).toBe(false)

    const depois = await obterResumoPendencias(opened.db)
    expect(depois.necessitaDecisao).toBe(0)
    expect(depois.prontas).toBe(1)
  })

  it('idempotência: aplicar a mesma decisão de novo para o mesmo item não duplica linhas nem lança erro', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [],
      linhasTransito: [{ data: 'N/D', descricao: 'DIVIDENDOS - A', valor: 5 }]
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)

    const itens = await buscarItensPropostos(opened.db)
    const itemId = itens[0]!.itemPropostoId

    const primeira = await aplicarDecisao(opened.db, {
      tipo: 'btg-receita-data-liquidacao-ausente',
      chaveSemantica: null,
      itensPropostoIds: [itemId],
      resposta: { dataLiquidacao: '2026-03-10' }
    })
    const segunda = await aplicarDecisao(opened.db, {
      tipo: 'btg-receita-data-liquidacao-ausente',
      chaveSemantica: null,
      itensPropostoIds: [itemId],
      resposta: { dataLiquidacao: '2026-03-10' }
    })
    expect(primeira.reaproveitado).toBe(false)
    expect(segunda.reaproveitado).toBe(true)
    expect(segunda.decisaoId).toBe(primeira.decisaoId)

    const linhas = opened.sqlite.prepare('SELECT COUNT(*) as n FROM decisao_item').get() as { n: number }
    expect(linhas.n).toBe(1)
    const decisoes = opened.sqlite.prepare('SELECT COUNT(*) as n FROM decisao_humana').get() as { n: number }
    expect(decisoes.n).toBe(1)
  })

  it('close/reopen: decisão aplicada e reavaliação continuam coerentes após reabrir o banco', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [],
      linhasTransito: [{ data: 'N/D', descricao: 'DIVIDENDOS - A', valor: 5 }]
    })
    const dbPath = path.join(tempDir, 'closereopen.db')
    await closeDatabase(opened) // fecha o banco do beforeEach — este teste controla seu próprio ciclo de abrir/fechar
    opened = openDatabase(dbPath)
    const processar1 = criarProcessadorComPersistencia(opened.db)
    await processar1(bytes)
    const itemId = (await buscarItensPropostos(opened.db))[0]!.itemPropostoId
    await aplicarDecisao(opened.db, { tipo: 'btg-receita-data-liquidacao-ausente', chaveSemantica: null, itensPropostoIds: [itemId], resposta: { dataLiquidacao: '2026-03-10' } })
    await closeDatabase(opened)

    opened = openDatabase(dbPath) // reabre o MESMO arquivo — afterEach fecha esta instância ao final
    const depois = await obterResumoPendencias(opened.db)
    expect(depois.necessitaDecisao).toBe(0)
    expect(depois.prontas).toBe(1)
  })

  it('atomicidade: aplicação com resposta inválida não persiste nada', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [],
      linhasTransito: [{ data: 'N/D', descricao: 'DIVIDENDOS - A', valor: 5 }]
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const itens = await buscarItensPropostos(opened.db)
    const itemId = itens[0]!.itemPropostoId

    await expect(
      aplicarDecisao(opened.db, {
        tipo: 'btg-receita-data-liquidacao-ausente',
        chaveSemantica: null,
        itensPropostoIds: [itemId],
        resposta: { dataLiquidacao: 'não-é-uma-data' }
      })
    ).rejects.toThrow()

    const linhas = opened.sqlite.prepare('SELECT COUNT(*) as n FROM decisao_humana').get() as { n: number }
    expect(linhas.n).toBe(0)
  })

  it('reavaliação rejeita quando o conjunto de itens não corresponde mais a um grupo pendente (nunca aplica parcialmente)', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [],
      linhasTransito: [{ data: 'N/D', descricao: 'DIVIDENDOS - A', valor: 5 }]
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)

    const resultado = await aplicarDecisaoEReavaliar(opened.db, {
      tipo: 'btg-receita-data-liquidacao-ausente',
      itensPropostoIds: [999999], // item inexistente
      resposta: { dataLiquidacao: '2026-03-10' }
    })
    expect(resultado.aplicado).toBe(false)
    expect(resultado.mensagem).toBeTruthy()
  })

  it('integrity_check e foreign_key_check permanecem saudáveis após avaliação e aplicação de decisão', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'A', qtde: 1, precoFechamento: 1, precoMedio: 1, saldoBruto: 1 }],
      linhasTransito: [{ data: 'N/D', descricao: 'DIVIDENDOS - A', valor: 5 }]
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const receita = (await buscarItensPropostos(opened.db)).find((i) => i.tipo === 'receita-btg')!
    await aplicarDecisao(opened.db, { tipo: 'btg-receita-data-liquidacao-ausente', chaveSemantica: null, itensPropostoIds: [receita.itemPropostoId], resposta: { dataLiquidacao: '2026-03-10' } })

    expect(checkIntegrity(opened.sqlite).ok).toBe(true)
    expect(checkForeignKeys(opened.sqlite).ok).toBe(true)
  })
})
