import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { promoverItensElegiveis } from '../../app/application/promover-pendentes.js'
import { corrigirClassificacao, obterOrigemClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarTransacoesConfirmadas, encontrarTransacoesEquivalentes } from '../../app/persistence/repositorio-consulta.js'
import { buscarEquivalentesParaLote, aplicarClassificacaoEmLote } from '../../app/application/classificacao-lote.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * Classificação em lote (correção pós-demo, item 10) — descrições
 * normalizadas idênticas (ex.: sintético "PIX ENVIADO CONSORCIO TESTE"
 * repetido, mesmo padrão real de "BB Consórcio - Prestação" 4x). Nunca
 * automático: `buscarEquivalentesParaLote`/`aplicarClassificacaoEmLote` são
 * dois passos SEPARADOS — o chamador real (IPC) sempre exige confirmação
 * explícita entre os dois.
 */

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-classificacao-lote-'))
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
  return ['02/03/2026', descricao, '', '12345', '-50,00', 'Saída'] as const
}

async function semearQuatroRepeticoes() {
  const bytes = await construirBancoASintetico([
    LINHA_SALDO_ANTERIOR,
    linhaBancoA('PIX ENVIADO CONSORCIO TESTE'),
    linhaBancoA('  pix enviado   Consorcio Teste  '), // mesma descrição normalizada (espaço/caixa diferentes)
    linhaBancoA('PIX ENVIADO CONSORCIO TESTE'),
    linhaBancoA('PIX ENVIADO CONSORCIO TESTE'),
    linhaBancoA('COMPRA COMPLETAMENTE DIFERENTE')
  ])
  await criarProcessadorComPersistencia(opened.db)(bytes)
  await promoverItensElegiveis(opened.db)
  return listarTransacoesConfirmadas(opened.db)
}

describe('classificação em lote — encontrarTransacoesEquivalentes (correção pós-demo)', () => {
  it('encontra as outras 3 movimentações com a MESMA descrição normalizada, nunca a de descrição diferente', async () => {
    const transacoes = await semearQuatroRepeticoes()
    const alvo = transacoes.find((t) => t.descricao.toLowerCase().includes('consorcio'))!
    const equivalentes = await encontrarTransacoesEquivalentes(opened.db, alvo.id)
    expect(equivalentes).toHaveLength(3)
    expect(equivalentes).not.toContain(alvo.id)

    const diferente = transacoes.find((t) => t.descricao.includes('DIFERENTE'))!
    expect(equivalentes).not.toContain(diferente.id)
  })

  it('normaliza espaço/caixa — "  pix enviado   Consorcio Teste  " é equivalente a "PIX ENVIADO CONSORCIO TESTE"', async () => {
    const transacoes = await semearQuatroRepeticoes()
    const alvo = transacoes.find((t) => t.descricao === 'PIX ENVIADO CONSORCIO TESTE')!
    const equivalentes = await encontrarTransacoesEquivalentes(opened.db, alvo.id)
    const comEspacamentoDiferente = transacoes.find((t) => t.descricao.trim().toLowerCase() !== t.descricao && t.id !== alvo.id)
    // a linha com espaçamento/caixa diferente também deve aparecer como equivalente
    expect(equivalentes.length).toBeGreaterThanOrEqual(3)
    void comEspacamentoDiferente
  })

  it('nunca inclui uma equivalente já classificada manualmente — precedência manual absoluta', async () => {
    const transacoes = await semearQuatroRepeticoes()
    const consorcio = transacoes.filter((t) => t.descricao.toLowerCase().includes('consorcio'))
    const [primeira, segunda] = consorcio

    // Classifica manualmente a segunda ANTES de buscar equivalentes a partir da primeira.
    await corrigirClassificacao(opened.db, segunda!.id, segunda!.versao, {
      categoria: { acao: 'definir', valor: 'Despesas Financeiras' },
      subcategoria: { acao: 'definir', valor: 'Consórcio' }
    })

    const equivalentes = await encontrarTransacoesEquivalentes(opened.db, primeira!.id)
    expect(equivalentes).not.toContain(segunda!.id)
    expect(equivalentes).toHaveLength(2)
  })

  it('sem nenhuma outra movimentação com a mesma descrição, devolve lista vazia (nunca inventa candidata)', async () => {
    const transacoes = await semearQuatroRepeticoes()
    const diferente = transacoes.find((t) => t.descricao.includes('DIFERENTE'))!
    expect(await encontrarTransacoesEquivalentes(opened.db, diferente.id)).toEqual([])
  })
})

describe('classificação em lote — aplicarClassificacaoEmLote (correção pós-demo, dois passos SEPARADOS, nunca automático)', () => {
  it('aplica a MESMA correção a cada id, com histórico individual e versão própria por item', async () => {
    const transacoes = await semearQuatroRepeticoes()
    const consorcio = transacoes.filter((t) => t.descricao.toLowerCase().includes('consorcio'))
    const [origem, ...outras] = consorcio

    await corrigirClassificacao(opened.db, origem!.id, origem!.versao, {
      categoria: { acao: 'definir', valor: 'Despesas Financeiras' },
      subcategoria: { acao: 'definir', valor: 'Consórcio' }
    })

    const busca = await buscarEquivalentesParaLote(opened.db, origem!.id)
    expect(busca.quantidade).toBe(outras.length)

    const resultado = await aplicarClassificacaoEmLote(opened.db, busca.ids, {
      categoria: { acao: 'definir', valor: 'Despesas Financeiras' },
      subcategoria: { acao: 'definir', valor: 'Consórcio' }
    })
    expect(resultado.aplicados).toBe(outras.length)
    expect(resultado.ignorados).toBe(0)

    for (const id of busca.ids) {
      const origemClassificacao = await obterOrigemClassificacao(opened.db, id)
      expect(origemClassificacao.origem).toBe('manual')
      expect(origemClassificacao.versao).toBe(1)
    }

    const atualizadas = await listarTransacoesConfirmadas(opened.db)
    for (const id of busca.ids) {
      const t = atualizadas.find((x) => x.id === id)!
      expect(t.categoria).toBe('Despesas Financeiras')
      expect(t.subcategoria).toBe('Consórcio')
    }
  })

  it('nunca sobrescreve uma equivalente que virou manual entre a busca e a aplicação (corrida real) — pula, não força', async () => {
    const transacoes = await semearQuatroRepeticoes()
    const consorcio = transacoes.filter((t) => t.descricao.toLowerCase().includes('consorcio'))
    const [origem, corrida, ...resto] = consorcio

    await corrigirClassificacao(opened.db, origem!.id, origem!.versao, {
      categoria: { acao: 'definir', valor: 'Despesas Financeiras' },
      subcategoria: { acao: 'definir', valor: 'Consórcio' }
    })
    const busca = await buscarEquivalentesParaLote(opened.db, origem!.id)

    // Simula uma correção manual concorrente na "corrida" ANTES da aplicação do lote.
    await corrigirClassificacao(opened.db, corrida!.id, corrida!.versao, {
      categoria: { acao: 'definir', valor: 'Transporte' },
      subcategoria: { acao: 'definir', valor: 'Gasolina' }
    })

    const resultado = await aplicarClassificacaoEmLote(opened.db, busca.ids, {
      categoria: { acao: 'definir', valor: 'Despesas Financeiras' },
      subcategoria: { acao: 'definir', valor: 'Consórcio' }
    })
    expect(resultado.aplicados).toBe(resto.length)
    expect(resultado.ignorados).toBe(1)
    expect(resultado.idsAplicados).not.toContain(corrida!.id)

    // A classificação manual concorrente nunca é sobrescrita pelo lote.
    const atualizadas = await listarTransacoesConfirmadas(opened.db)
    const corridaAtualizada = atualizadas.find((t) => t.id === corrida!.id)!
    expect(corridaAtualizada.categoria).toBe('Transporte')
    expect(corridaAtualizada.subcategoria).toBe('Gasolina')
  })

  it('lista vazia de ids não aplica nada e não lança', async () => {
    const resultado = await aplicarClassificacaoEmLote(opened.db, [], {
      categoria: { acao: 'definir', valor: 'Despesas Financeiras' }
    })
    expect(resultado).toEqual({ aplicados: 0, ignorados: 0, idsAplicados: [], bloqueados: 0, bloqueio: null })
  })
})
