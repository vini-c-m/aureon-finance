import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { aplicarClassificacaoPorRegra } from '../../app/application/classificar-por-regra.js'
import { reconhecerNaturezasProvadas } from '../../app/application/reconhecer-naturezas-provadas.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'

/**
 * Natureza provada por pareamento documental exato, no motor real e em banco descartável: devolução de PIX × envio (Santander), PIX recusado × estornado (C6)
 * e débito ao emissor × "Pag Fatura" da fatura C6. Valores, histórico e decisões humanas preservados; idempotente; independente da ordem de chegada. Nomes e valores 100% sintéticos.
 */
let tempDir: string
let opened: OpenedDatabase
let seq = 0

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-natureza-provada-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (e) {
      console.warn('[teste] não foi possível limpar ' + tempDir + ': ' + (e as Error).message)
    }
  }
})

const um = <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => opened.sqlite.prepare(sql).get(...p) as T | undefined
const cf = (id: number) => um<{ categoria: string | null; subcategoria: string | null; tipo_economico: string | null; origem: string | null }>('SELECT * FROM classificacao_financeira WHERE entidade_definitiva_id = ?', id)
const contar = (tabela: string) => um<{ n: number }>(`SELECT COUNT(*) n FROM ${tabela}`)!.n

/** Insere um lançamento definitivo no formato da origem (payload mínimo que o motor lê). */
function inserir(origemTipo: 'lancamento-santander' | 'lancamento-c6' | 'lancamento-fatura-c6', data: string, centavos: number, texto: string, complemento: string | null = null): number {
  const agora = '2026-03-01T00:00:00.000Z'
  const doc = `doc-nat-${++seq}`
  opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run(doc, agora, `${doc}.pdf`)
  const proc = Number(opened.sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'x', 'transacoes', 1, ?)").run(doc, agora).lastInsertRowid)
  const reg = Number(opened.sqlite.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'x', 0, '{}', '{}', ?)").run(proc, agora).lastInsertRowid)
  const item = Number(opened.sqlite.prepare('INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, ?, ?, ?)').run(reg, origemTipo, '{}', agora).lastInsertRowid)
  const payload =
    origemTipo === 'lancamento-santander'
      ? { data, descricaoLancamento: texto, complemento }
      : origemTipo === 'lancamento-c6'
        ? { dataPrincipal: data, dataContabil: data, titulo: texto, descricao: '', direcao: centavos < 0 ? 'Saida' : 'Entrada' }
        : { data, descricao: texto, categoriaEmissor: null, parcela: { tipo: 'avista' }, sinalValor: centavos < 0 ? 'Negativo' : 'Positivo', internacional: false, valorDolares: 0 }
  return Number(
    opened.sqlite
      .prepare('INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, ?, ?, ?, ?, 2026, 3)')
      .run(item, 'transacao', centavos, JSON.stringify(payload), agora).lastInsertRowid
  )
}
const comoApresentacao = async (id: number) => {
  const r = await corrigirClassificacao(opened.db, id, 0, { categoria: { acao: 'definir', valor: 'Pagamentos e Transferências' }, subcategoria: { acao: 'definir', valor: 'PIX e TED' } }, { origem: 'regra' })
  expect(r.sucesso).toBe(true)
}

describe('devolução de PIX × envio (Santander)', () => {
  it('as duas pernas viram Estorno (sem categoria); o envio de outro valor e o de outro nome não são tocados; valores e histórico preservados', async () => {
    const envio = inserir('lancamento-santander', '2026-03-06', -2_000, 'PIX ENVIADO', 'Pessoa Sintetica Exemplo')
    const devolucao = inserir('lancamento-santander', '2026-03-06', 2_000, 'PIX DEVOLVIDO', 'Pessoa Sintetica Exemplo')
    const outroValor = inserir('lancamento-santander', '2026-03-09', -7_000, 'PIX ENVIADO', 'Pessoa Sintetica Exemplo')
    const outroNome = inserir('lancamento-santander', '2026-03-06', -2_000, 'PIX ENVIADO', 'Outra Pessoa Exemplo')
    for (const id of [envio, devolucao, outroValor, outroNome]) await comoApresentacao(id) // como no app: só a categoria genérica de apresentação
    const valoresAntes = opened.sqlite.prepare('SELECT id, valor_principal_centavos, payload_json FROM entidade_definitiva ORDER BY id').all()

    const r = await reconhecerNaturezasProvadas(opened.db)
    expect(r).toMatchObject({ provadas: 2, desfeitas: 0, reclassificadas: 2 })
    for (const id of [envio, devolucao]) expect(cf(id)).toMatchObject({ tipo_economico: 'Estorno', categoria: null, subcategoria: null })
    for (const id of [outroValor, outroNome]) expect(cf(id)).toMatchObject({ categoria: 'Pagamentos e Transferências', tipo_economico: null })
    expect(um<{ par_entidade_id: number; regra: string }>('SELECT * FROM natureza_provada WHERE entidade_definitiva_id = ?', envio)).toMatchObject({ par_entidade_id: devolucao, regra: 'estorno-pix-devolvido' })
    expect(opened.sqlite.prepare('SELECT id, valor_principal_centavos, payload_json FROM entidade_definitiva ORDER BY id').all()).toEqual(valoresAntes) // nenhum fato mudou
    expect(contar('entidade_definitiva')).toBe(4)

    // idempotente
    const historico = contar('classificacao_historico')
    expect(await reconhecerNaturezasProvadas(opened.db)).toMatchObject({ provadas: 0, desfeitas: 0, reclassificadas: 0, mantidas: 2 })
    expect(contar('classificacao_historico')).toBe(historico)
  })

  it('independe da ordem: a devolução chega DEPOIS e só então o par é provado; sem a perna, a prova some e a classificação volta ao que o motor sustenta', async () => {
    const envio = inserir('lancamento-santander', '2026-03-06', -2_000, 'PIX ENVIADO', 'Pessoa Sintetica Exemplo')
    await comoApresentacao(envio)
    expect(await reconhecerNaturezasProvadas(opened.db)).toMatchObject({ provadas: 0 })
    expect(cf(envio)).toMatchObject({ categoria: 'Pagamentos e Transferências', tipo_economico: null })
    const devolucao = inserir('lancamento-santander', '2026-03-06', 2_000, 'PIX DEVOLVIDO', 'Pessoa Sintetica Exemplo')
    expect(await reconhecerNaturezasProvadas(opened.db)).toMatchObject({ provadas: 2 })
    expect(cf(envio)?.tipo_economico).toBe('Estorno')
    // o documento da devolução sai (exclusão lógica): a prova desaparece e o envio deixa de ser neutro
    opened.sqlite.prepare("UPDATE entidade_definitiva SET excluida_em = '2026-03-10T00:00:00.000Z' WHERE id = ?").run(devolucao)
    expect(await reconhecerNaturezasProvadas(opened.db)).toMatchObject({ provadas: 0, desfeitas: 2 })
    expect(cf(envio)?.tipo_economico ?? null).toBeNull()
  })

  it('decisão humana nunca é tocada: o envio classificado pela pessoa continua como ela decidiu, mesmo com o par provado', async () => {
    const envio = inserir('lancamento-santander', '2026-03-06', -2_000, 'PIX ENVIADO', 'Pessoa Sintetica Exemplo')
    const devolucao = inserir('lancamento-santander', '2026-03-06', 2_000, 'PIX DEVOLVIDO', 'Pessoa Sintetica Exemplo')
    await corrigirClassificacao(opened.db, envio, 0, { categoria: { acao: 'definir', valor: 'Casa' }, subcategoria: { acao: 'definir', valor: 'Mercado' } })
    await reconhecerNaturezasProvadas(opened.db)
    expect(cf(envio)).toMatchObject({ categoria: 'Casa', subcategoria: 'Mercado', origem: 'manual' })
    expect(cf(devolucao)?.tipo_economico).toBe('Estorno')
  })
})

describe('PIX recusado × estornado (C6)', () => {
  it('par exato e único vira Estorno nas duas pernas; um recusado sem estorno correspondente continua como está', async () => {
    const recusado = inserir('lancamento-c6', '2026-05-27', -2_000, 'Pix recusado')
    const estornado = inserir('lancamento-c6', '2026-05-27', 2_000, 'Pix estornado')
    const sozinho = inserir('lancamento-c6', '2026-06-02', -9_900, 'Pix recusado')
    for (const id of [recusado, estornado, sozinho]) await comoApresentacao(id)
    expect(await reconhecerNaturezasProvadas(opened.db)).toMatchObject({ provadas: 2 })
    for (const id of [recusado, estornado]) expect(cf(id)).toMatchObject({ tipo_economico: 'Estorno', categoria: null })
    expect(cf(sozinho)).toMatchObject({ categoria: 'Pagamentos e Transferências', tipo_economico: null })
  })
})

describe('crédito "Pag Fatura" dentro da fatura C6', () => {
  it('é pagamento de fatura (nunca receita), com ou sem débito correspondente; a compra comum e o débito ao emissor NÃO são tocados por esta rotina', async () => {
    const debito = inserir('lancamento-c6', '2026-02-10', -547_394, 'BANCO C6 S.A.')
    const creditoComDebito = inserir('lancamento-fatura-c6', '2026-02-10', -547_394, 'Pag Fatura Boleto')
    const creditoSemDebito = inserir('lancamento-fatura-c6', '2026-01-12', -402_458, 'Pag Fatura Boleto')
    const compra = inserir('lancamento-fatura-c6', '2026-02-11', 15_000, 'LOJA SINTETICA')
    for (const id of [debito, creditoComDebito, creditoSemDebito, compra]) await aplicarClassificacaoPorRegra(opened.db, id)
    expect(await reconhecerNaturezasProvadas(opened.db)).toMatchObject({ provadas: 2, desfeitas: 0 })
    expect(cf(creditoComDebito)?.tipo_economico).toBe('PagamentoFatura')
    expect(cf(creditoSemDebito)?.tipo_economico).toBe('PagamentoFatura')
    expect(cf(compra)?.tipo_economico ?? null).toBeNull() // compra comum não é tocada
    expect(cf(debito)?.tipo_economico ?? null).toBeNull() // o débito é da prova de pagamento de fatura, não desta rotina
    expect(um<{ regra: string; par_entidade_id: number | null }>('SELECT regra, par_entidade_id FROM natureza_provada WHERE entidade_definitiva_id = ?', creditoSemDebito)).toEqual({ regra: 'pagamento-fatura-c6-rotulo', par_entidade_id: null })
  })
})

describe('reemissão do mesmo extrato (cópias idênticas em documentos diferentes)', () => {
  it('o par de devolução continua provado e as duas cópias são neutralizadas — os totais não dependem de haver uma ou duas cópias', async () => {
    const a1 = inserir('lancamento-santander', '2026-03-06', -2_000, 'PIX ENVIADO', 'Pessoa Sintetica Exemplo')
    const a2 = inserir('lancamento-santander', '2026-03-06', 2_000, 'PIX DEVOLVIDO', 'Pessoa Sintetica Exemplo')
    const b1 = inserir('lancamento-santander', '2026-03-06', -2_000, 'PIX ENVIADO', 'Pessoa Sintetica Exemplo') // mesma linha, outro documento
    const b2 = inserir('lancamento-santander', '2026-03-06', 2_000, 'PIX DEVOLVIDO', 'Pessoa Sintetica Exemplo')
    expect(await reconhecerNaturezasProvadas(opened.db)).toMatchObject({ provadas: 4 })
    for (const id of [a1, a2, b1, b2]) expect(cf(id)?.tipo_economico).toBe('Estorno')
  })
})
