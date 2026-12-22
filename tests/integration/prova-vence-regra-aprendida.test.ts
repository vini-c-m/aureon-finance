import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { confirmarItemEReavaliar } from '../../app/application/confirmar-item.js'
import { aplicarClassificacaoPorRegra } from '../../app/application/classificar-por-regra.js'
import { corrigirClassificacaoIpc } from '../../app/application/classificacao.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * A PROVA documental de transferência própria prevalece sobre a regra APRENDIDA (que é gravada como 'manual' só para nenhum motor automático a
 * sobrescrever). Decisão humana direta continua intocável. Cenário real: o extrato do outro banco chega DEPOIS e prova que a saída era transferência própria.
 */
let pasta: string
let opened: OpenedDatabase
let seq = 0
beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-prova-aprendida-'))
  opened = openDatabase(path.join(pasta, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  try {
    if (existsSync(pasta)) rmSync(pasta, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (e) {
    console.warn(`[teste] não foi possível limpar ${pasta}: ${(e as Error).message}`)
  }
})
const um = <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => opened.sqlite.prepare(sql).get(...p) as T
const definir = (valor: string) => ({ acao: 'definir' as const, valor })

async function importar(descricao: string): Promise<number> {
  seq += 1
  const dia = String((seq % 27) + 1).padStart(2, '0')
  const linha = [`${dia}/03/2026`, descricao, ' ', String(3000 + seq), `-${100 + seq},10`, 'Saída'] as const
  await criarProcessadorComPersistencia(opened.db)(await construirBancoASintetico([LINHA_SALDO_ANTERIOR, linha]))
  const itens = await buscarItensPropostos(opened.db)
  const itemPropostoId = itens[itens.length - 1]!.itemPropostoId
  const r = await confirmarItemEReavaliar(opened.db, { itemPropostoId })
  if (!r.confirmado) throw new Error('setup: item não confirmado')
  return (await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemPropostoId).executeTakeFirstOrThrow()).id
}
async function corrigir(id: number) {
  const atual = await obterClassificacao(opened.db, id)
  return corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: id, versaoEsperada: atual.versao, categoria: definir('Alimentação'), subcategoria: definir('Mercado') } as Parameters<typeof corrigirClassificacaoIpc>[1])
}
const cf = (id: number) => um<{ categoria: string | null; tipo_economico: string | null; origem: string | null; regra_aprendida_transacao_id: number | null }>('SELECT * FROM classificacao_financeira WHERE entidade_definitiva_id = ?', id)
const provar = (id: number) => opened.sqlite.prepare(`INSERT INTO transferencia_propria_prova (entidade_definitiva_id, prova, titular_conta_id, par_referencia, calculada_em) VALUES (?, 'btg', '${"a".repeat(64)}', 'par', '2026-03-01T00:00:00Z')`).run(id)

describe('Prova documental × regra aprendida × decisão manual', () => {
  it('classificação vinda da regra aprendida cede à prova: vira TransferenciaInterna, sem categoria, origem regra, sem proveniência aprendida', async () => {
    const ensino = await importar('PADARIA PAO QUENTE')
    expect((await corrigir(ensino)).sucesso).toBe(true)
    const alvo = await importar('PADARIA PAO QUENTE')
    expect(cf(alvo)).toMatchObject({ categoria: 'Alimentação', origem: 'manual' })
    expect(cf(alvo).regra_aprendida_transacao_id).not.toBeNull()

    provar(alvo)
    const r = await aplicarClassificacaoPorRegra(opened.db, alvo, { usarAprendidas: true, limparSemSuporte: true })
    expect(r.tipo).toBe('aplicado')
    expect(cf(alvo)).toMatchObject({ categoria: null, tipo_economico: 'TransferenciaInterna', origem: 'regra', regra_aprendida_transacao_id: null })
    // idempotente
    expect((await aplicarClassificacaoPorRegra(opened.db, alvo, { usarAprendidas: true, limparSemSuporte: true })).tipo).toBe('aplicado')
    expect(cf(alvo)).toMatchObject({ categoria: null, tipo_economico: 'TransferenciaInterna' })
  })

  it('decisão humana direta (sem proveniência de regra aprendida) NUNCA é tocada pela prova', async () => {
    const ensino = await importar('PADARIA PAO QUENTE')
    await corrigir(ensino)
    provar(ensino)
    const r = await aplicarClassificacaoPorRegra(opened.db, ensino, { usarAprendidas: true, limparSemSuporte: true })
    expect(r).toMatchObject({ tipo: 'nao_aplicado', motivo: 'classificacao_manual_existente' })
    expect(cf(ensino)).toMatchObject({ categoria: 'Alimentação', origem: 'manual' })
  })

  it('classificação aprendida SEM prova continua intocada (a prova é a única coisa que a substitui)', async () => {
    const ensino = await importar('PADARIA PAO QUENTE')
    await corrigir(ensino)
    const alvo = await importar('PADARIA PAO QUENTE')
    const r = await aplicarClassificacaoPorRegra(opened.db, alvo, { usarAprendidas: true, limparSemSuporte: true })
    expect(r).toMatchObject({ tipo: 'nao_aplicado', motivo: 'classificacao_manual_existente' })
    expect(cf(alvo)).toMatchObject({ categoria: 'Alimentação', origem: 'manual' })
  })
})
