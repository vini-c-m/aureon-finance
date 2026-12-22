import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import {
  corrigirClassificacao,
  obterClassificacao,
  obterHistorico,
  ClassificacaoInvalidaError
} from '../../app/persistence/repositorio-classificacao.js'
import { construirBancoASintetico, LINHA_MOVIMENTO_1, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-correcao-classificacao-'))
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

/** Confirma um lançamento real de Banco A e devolve o id da entidade definitiva resultante. */
async function confirmarEntidadeReal(db: OpenedDatabase['db']): Promise<number> {
  const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1])
  const processar = criarProcessadorComPersistencia(db)
  await processar(bytes)
  const itemId = (await buscarItensPropostos(db))[0]!.itemPropostoId
  const resultado = await confirmarItem(db, itemId)
  if (!resultado.confirmado) throw new Error('setup de teste falhou: item não confirmado')
  return resultado.entidadeId
}

describe('Correção auditada de classificação', () => {
  it('entidade nunca classificada começa com versão 0 e classificação totalmente ausente', async () => {
    const entidadeId = await confirmarEntidadeReal(opened.db)
    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toEqual({ tipoEconomico: null, categoria: null, subcategoria: null, carteira: null, versao: 0 })
  })

  it('define tipo econômico isoladamente — categoria/subcategoria/carteira permanecem intocados', async () => {
    const entidadeId = await confirmarEntidadeReal(opened.db)
    const resultado = await corrigirClassificacao(opened.db, entidadeId, 0, { tipoEconomico: { acao: 'definir', valor: 'Despesa' } })
    expect(resultado).toEqual({ sucesso: true, versao: 1, alterado: true })

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toEqual({ tipoEconomico: 'Despesa', categoria: null, subcategoria: null, carteira: null, versao: 1 })
  })

  it('define categoria/subcategoria isoladamente — tipo econômico/carteira permanecem intocados', async () => {
    const entidadeId = await confirmarEntidadeReal(opened.db)
    await corrigirClassificacao(opened.db, entidadeId, 0, { tipoEconomico: { acao: 'definir', valor: 'Despesa' } })
    const resultado = await corrigirClassificacao(opened.db, entidadeId, 1, {
      categoria: { acao: 'definir', valor: 'Alimentação' },
      subcategoria: { acao: 'definir', valor: 'Restaurante' }
    })
    expect(resultado).toEqual({ sucesso: true, versao: 2, alterado: true })

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toEqual({
      tipoEconomico: 'Despesa',
      categoria: 'Alimentação',
      subcategoria: 'Restaurante',
      carteira: null,
      versao: 2
    })
  })

  it('define carteira isoladamente — demais campos permanecem intocados', async () => {
    const entidadeId = await confirmarEntidadeReal(opened.db)
    await corrigirClassificacao(opened.db, entidadeId, 0, { tipoEconomico: { acao: 'definir', valor: 'Despesa' } })
    const resultado = await corrigirClassificacao(opened.db, entidadeId, 1, { carteira: { acao: 'definir', valor: 'Eduardo' } })
    expect(resultado).toEqual({ sucesso: true, versao: 2, alterado: true })

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao.tipoEconomico).toBe('Despesa')
    expect(classificacao.carteira).toBe('Eduardo')
  })

  it('limpar um campo define null explicitamente, sem afetar os demais', async () => {
    const entidadeId = await confirmarEntidadeReal(opened.db)
    await corrigirClassificacao(opened.db, entidadeId, 0, {
      tipoEconomico: { acao: 'definir', valor: 'Despesa' },
      categoria: { acao: 'definir', valor: 'Alimentação' }
    })
    const resultado = await corrigirClassificacao(opened.db, entidadeId, 1, { tipoEconomico: { acao: 'limpar' } })
    expect(resultado).toEqual({ sucesso: true, versao: 2, alterado: true })

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao.tipoEconomico).toBeNull()
    expect(classificacao.categoria).toBe('Alimentação')
  })

  it('preservar (campo ausente da correção) não altera o valor nem gera histórico para aquele campo', async () => {
    const entidadeId = await confirmarEntidadeReal(opened.db)
    await corrigirClassificacao(opened.db, entidadeId, 0, { tipoEconomico: { acao: 'definir', valor: 'Despesa' } })
    await corrigirClassificacao(opened.db, entidadeId, 1, { carteira: { acao: 'definir', valor: 'Eduardo' } })

    const historico = await obterHistorico(opened.db, entidadeId)
    expect(historico.filter((h) => h.campo === 'tipoEconomico')).toHaveLength(1)
    expect(historico.filter((h) => h.campo === 'carteira')).toHaveLength(1)
  })

  it('no-op: repetir exatamente a mesma correção não incrementa versão nem gera histórico', async () => {
    const entidadeId = await confirmarEntidadeReal(opened.db)
    const primeira = await corrigirClassificacao(opened.db, entidadeId, 0, { tipoEconomico: { acao: 'definir', valor: 'Despesa' } })
    expect(primeira).toEqual({ sucesso: true, versao: 1, alterado: true })

    const repetida = await corrigirClassificacao(opened.db, entidadeId, 1, { tipoEconomico: { acao: 'definir', valor: 'Despesa' } })
    expect(repetida).toEqual({ sucesso: true, versao: 1, alterado: false })

    const historico = await obterHistorico(opened.db, entidadeId)
    expect(historico).toHaveLength(1)
  })

  it('no-op: limpar um campo já ausente (nunca classificado) não gera histórico nem versão', async () => {
    const entidadeId = await confirmarEntidadeReal(opened.db)
    const resultado = await corrigirClassificacao(opened.db, entidadeId, 0, { categoria: { acao: 'limpar' } })
    expect(resultado).toEqual({ sucesso: true, versao: 0, alterado: false })
    expect(await obterHistorico(opened.db, entidadeId)).toHaveLength(0)
  })

  it('coerência: subcategoria não pode existir sem categoria (definir subcategoria sem categoria já presente)', async () => {
    const entidadeId = await confirmarEntidadeReal(opened.db)
    await expect(
      corrigirClassificacao(opened.db, entidadeId, 0, { subcategoria: { acao: 'definir', valor: 'Restaurante' } })
    ).rejects.toBeInstanceOf(ClassificacaoInvalidaError)
    // rejeição não deixa rastro: nem versão nem histórico
    expect(await obterClassificacao(opened.db, entidadeId)).toEqual({
      tipoEconomico: null,
      categoria: null,
      subcategoria: null,
      carteira: null,
      versao: 0
    })
  })

  it('coerência: limpar categoria mantendo subcategoria definida é rejeitado', async () => {
    const entidadeId = await confirmarEntidadeReal(opened.db)
    await corrigirClassificacao(opened.db, entidadeId, 0, {
      categoria: { acao: 'definir', valor: 'Alimentação' },
      subcategoria: { acao: 'definir', valor: 'Restaurante' }
    })
    await expect(corrigirClassificacao(opened.db, entidadeId, 1, { categoria: { acao: 'limpar' } })).rejects.toBeInstanceOf(
      ClassificacaoInvalidaError
    )
    // rejeitado: estado permanece o de antes da tentativa (versão 1, nada mudou)
    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao.versao).toBe(1)
    expect(classificacao.categoria).toBe('Alimentação')
    expect(classificacao.subcategoria).toBe('Restaurante')
  })

  it('coerência: limpar categoria e subcategoria juntas é permitido', async () => {
    const entidadeId = await confirmarEntidadeReal(opened.db)
    await corrigirClassificacao(opened.db, entidadeId, 0, {
      categoria: { acao: 'definir', valor: 'Alimentação' },
      subcategoria: { acao: 'definir', valor: 'Restaurante' }
    })
    const resultado = await corrigirClassificacao(opened.db, entidadeId, 1, {
      categoria: { acao: 'limpar' },
      subcategoria: { acao: 'limpar' }
    })
    expect(resultado).toEqual({ sucesso: true, versao: 2, alterado: true })
    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao.categoria).toBeNull()
    expect(classificacao.subcategoria).toBeNull()
  })

  it('coerência: trocar categoria mantendo subcategoria válida (preservar) é permitido', async () => {
    const entidadeId = await confirmarEntidadeReal(opened.db)
    await corrigirClassificacao(opened.db, entidadeId, 0, {
      categoria: { acao: 'definir', valor: 'Alimentação' },
      subcategoria: { acao: 'definir', valor: 'Restaurante' }
    })
    const resultado = await corrigirClassificacao(opened.db, entidadeId, 1, { categoria: { acao: 'definir', valor: 'Lazer' } })
    expect(resultado).toEqual({ sucesso: true, versao: 2, alterado: true })
    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao.categoria).toBe('Lazer')
    expect(classificacao.subcategoria).toBe('Restaurante')
  })

  it('histórico registra entidade, campo, valor anterior, valor novo e instante — anterior→novo em ordem cronológica', async () => {
    const entidadeId = await confirmarEntidadeReal(opened.db)
    await corrigirClassificacao(opened.db, entidadeId, 0, { tipoEconomico: { acao: 'definir', valor: 'Despesa' } })
    await corrigirClassificacao(opened.db, entidadeId, 1, { tipoEconomico: { acao: 'definir', valor: 'Estorno' } })

    const historico = await obterHistorico(opened.db, entidadeId)
    expect(historico).toHaveLength(2)
    expect(historico[0]).toMatchObject({ campo: 'tipoEconomico', valorAnterior: null, valorNovo: 'Despesa' })
    expect(historico[1]).toMatchObject({ campo: 'tipoEconomico', valorAnterior: 'Despesa', valorNovo: 'Estorno' })
    expect(typeof historico[0]!.alteradoEm).toBe('string')
  })

  it('rollback: tentativa inválida não grava histórico parcial de outros campos da mesma chamada', async () => {
    const entidadeId = await confirmarEntidadeReal(opened.db)
    await expect(
      corrigirClassificacao(opened.db, entidadeId, 0, {
        tipoEconomico: { acao: 'definir', valor: 'Despesa' },
        subcategoria: { acao: 'definir', valor: 'Restaurante' } // sem categoria — toda a chamada deve falhar
      })
    ).rejects.toBeInstanceOf(ClassificacaoInvalidaError)

    expect(await obterHistorico(opened.db, entidadeId)).toHaveLength(0)
    expect(await obterClassificacao(opened.db, entidadeId)).toEqual({
      tipoEconomico: null,
      categoria: null,
      subcategoria: null,
      carteira: null,
      versao: 0
    })
  })

  it('concorrência: versaoEsperada desatualizada é rejeitada com conflito_versao, sem aplicar nem gerar histórico', async () => {
    const entidadeId = await confirmarEntidadeReal(opened.db)
    await corrigirClassificacao(opened.db, entidadeId, 0, { tipoEconomico: { acao: 'definir', valor: 'Despesa' } })

    // segunda "aba" ainda lendo versão 0 tenta corrigir por cima
    const resultado = await corrigirClassificacao(opened.db, entidadeId, 0, { carteira: { acao: 'definir', valor: 'Eduardo' } })
    expect(resultado).toEqual({ sucesso: false, motivo: 'conflito_versao' })

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao.versao).toBe(1)
    expect(classificacao.carteira).toBeNull()
    expect(await obterHistorico(opened.db, entidadeId)).toHaveLength(1)
  })

  it('entidade_definitiva permanece byte-idêntica após correções de classificação', async () => {
    const entidadeId = await confirmarEntidadeReal(opened.db)
    const antes = await opened.db.selectFrom('entidade_definitiva').selectAll().where('id', '=', entidadeId).executeTakeFirstOrThrow()

    await corrigirClassificacao(opened.db, entidadeId, 0, {
      tipoEconomico: { acao: 'definir', valor: 'Despesa' },
      categoria: { acao: 'definir', valor: 'Alimentação' },
      carteira: { acao: 'definir', valor: 'Eduardo' }
    })

    const depois = await opened.db.selectFrom('entidade_definitiva').selectAll().where('id', '=', entidadeId).executeTakeFirstOrThrow()
    expect(depois).toEqual(antes)
  })

  it('close/reopen: estado atual e histórico permanecem após fechar e reabrir o banco', async () => {
    const dbPath = path.join(tempDir, 'closereopen.db')
    await closeDatabase(opened)
    opened = openDatabase(dbPath)

    const entidadeId = await confirmarEntidadeReal(opened.db)
    await corrigirClassificacao(opened.db, entidadeId, 0, { tipoEconomico: { acao: 'definir', valor: 'Despesa' } })
    await corrigirClassificacao(opened.db, entidadeId, 1, { tipoEconomico: { acao: 'definir', valor: 'Estorno' } })
    await closeDatabase(opened)

    opened = openDatabase(dbPath)
    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toEqual({ tipoEconomico: 'Estorno', categoria: null, subcategoria: null, carteira: null, versao: 2 })
    expect(await obterHistorico(opened.db, entidadeId)).toHaveLength(2)
  })

  it('tipo econômico fora do vocabulário fechado é rejeitado', async () => {
    const entidadeId = await confirmarEntidadeReal(opened.db)
    await expect(
      corrigirClassificacao(opened.db, entidadeId, 0, {
        tipoEconomico: { acao: 'definir', valor: 'NaoExiste' as unknown as 'Despesa' }
      })
    ).rejects.toBeInstanceOf(ClassificacaoInvalidaError)
  })

  it('entidade definitiva inexistente é rejeitada', async () => {
    await expect(
      corrigirClassificacao(opened.db, 999999, 0, { tipoEconomico: { acao: 'definir', valor: 'Despesa' } })
    ).rejects.toBeInstanceOf(ClassificacaoInvalidaError)
  })
})
