import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { aplicarClassificacaoPorRegra } from '../../app/application/classificar-por-regra.js'
import { reprocessarClassificacaoAutomaticaElegivel } from '../../app/application/reprocessar-classificacao-automatica.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { importarRegras } from '../../app/persistence/repositorio-regras.js'

/**
 * Regras PADRÃO do produto: camada de último recurso, sem nenhuma referência do usuário. Sintético: nenhum nome/valor real.
 * Prova: aplica em instalação nova; nunca em crédito/outra origem; NUNCA substitui regra importada (nem em conflito, nem em revisão);
 * nunca sobrescreve decisão manual; rastreia a proveniência própria; e é substituída pela regra específica quando ela chega (reprocesso).
 */
let tempDir: string
let opened: OpenedDatabase
let seq = 0

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-regras-padrao-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  try {
    if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (e) {
    console.warn('[teste] não foi possível limpar ' + tempDir + ': ' + (e as Error).message) // Windows pode manter o handle do SQLite por instantes
  }
})

/** Insere uma transação confirmada de qualquer origem (cadeia completa, FKs ligadas). */
function inserir(origemTipo: string, descricao: string, centavos: number, complemento: string | null = null): number {
  const agora = '2026-03-01T00:00:00.000Z'
  const doc = `doc-padrao-${++seq}`
  opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run(doc, agora, `${doc}.pdf`)
  const proc = Number(opened.sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'x', 'transacoes', 1, ?)").run(doc, agora).lastInsertRowid)
  const reg = Number(opened.sqlite.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'x', 0, '{}', '{}', ?)").run(proc, agora).lastInsertRowid)
  const item = Number(opened.sqlite.prepare('INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, ?, ?, ?)').run(reg, origemTipo, '{}', agora).lastInsertRowid)
  const payload = JSON.stringify({ data: '2026-03-10', descricaoLancamento: descricao, complemento, ...(origemTipo === 'lancamento-banco-a' ? { detalheLancamento: complemento, identificadorDocumentoBanco: null, direcaoDeclarada: null } : {}) })
  return Number(opened.sqlite.prepare('INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, ?, ?, ?, ?, 2026, 3)').run(item, 'transacao', centavos, payload, agora).lastInsertRowid)
}
const classificacao = (id: number) =>
  opened.sqlite.prepare('SELECT categoria, subcategoria, origem, regra_categorizacao_id, regra_padrao_chave, regra_padrao_versao, versao FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id) as
    | { categoria: string | null; subcategoria: string | null; origem: string | null; regra_categorizacao_id: number | null; regra_padrao_chave: string | null; regra_padrao_versao: number | null; versao: number }
    | undefined

describe('regras padrão — instalação nova (sem nenhuma referência)', () => {
  it('débito com rótulo institucional recebe a categoria padrão, com proveniência própria (nunca regra importada)', async () => {
    const id = inserir('lancamento-santander', 'IOF ADICIONAL - AUTOMATICO', -482)
    expect(await aplicarClassificacaoPorRegra(opened.db, id)).toMatchObject({ tipo: 'aplicado', categoria: 'Impostos e Tarifas', subcategoria: 'Impostos e Taxas' })
    expect(classificacao(id)).toMatchObject({ categoria: 'Impostos e Tarifas', subcategoria: 'Impostos e Taxas', origem: 'regra', regra_categorizacao_id: null, regra_padrao_chave: 'santander-iof-adicional', regra_padrao_versao: 1 })
  })

  it.each([
    ['crédito com o mesmo texto', 'lancamento-santander', 'IOF ADICIONAL - AUTOMATICO', 482],
    ['outra origem', 'lancamento-banco-a', 'IOF ADICIONAL - AUTOMATICO', -482],
    ['texto que não COMEÇA pelo rótulo', 'lancamento-santander', 'COMPRA LOJA IOF ADICIONAL', -482],
    ['boleto genérico (ambíguo)', 'lancamento-santander', 'PAGAMENTO DE BOLETO OUTROS BANCOS', -482]
  ])('NEGATIVO: %s não é classificado', async (_nome, origem, texto, centavos) => {
    const id = inserir(origem, texto, centavos)
    expect(await aplicarClassificacaoPorRegra(opened.db, id)).toMatchObject({ tipo: 'nao_aplicado' })
    expect(classificacao(id)).toBeUndefined()
  })

  it('idempotente: reaplicar não incrementa versão nem cria histórico', async () => {
    const id = inserir('lancamento-santander', 'PAGAMENTO DARF EM 10/03', -9000)
    await aplicarClassificacaoPorRegra(opened.db, id)
    const antes = classificacao(id)!
    await aplicarClassificacaoPorRegra(opened.db, id)
    expect(classificacao(id)!.versao).toBe(antes.versao)
    expect((opened.sqlite.prepare('SELECT COUNT(*) n FROM classificacao_historico WHERE entidade_definitiva_id = ?').get(id) as { n: number }).n).toBe(2) // categoria + subcategoria, uma vez
  })

  it('decisão manual nunca é sobrescrita pela regra padrão', async () => {
    const id = inserir('lancamento-santander', 'PAGAMENTO TRIBUTOS INTERNET', -1500)
    await corrigirClassificacao(opened.db, id, 0, { categoria: { acao: 'definir', valor: 'Outros' }, subcategoria: { acao: 'definir', valor: 'Outras despesas' } })
    expect(await aplicarClassificacaoPorRegra(opened.db, id)).toMatchObject({ tipo: 'nao_aplicado', motivo: 'classificacao_manual_existente' })
    expect(classificacao(id)).toMatchObject({ categoria: 'Outros', subcategoria: 'Outras despesas', origem: 'manual', regra_padrao_chave: null })
  })
})

describe('regras padrão — nunca substituem a referência do usuário', () => {
  beforeEach(async () => {
    await importarTaxonomia(opened.db, [
      { categoria: 'Despesas Financeiras', subcategoria: 'Impostos' },
      { categoria: 'Despesas Financeiras', subcategoria: 'Juros' }
    ])
  })

  it('regra importada ativa prevalece sobre a padrão e a proveniência é a da regra importada', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'iof adicional', categoria: 'Despesas Financeiras', subcategoria: 'Impostos' }])
    const id = inserir('lancamento-santander', 'IOF ADICIONAL - AUTOMATICO', -482)
    await aplicarClassificacaoPorRegra(opened.db, id)
    expect(classificacao(id)).toMatchObject({ categoria: 'Despesas Financeiras', subcategoria: 'Impostos', regra_padrao_chave: null })
    expect(classificacao(id)!.regra_categorizacao_id).not.toBeNull()
  })

  it('conflito entre regras importadas continua conflito: a padrão não desempata', async () => {
    await importarRegras(opened.db, [
      { palavraChave: 'iof adicional', categoria: 'Despesas Financeiras', subcategoria: 'Impostos' },
      { palavraChave: 'automatico', categoria: 'Despesas Financeiras', subcategoria: 'Juros' }
    ])
    const id = inserir('lancamento-santander', 'IOF ADICIONAL - AUTOMATICO', -482)
    expect(await aplicarClassificacaoPorRegra(opened.db, id)).toMatchObject({ tipo: 'nao_aplicado', motivo: 'conflito' })
    expect(classificacao(id)).toBeUndefined()
  })

  it('regra do usuário EM REVISÃO que casa com o texto bloqueia a padrão (decisão pendente nunca é substituída)', async () => {
    await importarRegras(opened.db, [{ palavraChave: 'iof adicional', categoria: 'Categoria Fora Do Plano', subcategoria: 'X' }])
    expect((opened.sqlite.prepare("SELECT estado FROM regra_categorizacao WHERE chave_normalizada='iof adicional'").get() as { estado: string }).estado).toBe('necessita_revisao')
    const id = inserir('lancamento-santander', 'IOF ADICIONAL - AUTOMATICO', -482)
    expect(await aplicarClassificacaoPorRegra(opened.db, id)).toMatchObject({ tipo: 'nao_aplicado' })
    expect(classificacao(id)).toBeUndefined()
  })

  it('referência chegando DEPOIS: o reprocesso troca a classificação padrão pela específica, sem duplicar nem tocar manual', async () => {
    const padrao = inserir('lancamento-santander', 'IOF ADICIONAL - AUTOMATICO', -482)
    const manual = inserir('lancamento-santander', 'IOF IMPOSTO OPERACOES FINANCEIRAS', -300)
    await aplicarClassificacaoPorRegra(opened.db, padrao)
    await corrigirClassificacao(opened.db, manual, 0, { categoria: { acao: 'definir', valor: 'Outros' }, subcategoria: { acao: 'definir', valor: 'Outras despesas' } })
    expect(classificacao(padrao)).toMatchObject({ categoria: 'Impostos e Tarifas', regra_padrao_chave: 'santander-iof-adicional' })

    await importarRegras(opened.db, [{ palavraChave: 'iof', categoria: 'Despesas Financeiras', subcategoria: 'Impostos' }])
    const r1 = await reprocessarClassificacaoAutomaticaElegivel(opened.db)
    expect(r1).toMatchObject({ aplicados: 1, manualPreservada: 1, falhas: 0 })
    expect(classificacao(padrao)).toMatchObject({ categoria: 'Despesas Financeiras', subcategoria: 'Impostos', regra_padrao_chave: null })
    expect(classificacao(manual)).toMatchObject({ categoria: 'Outros', origem: 'manual' })

    const r2 = await reprocessarClassificacaoAutomaticaElegivel(opened.db)
    expect(r2).toMatchObject({ aplicados: 0, falhas: 0 }) // idempotente
    expect((opened.sqlite.prepare('SELECT COUNT(*) n FROM entidade_definitiva').get() as { n: number }).n).toBe(2) // nada duplicado
  })
})
