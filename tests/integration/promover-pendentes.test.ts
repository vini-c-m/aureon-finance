import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { obterResumoPendencias } from '../../app/application/avaliar-pendencias.js'
import { aplicarDecisao, buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { promoverItensElegiveis } from '../../app/application/promover-pendentes.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { importarRegras } from '../../app/persistence/repositorio-regras.js'
import { obterClassificacao, corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { construirBtgSintetico } from '../unit/ingestion/btg/fixtures.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 *  Pós-F3-F: item estruturalmente válido sem decisão
 * pendente nunca fica esperando clique — `promoverItensElegiveis` é a
 * única mudança de workflow (revisada). Reaproveita inteiramente
 * `confirmarItemEReavaliar`, nunca reimplementa avaliação/promoção/
 * classificação.
 */

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-promover-pendentes-'))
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

function linhaBancoA(descricao: string) {
  return ['02/03/2026', descricao, 'Detalhe Teste', '12345', '-50,00', 'Saída'] as const
}

describe('promoverItensElegiveis — workflow de promoção automática (pós-F3-F)', () => {
  it('documento com vários itens estruturalmente válidos: promoção automática sem nenhum clique/confirmação manual', async () => {
    const bytes = await construirBancoASintetico([
      LINHA_SALDO_ANTERIOR,
      linhaBancoA('COMPRA UM'),
      linhaBancoA('COMPRA DOIS'),
      linhaBancoA('COMPRA TRES')
    ])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)

    const resultado = await promoverItensElegiveis(opened.db)
    expect(resultado).toEqual({ promovidos: 3, necessitaDecisao: 0 })

    const contagem = opened.sqlite.prepare('SELECT COUNT(*) as n FROM entidade_definitiva').get() as { n: number }
    expect(contagem.n).toBe(3)
  })

  it('C6 137 reconhecidas não gera 137 confirmações: uma única chamada promove todas as estruturalmente válidas', async () => {
    const linhas = Array.from({ length: 137 }, (_, i) => linhaBancoA(`LANCAMENTO ${i}`))
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ...linhas])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)

    const resultado = await promoverItensElegiveis(opened.db)
    expect(resultado).toEqual({ promovidos: 137, necessitaDecisao: 0 })
  })

  it('zero match de categorização: entidade existe normalmente, com "Sem categoria" (nunca bloqueia promoção)', async () => {
    await importarTaxonomia(opened.db, [{ categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])

    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, linhaBancoA('COMPRA MERCADO XYZ')])
    await criarProcessadorComPersistencia(opened.db)(bytes)

    await promoverItensElegiveis(opened.db)
    const entidade = opened.sqlite.prepare('SELECT id FROM entidade_definitiva').get() as { id: number }
    expect(entidade).toBeDefined()
    expect(await obterClassificacao(opened.db, entidade.id)).toMatchObject({ categoria: null, subcategoria: null })
  })

  it('match único ativo: entidade existe + categoria já aplicada automaticamente', async () => {
    await importarTaxonomia(opened.db, [{ categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])

    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, linhaBancoA('PAGAMENTO IFOOD SAO PAULO')])
    await criarProcessadorComPersistencia(opened.db)(bytes)

    await promoverItensElegiveis(opened.db)
    const entidade = opened.sqlite.prepare('SELECT id FROM entidade_definitiva').get() as { id: number }
    expect(await obterClassificacao(opened.db, entidade.id)).toMatchObject({ categoria: 'Alimentação', subcategoria: 'Restaurante' })
  })

  it('provento BTG sem data de liquidação: fica "a receber" — sem decisão em Pendências e nunca promovido sozinho', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'A', qtde: 1, precoFechamento: 1, precoMedio: 1, saldoBruto: 1 }],
      linhasTransito: [{ data: 'N/D', descricao: 'DIVIDENDOS - A', valor: 5 }]
    })
    await criarProcessadorComPersistencia(opened.db)(bytes)

    const resultado = await promoverItensElegiveis(opened.db)
    expect(resultado).toEqual({ promovidos: 1, necessitaDecisao: 0 }) // posição promovida sozinha; receita fica a receber (sem decisão)

    const resumo = await obterResumoPendencias(opened.db)
    expect(resumo.necessitaDecisao).toBe(0)
    expect(resumo.grupos).toHaveLength(0)

    const tipos = opened.sqlite.prepare('SELECT tipo FROM entidade_definitiva').all() as Array<{ tipo: string }>
    expect(tipos).toEqual([{ tipo: 'posicao-observada' }])
  })

  it('BTG válido (posição e receita, sem decisão pendente): promoção automática sem confirmação burocrática', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'A', qtde: 1, precoFechamento: 1, precoMedio: 1, saldoBruto: 1 }],
      linhasTransito: [{ data: new Date(Date.UTC(2026, 2, 10)), descricao: 'DIVIDENDOS - A', valor: 5 }]
    })
    await criarProcessadorComPersistencia(opened.db)(bytes)

    const resultado = await promoverItensElegiveis(opened.db)
    expect(resultado).toEqual({ promovidos: 2, necessitaDecisao: 0 })

    const tipos = opened.sqlite.prepare('SELECT tipo FROM entidade_definitiva ORDER BY tipo').all() as Array<{ tipo: string }>
    expect(tipos.map((t) => t.tipo)).toEqual(['posicao-observada', 'receita-investimento'])
  })

  it('data já informada por uma pessoa (decisão legada) libera a promoção da receita automaticamente', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [],
      linhasTransito: [{ data: 'N/D', descricao: 'DIVIDENDOS - A', valor: 5 }]
    })
    await criarProcessadorComPersistencia(opened.db)(bytes)
    await promoverItensElegiveis(opened.db)
    expect((opened.sqlite.prepare('SELECT COUNT(*) as n FROM entidade_definitiva').get() as { n: number }).n).toBe(0)

    const receitaId = (await buscarItensPropostos(opened.db)).find((i) => i.tipo === 'receita-btg')!.itemPropostoId
    await aplicarDecisao(opened.db, { tipo: 'btg-receita-data-liquidacao-ausente', chaveSemantica: null, itensPropostoIds: [receitaId], resposta: { dataLiquidacao: '2026-03-10' } })
    const resultado = await promoverItensElegiveis(opened.db)
    expect(resultado).toEqual({ promovidos: 1, necessitaDecisao: 0 })
  })

  it('reimportação do mesmo documento não duplica entidade definitiva', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, linhaBancoA('COMPRA UNICA')])
    const processar = criarProcessadorComPersistencia(opened.db)

    await processar(bytes)
    await promoverItensElegiveis(opened.db)
    await processar(bytes)
    const resultado = await promoverItensElegiveis(opened.db)

    expect(resultado).toEqual({ promovidos: 0, necessitaDecisao: 0 }) // já confirmado — nada pendente para promover
    const contagem = opened.sqlite.prepare('SELECT COUNT(*) as n FROM entidade_definitiva').get() as { n: number }
    expect(contagem.n).toBe(1)
  })

  it('classificação manual existente nunca é sobrescrita por uma promoção automática posterior de OUTROS itens', async () => {
    await importarTaxonomia(opened.db, [{ categoria: 'Alimentação', subcategoria: 'Restaurante' }])
    await importarRegras(opened.db, [{ palavraChave: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante' }])

    const bytes1 = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, linhaBancoA('PAGAMENTO IFOOD SAO PAULO')])
    await criarProcessadorComPersistencia(opened.db)(bytes1)
    await promoverItensElegiveis(opened.db)
    const entidade1 = opened.sqlite.prepare('SELECT id FROM entidade_definitiva').get() as { id: number }
    await corrigirClassificacao(opened.db, entidade1.id, 1, {
      categoria: { acao: 'definir', valor: 'Transporte' },
      subcategoria: { acao: 'definir', valor: 'Gasolina' }
    })

    // Um segundo documento chega depois — promoção automática dele não pode tocar o primeiro.
    const bytes2 = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, linhaBancoA('PAGAMENTO IFOOD RIO')])
    await criarProcessadorComPersistencia(opened.db)(bytes2)
    await promoverItensElegiveis(opened.db)

    expect(await obterClassificacao(opened.db, entidade1.id)).toMatchObject({ categoria: 'Transporte', subcategoria: 'Gasolina' })
  })
})
