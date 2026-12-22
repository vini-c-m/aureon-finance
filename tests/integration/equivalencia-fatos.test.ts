import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { corrigirClassificacao, obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { construirBtgSintetico, CONTA_SINTETICA_A } from '../unit/ingestion/btg/fixtures.js'
import { construirXpPosicaoSintetico } from '../unit/ingestion/xp-posicao/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'

/**
 * P1 de idempotência (auditoria funcional pré-QA): o MESMO conteúdo financeiro reapresentado em outro arquivo (bytes diferentes)
 * não pode virar novo fato definitivo. Identidade documental (hash dos bytes) e identidade financeira (o fato) são
 * conceitos separados — o documento reapresentado continua preservado como evidência (documento físico, processamento e
 * registros extraídos, com a equivalência registrada na proveniência), mas nenhum item proposto/entidade definitiva nasce
 * para um fato que já existe. Tudo sintético, banco descartável.
 */
const CHAVE = new Uint8Array(32).fill(7)

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-equivalencia-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      // Windows pode manter o handle por instantes; pasta descartável.
    }
  }
})

const processar = () => criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
const n = (tabela: string): number => (opened.sqlite.prepare(`SELECT COUNT(*) c FROM ${tabela}`).get() as { c: number }).c
const entidades = (tipo?: string): number =>
  (opened.sqlite.prepare(tipo ? `SELECT COUNT(*) c FROM entidade_definitiva WHERE tipo = ?` : `SELECT COUNT(*) c FROM entidade_definitiva`).get(...(tipo ? [tipo] : [])) as { c: number }).c
/** Mesmo conteúdo, bytes diferentes (um byte de rabo — qualquer reexportação do banco muda os bytes). */
const variar = (b: Uint8Array): Uint8Array => new Uint8Array(Buffer.concat([Buffer.from(b), Buffer.from([0])]))

const L1 = ['02/03/2026', 'Compra Teste', 'Estabelecimento Teste', '12345', '-50,00', 'Saída']
const L2 = ['03/03/2026', 'Deposito Teste', 'Origem Teste', '67890', '1.200,00', 'Entrada']
const L3 = ['05/03/2026', 'Compra Nova', 'Loja Nova', '11111', '-20,00', 'Saída']
const L4 = ['02/03/2026', 'Outra Compra Mesmo Dia', 'Outra Loja', '22222', '-9,90', 'Saída']

describe('Banco A — reapresentação com bytes diferentes (ledger por janela de datas)', () => {
  it('controle: o MESMO arquivo reapresentado não duplica', async () => {
    const proc = processar()
    const doc = await construirBancoASintetico([L1, L2])
    await proc(doc, 'a.xlsx')
    await proc(doc, 'a.xlsx')
    expect(entidades('transacao')).toBe(2)
    expect(n('documento_fisico')).toBe(1)
  })

  it('mesmos fatos + bytes diferentes: nenhum novo fato definitivo; documento preservado como evidência com a equivalência na proveniência', async () => {
    const proc = processar()
    const doc = await construirBancoASintetico([L1, L2])
    await proc(doc, 'a.xlsx')
    const r2: any = await proc(variar(doc), 'a-reemitido.xlsx')

    expect(entidades('transacao')).toBe(2)
    expect(n('item_proposto')).toBe(2)
    // evidência física preservada: dois documentos, dois processamentos, quatro registros extraídos
    expect(n('documento_fisico')).toBe(2)
    expect(n('documento_processamento')).toBe(2)
    expect(n('registro_extraido')).toBe(4)
    // proveniência rastreável: cada registro do documento reapresentado aponta para o registro original equivalente
    const reapresentados = opened.sqlite
      .prepare(
        `SELECT re.id, json_extract(re.provenancia_json, '$.equivalencia.registroEquivalenteId') AS alvo
         FROM registro_extraido re JOIN documento_processamento dp ON dp.id = re.processamento_id
         JOIN documento_fisico df ON df.id = dp.documento_fisico_id WHERE df.nome_arquivo_original = 'a-reemitido.xlsx'`
      )
      .all() as { id: number; alvo: number | null }[]
    expect(reapresentados).toHaveLength(2)
    for (const r of reapresentados) {
      expect(r.alvo).not.toBeNull()
      const original = opened.sqlite
        .prepare(`SELECT df.nome_arquivo_original AS nome FROM registro_extraido re JOIN documento_processamento dp ON dp.id = re.processamento_id JOIN documento_fisico df ON df.id = dp.documento_fisico_id WHERE re.id = ?`)
        .get(r.alvo) as { nome: string }
      expect(original.nome).toBe('a.xlsx')
    }
    // o resultado diz ao usuário que nada foi duplicado
    expect(r2.reaproveitado).toBe(true)
    expect(r2.movimentacoesPreparadas).toBe(2)
  })

  it('mesmas linhas em OUTRA ORDEM (reexportação ordenada diferente) também são o mesmo conteúdo', async () => {
    const proc = processar()
    await proc(await construirBancoASintetico([L1, L2]), 'a.xlsx')
    await proc(await construirBancoASintetico([L2, L1]), 'b.xlsx')
    expect(entidades('transacao')).toBe(2)
  })

  it('documento realmente diferente continua criando fatos novos', async () => {
    const proc = processar()
    await proc(await construirBancoASintetico([L1, L2]), 'a.xlsx')
    await proc(await construirBancoASintetico([L3]), 'b.xlsx')
    expect(entidades('transacao')).toBe(3)
  })

  it('reexportação que ESTENDE o período (mais linhas): só o fato novo vira definitivo', async () => {
    const proc = processar()
    await proc(await construirBancoASintetico([L1, L2]), 'parcial.xlsx')
    const r: any = await proc(await construirBancoASintetico([L1, L2, L3]), 'completo.xlsx')
    expect(entidades('transacao')).toBe(3)
    expect(r.reaproveitado).toBe(false)
  })

  it('reexportação CONTIDA (menos linhas, mesmo período coberto): nenhum fato novo', async () => {
    const proc = processar()
    await proc(await construirBancoASintetico([L1, L2, L3]), 'completo.xlsx')
    await proc(await construirBancoASintetico([L1, L2]), 'parcial.xlsx')
    expect(entidades('transacao')).toBe(3)
  })

  // Decisão D1: antes as 4 linhas eram somadas. Sem nenhum dia idêntico nada prova que é a mesma conta nem que é outra: o segundo documento fica fora dos totais até a pessoa decidir.
  it('sobreposição INCONSISTENTE (mesmo dia, fatos diferentes — pode ser outra conta): nada é somado sem decisão', async () => {
    const proc = processar()
    await proc(await construirBancoASintetico([L1, L2]), 'conta-a.xlsx')
    await proc(await construirBancoASintetico([L1, L4]), 'conta-b.xlsx')
    expect(entidades('transacao')).toBe(2)
    expect(n('extrato_sobreposicao')).toBe(1)
    expect(n('extrato_sobreposicao_item')).toBe(2)
  })

  it('lançamentos legitimamente idênticos DENTRO do mesmo documento são preservados e a reapresentação não os duplica', async () => {
    const proc = processar()
    const doc = await construirBancoASintetico([L1, L1, L2])
    await proc(doc, 'a.xlsx')
    expect(entidades('transacao')).toBe(3)
    await proc(variar(doc), 'a2.xlsx')
    expect(entidades('transacao')).toBe(3)
  })

  it('decisão manual (classificação) e identidade da entidade não desaparecem com a reapresentação', async () => {
    const proc = processar()
    const doc = await construirBancoASintetico([L1, L2])
    await proc(doc, 'a.xlsx')
    const antes = opened.sqlite.prepare(`SELECT id FROM entidade_definitiva ORDER BY id`).all() as { id: number }[]
    const corrigida = await corrigirClassificacao(opened.db, antes[0]!.id, 0, { tipoEconomico: { acao: 'definir', valor: 'Despesa' } })
    expect(corrigida).toMatchObject({ sucesso: true })
    await proc(variar(doc), 'a-reemitido.xlsx')
    const depois = opened.sqlite.prepare(`SELECT id FROM entidade_definitiva ORDER BY id`).all() as { id: number }[]
    expect(depois).toEqual(antes)
    expect(await obterClassificacao(opened.db, antes[0]!.id)).toMatchObject({ tipoEconomico: 'Despesa', versao: 1 })
  })

  it('reimportação repetida do documento reapresentado permanece idempotente', async () => {
    const proc = processar()
    const doc = await construirBancoASintetico([L1, L2])
    await proc(doc, 'a.xlsx')
    const reemitido = variar(doc)
    await proc(reemitido, 'b.xlsx')
    const antes = { e: entidades(), d: n('documento_fisico'), p: n('documento_processamento'), r: n('registro_extraido'), i: n('item_proposto') }
    const r: any = await proc(reemitido, 'b.xlsx')
    await proc(reemitido, 'b.xlsx')
    expect({ e: entidades(), d: n('documento_fisico'), p: n('documento_processamento'), r: n('registro_extraido'), i: n('item_proposto') }).toEqual(antes)
    expect(r.reaproveitado).toBe(true)
    // a reconstrução do resultado conta o que foi reconhecido, não só o que virou item novo
    expect(r.movimentacoesPreparadas).toBe(2)
  })

  it('a terceira reapresentação (reemissão da reemissão) casa com o original e não encadeia equivalências', async () => {
    const proc = processar()
    const doc = await construirBancoASintetico([L1, L2])
    await proc(doc, 'a.xlsx')
    await proc(variar(doc), 'b.xlsx')
    await proc(variar(variar(doc)), 'c.xlsx')
    expect(entidades('transacao')).toBe(2)
    const originais = (opened.sqlite.prepare(`SELECT re.id AS id FROM item_proposto ip JOIN registro_extraido re ON re.id = ip.registro_extraido_id`).all() as { id: number }[]).map((r) => r.id).sort()
    const alvos = (
      opened.sqlite
        .prepare(`SELECT json_extract(provenancia_json, '$.equivalencia.registroEquivalenteId') AS alvo FROM registro_extraido WHERE json_extract(provenancia_json, '$.equivalencia') IS NOT NULL`)
        .all() as { alvo: number }[]
    ).map((r) => r.alvo)
    // 2 registros em b + 2 em c, todos apontando para os 2 registros ORIGINAIS de a (nunca para um registro equivalente)
    expect(alvos).toHaveLength(4)
    expect(new Set(alvos)).toEqual(new Set(originais))
  })
})

describe('BTG (multi-capacidade) — reapresentação com bytes diferentes', () => {
  const capa = { ...CONTA_SINTETICA_A, periodoInicio: '01/04/26', periodoFim: '30/04/26', emitidoEm: '05/05/26 09:00' }

  it('posição e receita idênticas em outro arquivo: nenhum fato novo, as duas capacidades continuam funcionando', async () => {
    const proc = processar()
    const doc = await construirBtgSintetico({ incluirPosicao: true, capa })
    const r1: any = await proc(doc, 'btg.xlsx')
    expect(r1.capacidades.map((c: any) => c.capacidade).sort()).toEqual(['posicao', 'receita'])
    const antes = entidades()
    expect(antes).toBe(2)
    const r2: any = await proc(variar(doc), 'btg-reemitido.xlsx')
    expect(entidades()).toBe(2)
    expect(entidades('posicao-observada')).toBe(1)
    expect(entidades('receita-investimento')).toBe(1)
    expect(r2.capacidades.every((c: any) => c.sucesso)).toBe(true)
    expect(r2.capacidades.every((c: any) => c.reaproveitado)).toBe(true)
  })

  it('documento diferente em UMA capacidade: a capacidade igual não duplica, a diferente cria o fato novo', async () => {
    const proc = processar()
    await proc(await construirBtgSintetico({ incluirPosicao: true, capa }), 'mes-1.xlsx')
    // mesma posição; provento DIFERENTE (outro valor) — conteúdo realmente novo
    const r: any = await proc(
      await construirBtgSintetico({ incluirPosicao: true, capa, linhasTransito: [{ data: new Date(Date.UTC(2026, 2, 15)), descricao: 'DIVIDENDOS - EMPRESA TESTE ON NM', valor: 13.5 }] }),
      'mes-2.xlsx'
    )
    expect(entidades('posicao-observada')).toBe(1)
    expect(entidades('receita-investimento')).toBe(2)
    const porCapacidade = Object.fromEntries(r.capacidades.map((c: any) => [c.capacidade, c.reaproveitado]))
    expect(porCapacidade).toEqual({ posicao: true, receita: false })
  })
})

describe('XP e Ativos (snapshots) — reapresentação com bytes diferentes', () => {
  it('XP posição igual em outro arquivo não duplica', async () => {
    const proc = processar()
    const doc = await construirXpPosicaoSintetico()
    await proc(doc, 'xp.xlsx')
    const antes = entidades('posicao-observada')
    expect(antes).toBeGreaterThan(0)
    await proc(variar(doc), 'xp-2.xlsx')
    expect(entidades('posicao-observada')).toBe(antes)
  })

  it('Ativos igual em outro arquivo não duplica', async () => {
    const proc = processar()
    const doc = construirAtivosSintetico()
    await proc(doc, 'ativos.xls')
    const antes = entidades('posicao-observada')
    expect(antes).toBeGreaterThan(0)
    await proc(variar(doc), 'ativos-2.xls')
    expect(entidades('posicao-observada')).toBe(antes)
  })
})
