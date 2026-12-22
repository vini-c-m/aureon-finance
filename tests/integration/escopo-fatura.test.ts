import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { avaliarProntidaoFiltroFaturas, listarDocumentosFaturaSemEscopo, listarEscoposFatura } from '../../app/persistence/repositorio-escopo-fatura.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { LINHA_UNICA, LINHA_PARCELADA, type LinhaFaturaSintetica } from '../unit/ingestion/c6-fatura/fixtures.js'
import { CHAVE, COMPRAS_PADRAO, faturaC6Cifrada, faturaItauPdf, impressaoDados, impressaoNumeros, instalarCredenciaisSinteticas } from './helpers-escopo-fatura.js'

/**
 * Escopo e vigência das faturas C6/Itaú na IMPORTAÇÃO (banco descartável, documentos sintéticos): o escopo é gravado na mesma
 * transação, é idempotente para os mesmos bytes, não cria transação nem mês e não escolhe vencedor; reemissão com bytes
 * diferentes vira equivalente/conteúdo distinto/conflito de forma independente da ordem; sem prova de identidade ou período o
 * documento fica indeterminado/bloqueado e nunca é deduplicado. Nenhum número financeiro muda.
 */
let tempDir: string
let opened: OpenedDatabase
let localAppDataAnterior: string | undefined
let senhaC6: string

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-escopo-fatura-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  localAppDataAnterior = process.env['LOCALAPPDATA']
  senhaC6 = instalarCredenciaisSinteticas(tempDir).senhaC6
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (e) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(e as Error).message}`)
    }
  }
  if (localAppDataAnterior === undefined) delete process.env['LOCALAPPDATA']
  else process.env['LOCALAPPDATA'] = localAppDataAnterior
})

const comChave = () => criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
const semChave = () => criarProcessadorComPromocaoAutomatica(opened.db)
const n = (tabela: string) => (opened.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${tabela}`).get() as { n: number }).n
const idDe = (b: Uint8Array) => identificarDocumentoFisico(b).id
const estados = async () => new Map((await listarEscoposFatura(opened.db)).map((e) => [e.documentoFisicoId, e.estado]))

const BASE = () => faturaItauPdf()
const EQUIV = () => faturaItauPdf({ ruido: ['Aviso promocional 1'] }) // mesmos itens, bytes diferentes
const CONTIDO = () => faturaItauPdf({ ruido: ['Aviso promocional 2'], compras: [...COMPRAS_PADRAO, { data: '07/02', estabelecimento: 'LOJA TRES', valor: '5,00' }] })
const DIVERGENTE = () => faturaItauPdf({ ruido: ['Aviso promocional 3'], compras: [COMPRAS_PADRAO[0]!, COMPRAS_PADRAO[1]!, { data: '06/02', estabelecimento: 'LOJA DOIS', valor: '21,00' }] })

describe('Itaú — escopo gravado na importação', () => {
  it('fatura única: escopo `unico` com vencimento declarado, identificadores em HMAC, nenhuma transação a mais e nenhum mês atribuído', async () => {
    const r = await comChave()(BASE())
    expect(r).toMatchObject({ reconhecido: true, modelo: 'fatura-itau', lancamentosCorrentesPreparados: 3 })
    const [e, ...resto] = await listarEscoposFatura(opened.db)
    expect(resto).toHaveLength(0)
    expect(e).toMatchObject({ instituicao: 'itau', estado: 'unico', periodoReferencia: '2026-03-10', identidadeEvidencia: 'explicita', periodoEvidencia: 'explicita', itensQuantidade: 3, itensTotalCentavos: 5000, contratoVersao: 2 })
    // Achado de auditori: documento importado com o contrato atual já traz evidência REAL (nunca `null`).
    expect(e!.secoesNaoExtraidas).toEqual([])
    expect(n('entidade_definitiva')).toBe(3)
    expect(opened.sqlite.prepare('SELECT COUNT(*) AS n FROM entidade_definitiva WHERE periodo_ano IS NOT NULL').get()).toEqual({ n: 0 }) // sem mês
    const linha = JSON.stringify(opened.sqlite.prepare('SELECT * FROM fatura_escopo').all())
    expect(linha).not.toMatch(/5678|1234|LOJA/)
    expect(opened.sqlite.prepare('SELECT estado_anterior, estado_novo FROM fatura_escopo_historico ORDER BY id').all()).toEqual([
      { estado_anterior: null, estado_novo: 'registrado' },
      { estado_anterior: 'registrado', estado_novo: 'unico' }
    ])
  })

  it('SEM a chave da instalação a importação segue como antes: nenhum escopo, mesmos dados; o documento aparece como legado sem escopo', async () => {
    const bytes = BASE()
    await semChave()(bytes)
    expect(n('fatura_escopo')).toBe(0)
    expect(n('entidade_definitiva')).toBe(3)
    expect(await listarDocumentosFaturaSemEscopo(opened.db)).toEqual([{ documentoFisicoId: idDe(bytes), instituicao: 'itau' }])
    expect(n('identidade_conta_referencia')).toBe(0) // nada de identidade criado sem a chave
  })

  it('mesmos bytes: reimportar é idempotente (um escopo, histórico e transações inalterados)', async () => {
    const bytes = BASE()
    await comChave()(bytes)
    const antes = { escopo: n('fatura_escopo'), hist: n('fatura_escopo_historico'), ent: n('entidade_definitiva'), dados: impressaoDados(opened.sqlite) }
    await comChave()(bytes)
    expect({ escopo: n('fatura_escopo'), hist: n('fatura_escopo_historico'), ent: n('entidade_definitiva'), dados: impressaoDados(opened.sqlite) }).toEqual(antes)
  })

  it('reemissão com bytes diferentes e mesmo conteúdo: os DOIS `equivalente`, nenhum vencedor, transações preservadas e números idênticos ao regime sem escopo', async () => {
    const a = BASE()
    const b = EQUIV()
    expect(idDe(a)).not.toBe(idDe(b))
    await comChave()(a)
    await comChave()(b)
    const est = await estados()
    expect([est.get(idDe(a)), est.get(idDe(b))]).toEqual(['equivalente', 'equivalente'])
    expect(n('entidade_definitiva')).toBe(6) // nada deduplicado: a vigência não altera os totais
    const historico = opened.sqlite.prepare("SELECT estado_novo FROM fatura_escopo_historico WHERE documento_fisico_id = ? ORDER BY id").all(idDe(a)) as { estado_novo: string }[]
    expect(historico.map((h) => h.estado_novo)).toEqual(['registrado', 'unico', 'equivalente'])
    const comEscopo = await impressaoNumeros(opened)

    // Mesmo cenário SEM escopo (sem a chave) num banco à parte: números idênticos.
    const outro = openDatabase(path.join(tempDir, 'sem-escopo.db'))
    try {
      const proc = criarProcessadorComPromocaoAutomatica(outro.db)
      await proc(a)
      await proc(b)
      expect(await impressaoNumeros(outro)).toBe(comEscopo)
      expect(impressaoDados(outro.sqlite)).toBe(impressaoDados(opened.sqlite))
    } finally {
      await closeDatabase(outro)
    }
  })

  it('conteúdo distinto (um contido no outro) e conflito (divergência): estados por conjunto, sem escolher lado', async () => {
    const a = BASE()
    const c = CONTIDO()
    await comChave()(a)
    await comChave()(c)
    let est = await estados()
    expect([est.get(idDe(a)), est.get(idDe(c))]).toEqual(['conteudo-distinto', 'conteudo-distinto'])
    const d = DIVERGENTE()
    await comChave()(d)
    est = await estados()
    expect([est.get(idDe(a)), est.get(idDe(c)), est.get(idDe(d))]).toEqual(['conflito', 'conflito', 'conflito'])
    expect(n('entidade_definitiva')).toBe(3 + 4 + 3) // todas as transações preservadas
  })

  it('PERMUTAÇÕES da ordem de importação: o mesmo conjunto termina no mesmo estado e evidência em qualquer ordem', async () => {
    const docs = [BASE(), EQUIV(), DIVERGENTE()]
    const ids = docs.map(idDe)
    const permutacoes = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]
    const resultados: string[] = []
    for (const [k, ordem] of permutacoes.entries()) {
      const db = openDatabase(path.join(tempDir, `perm-${k}.db`))
      try {
        const proc = criarProcessadorComPromocaoAutomatica(db.db, { chaveIdentidadeConta: CHAVE })
        for (const i of ordem) await proc(docs[i]!)
        const linhas = (db.sqlite.prepare('SELECT documento_fisico_id AS id, estado, motivo_estado, evidencia_json FROM fatura_escopo ORDER BY documento_fisico_id').all() as { id: string }[])
        resultados.push(JSON.stringify(linhas))
      } finally {
        await closeDatabase(db)
      }
    }
    expect(new Set(resultados).size).toBe(1)
    expect(JSON.parse(resultados[0]!).map((l: { estado: string }) => l.estado)).toEqual(['conflito', 'conflito', 'conflito'])
    expect(ids).toHaveLength(3)
  }, 120_000)

  it('cartões ou vencimentos diferentes são grupos diferentes: cada um `unico` (nunca comparados)', async () => {
    await comChave()(BASE())
    await comChave()(faturaItauPdf({ vencimento: '10/04/2026', emissao: '01/04/2026' }))
    await comChave()(faturaItauPdf({ cartao: '1234.XXXX.XXXX.9999' }))
    expect([...(await estados()).values()]).toEqual(['unico', 'unico', 'unico'])
  })

  it('sem vencimento: `indeterminado`; dois idênticos NUNCA viram equivalentes nem são deduplicados; emissão ambígua: `bloqueado`', async () => {
    const a = faturaItauPdf({ semVencimento: true })
    const b = faturaItauPdf({ semVencimento: true, ruido: ['Aviso'] })
    await comChave()(a)
    await comChave()(b)
    let est = await estados()
    expect([est.get(idDe(a)), est.get(idDe(b))]).toEqual(['indeterminado', 'indeterminado'])
    expect((await listarEscoposFatura(opened.db)).every((e) => e.motivo === 'periodo-ausente')).toBe(true)
    expect(n('entidade_definitiva')).toBe(6)
    const c = faturaItauPdf({ emissoesExtras: ['02/03/2026'] })
    await comChave()(c)
    est = await estados()
    expect(est.get(idDe(c))).toBe('bloqueado')
    expect(n('entidade_definitiva')).toBe(9) // a importação segue normalmente
  })

  it('FALHA no meio da transação: registros, itens e escopo revertem juntos; reexecutar com o mesmo arquivo conclui sem duplicar', async () => {
    const bytes = BASE()
    opened.sqlite.exec("CREATE TRIGGER falha_historico BEFORE INSERT ON fatura_escopo_historico BEGIN SELECT RAISE(ABORT, 'falha simulada'); END")
    await expect(comChave()(bytes)).rejects.toThrow()
    expect({ doc: n('documento_processamento'), reg: n('registro_extraido'), itens: n('item_proposto'), ent: n('entidade_definitiva'), escopo: n('fatura_escopo'), hist: n('fatura_escopo_historico') }).toEqual({ doc: 0, reg: 0, itens: 0, ent: 0, escopo: 0, hist: 0 })
    opened.sqlite.exec('DROP TRIGGER falha_historico')
    await comChave()(bytes)
    expect({ ent: n('entidade_definitiva'), escopo: n('fatura_escopo') }).toEqual({ ent: 3, escopo: 1 })
    await comChave()(bytes) // reexecução
    expect({ ent: n('entidade_definitiva'), escopo: n('fatura_escopo') }).toEqual({ ent: 3, escopo: 1 })
  })

  it('FALHA ao reavaliar o grupo: o segundo documento não persiste e o primeiro segue inalterado; depois da correção, ambos equivalentes', async () => {
    const a = BASE()
    const b = EQUIV()
    await comChave()(a)
    const antes = { est: [...(await estados()).values()], ent: n('entidade_definitiva'), hist: n('fatura_escopo_historico') }
    opened.sqlite.exec("CREATE TRIGGER falha_update BEFORE UPDATE ON fatura_escopo BEGIN SELECT RAISE(ABORT, 'falha simulada'); END")
    await expect(comChave()(b)).rejects.toThrow()
    expect({ est: [...(await estados()).values()], ent: n('entidade_definitiva'), hist: n('fatura_escopo_historico') }).toEqual(antes)
    opened.sqlite.exec('DROP TRIGGER falha_update')
    await comChave()(b)
    expect([...(await estados()).values()]).toEqual(['equivalente', 'equivalente'])
  })
})

describe('Itaú — identidade PARCIAL: colisão, cartão trocado e identidade insuficiente nunca juntam grupos em silêncio', () => {
  it('mesmos dígitos parciais e mesmo vencimento, portadores DISJUNTOS: os dois `indeterminado` (identidade-colidente), nada comparado nem deduplicado; números idênticos ao regime sem escopo', async () => {
    const a = faturaItauPdf({ portadorFinal: '1111' })
    const b = faturaItauPdf({ portadorFinal: '2222', ruido: ['outro cartão'] })
    await comChave()(a)
    expect([...(await estados()).values()]).toEqual(['unico']) // sozinho, nada a contradizer
    await comChave()(b)
    const escopos = await listarEscoposFatura(opened.db)
    expect(escopos.map((e) => [e.estado, e.motivo])).toEqual([['indeterminado', 'identidade-colidente'], ['indeterminado', 'identidade-colidente']])
    expect(n('entidade_definitiva')).toBe(6)
    const hist = opened.sqlite.prepare('SELECT estado_novo FROM fatura_escopo_historico WHERE documento_fisico_id = ? ORDER BY id').all(idDe(a)) as { estado_novo: string }[]
    expect(hist.map((h) => h.estado_novo)).toEqual(['registrado', 'unico', 'indeterminado'])
    const outro = openDatabase(path.join(tempDir, 'sem-escopo.db'))
    try {
      const proc = criarProcessadorComPromocaoAutomatica(outro.db)
      await proc(a)
      await proc(b)
      expect(await impressaoNumeros(outro)).toBe(await impressaoNumeros(opened))
    } finally {
      await closeDatabase(outro)
    }
  })

  it('a ordem de importação não importa: colisão e um terceiro documento compatível terminam no mesmo estado (todos indeterminados)', async () => {
    const docs = [faturaItauPdf({ portadorFinal: '1111' }), faturaItauPdf({ portadorFinal: '1111', ruido: ['x'] }), faturaItauPdf({ portadorFinal: '2222', ruido: ['y'] })]
    const finais: string[] = []
    for (const [k, ordem] of [[0, 1, 2], [2, 0, 1], [1, 2, 0]].entries()) {
      const db = openDatabase(path.join(tempDir, `col-${k}.db`))
      try {
        const proc = criarProcessadorComPromocaoAutomatica(db.db, { chaveIdentidadeConta: CHAVE })
        for (const i of ordem) await proc(docs[i]!)
        finais.push(JSON.stringify(db.sqlite.prepare('SELECT documento_fisico_id AS id, estado, motivo_estado FROM fatura_escopo ORDER BY documento_fisico_id').all()))
      } finally {
        await closeDatabase(db)
      }
    }
    expect(new Set(finais).size).toBe(1)
    expect(JSON.parse(finais[0]!).every((l: { estado: string }) => l.estado === 'indeterminado')).toBe(true)
  }, 120_000)

  it('cartão que MUDOU entre faturas (outros dígitos no cabeçalho): grupos separados, cada um `unico` — nunca juntados pelos portadores iguais', async () => {
    await comChave()(faturaItauPdf({ cartao: '1234.XXXX.XXXX.5678' }))
    await comChave()(faturaItauPdf({ cartao: '1234.XXXX.XXXX.6789', ruido: ['cartão novo'] }))
    expect([...(await estados()).values()]).toEqual(['unico', 'unico'])
    const ids = opened.sqlite.prepare('SELECT DISTINCT identidade_id FROM fatura_escopo').all()
    expect(ids).toHaveLength(2)
  })

  it('sem portador para corroborar (um dos lados): identidade insuficiente — os dois `indeterminado`', async () => {
    await comChave()(faturaItauPdf())
    await comChave()(faturaItauPdf({ semPortador: true, ruido: ['sem portador'] }))
    expect((await listarEscoposFatura(opened.db)).map((e) => [e.estado, e.motivo])).toEqual([['indeterminado', 'identidade-insuficiente'], ['indeterminado', 'identidade-insuficiente']])
  })

  it('a colisão entra na prontidão como identidade indeterminada (não como vigência resolvida)', async () => {
    await comChave()(faturaItauPdf({ portadorFinal: '1111' }))
    await comChave()(faturaItauPdf({ portadorFinal: '2222', ruido: ['z'] }))
    const itau = (await avaliarProntidaoFiltroFaturas(opened.db)).instituicoes.find((i) => i.instituicao === 'itau')!
    expect(itau).toMatchObject({ periodoOuIdentidadeIndeterminados: 2, semVigenteResolvida: 0, unicos: 0 })
  })
})

describe('C6 — período não comprovado: sempre indeterminado, nunca avaliado', () => {
  const LINHAS = [LINHA_UNICA, { ...LINHA_PARCELADA, parcela: '1/10' }, { ...LINHA_UNICA, dataCompra: '12/03/2026', descricao: 'LOJA C', valorReais: 42 }]

  it('escopo `indeterminado` (período só parcial, sem ano; identidade só pelos quatro últimos dígitos), sem mês nem identidade de fatura', async () => {
    const r = await comChave()(await faturaC6Cifrada(senhaC6, LINHAS))
    expect(r).toMatchObject({ reconhecido: true, formato: 'Fatura de cartão C6' })
    const [e] = await listarEscoposFatura(opened.db)
    expect(e).toMatchObject({ instituicao: 'c6', estado: 'indeterminado', motivo: 'periodo-sem-ano', identidadeEvidencia: 'parcial', periodoEvidencia: 'parcial', periodoParcial: '03-10', periodoReferencia: null, itensQuantidade: 3 })
    const bruto = opened.sqlite.prepare('SELECT identidade_id, cartoes_json, itens_digests_json FROM fatura_escopo').get() as { identidade_id: string | null; cartoes_json: string; itens_digests_json: string | null }
    expect(bruto.identidade_id).toBeNull()
    expect(bruto.itens_digests_json).toBeNull()
    expect(bruto.cartoes_json).not.toContain('1111')
  })

  it('duas emissões com o mesmo conteúdo e bytes diferentes: AMBAS `indeterminado`; nenhuma deduplicada; números idênticos ao regime sem escopo', async () => {
    const a = await faturaC6Cifrada(senhaC6, LINHAS)
    const b = await faturaC6Cifrada(senhaC6, LINHAS)
    expect(idDe(a)).not.toBe(idDe(b))
    await comChave()(a)
    await comChave()(b)
    expect([...(await estados()).values()]).toEqual(['indeterminado', 'indeterminado'])
    expect(n('entidade_definitiva')).toBe(6)
    const outro = openDatabase(path.join(tempDir, 'sem-escopo.db'))
    try {
      const proc = criarProcessadorComPromocaoAutomatica(outro.db)
      await proc(a)
      await proc(b)
      expect(await impressaoNumeros(outro)).toBe(await impressaoNumeros(opened))
    } finally {
      await closeDatabase(outro)
    }
  })

  it('parcelas e virada de ano: o escopo não altera nenhum dado; com o vencimento derivado todas as parcelas entram no mês do vencimento, sem redistribuir', async () => {
    const linhas: LinhaFaturaSintetica[] = [
      { ...LINHA_UNICA, dataCompra: '30/12/2025', descricao: 'DEZ', parcela: '1/10', valorReais: 30 },
      { ...LINHA_UNICA, dataCompra: '15/09/2025', descricao: 'SET', parcela: '6/10', valorReais: 40 },
      { ...LINHA_UNICA, dataCompra: '02/01/2026', descricao: 'JAN', valorReais: 50 }
    ]
    const bytes = await faturaC6Cifrada(senhaC6, linhas, { nomeAba: '05 de Janeiro' })
    await comChave()(bytes)
    const [e] = await listarEscoposFatura(opened.db)
    expect(e).toMatchObject({ estado: 'indeterminado', periodoParcial: '01-05', periodoReferencia: '2026-01-05' })
    const outro = openDatabase(path.join(tempDir, 'sem-escopo.db'))
    try {
      await criarProcessadorComPromocaoAutomatica(outro.db)(bytes)
      expect(impressaoDados(outro.sqlite)).toBe(impressaoDados(opened.sqlite))
      // D2/T2: com o escopo (aba = vencimento + ano pelas compras) o mês da fatura é o do vencimento (janeiro/2026) e as três linhas — inclusive as parcelas de
      // compras de 2025 — entram nele; sem escopo (documento legado) a fatura segue sem mês e fora dos totais. Nada é redistribuído por k/n nem pela data da compra.
      expect(await impressaoNumeros(outro)).not.toBe(await impressaoNumeros(opened))
    } finally {
      await closeDatabase(outro)
    }
  })

  it('duas faturas de meses diferentes com os mesmos finais de cartão não são relacionadas', async () => {
    await comChave()(await faturaC6Cifrada(senhaC6, [LINHA_UNICA], { nomeAba: '10 de Fevereiro' }))
    await comChave()(await faturaC6Cifrada(senhaC6, [{ ...LINHA_UNICA, descricao: 'OUTRA' }], { nomeAba: '10 de Março' }))
    expect((await listarEscoposFatura(opened.db)).map((e) => [e.estado, e.periodoParcial]).sort()).toEqual([['indeterminado', '02-10'], ['indeterminado', '03-10']])
  })
})

describe('prontidão para um futuro filtro de faturas (somente leitura)', () => {
  it('declara documentos sem escopo, bloqueados, indeterminados, em conflito e decisões manuais em risco; só é pronto com tudo `unico`', async () => {
    await comChave()(BASE()) // unico
    let p = await avaliarProntidaoFiltroFaturas(opened.db)
    expect(p.pronto).toBe(true)
    expect(p.instituicoes.find((i) => i.instituicao === 'itau')).toMatchObject({ documentos: 1, unicos: 1, semEscopo: 0, decisoesManuaisEmRisco: 0 })

    const equiv = CONTIDO()
    await comChave()(equiv) // contém o primeiro; só não resolve sozinha porque a correção manual está na versão MENOR
    await semChave()(faturaItauPdf({ vencimento: '10/05/2026', emissao: '01/05/2026' })) // legado sem escopo
    await comChave()(await faturaC6Cifrada(senhaC6, [LINHA_UNICA])) // indeterminado
    await comChave()(faturaItauPdf({ emissoesExtras: ['02/03/2026'] })) // bloqueado
    // decisão manual do usuário numa transação de um documento sem vigente escolhido
    const idEntidade = (opened.sqlite
      .prepare('SELECT ed.id AS id FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id JOIN registro_extraido re ON re.id = ip.registro_extraido_id JOIN documento_processamento dp ON dp.id = re.processamento_id WHERE dp.documento_fisico_id = ? ORDER BY ed.id LIMIT 1')
      .get(idDe(BASE())) as { id: number }).id
    const t = (await listarTransacoesConfirmadas(opened.db)).find((x) => x.id === idEntidade)!
    await corrigirClassificacao(opened.db, t.id, t.versao, { categoria: { acao: 'definir', valor: 'Lazer' }, subcategoria: { acao: 'definir', valor: 'Lazer' } })

    p = await avaliarProntidaoFiltroFaturas(opened.db)
    const itau = p.instituicoes.find((i) => i.instituicao === 'itau')!
    const c6 = p.instituicoes.find((i) => i.instituicao === 'c6')!
    expect(itau).toMatchObject({ semVigenteResolvida: 2, semEscopo: 1, bloqueados: 1 })
    expect(c6).toMatchObject({ periodoOuIdentidadeIndeterminados: 1 })
    expect(itau.decisoesManuaisEmRisco).toBe(1) // a decisão está em documento que um filtro futuro poderia deixar de fora
    expect(c6.decisoesManuaisEmRisco).toBe(0)
    expect(p.pronto).toBe(false)
  })

  it('reemissão IDÊNTICA (equivalente) não bloqueia a prontidão: vigente automático; a decisão manual fica no vigente e não corre risco', async () => {
    const equiv = EQUIV()
    await comChave()(BASE())
    await comChave()(equiv)
    const idEntidade = (opened.sqlite
      .prepare('SELECT ed.id AS id FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id JOIN registro_extraido re ON re.id = ip.registro_extraido_id JOIN documento_processamento dp ON dp.id = re.processamento_id WHERE dp.documento_fisico_id = ? LIMIT 1')
      .get(idDe(equiv)) as { id: number }).id
    const t = (await listarTransacoesConfirmadas(opened.db)).find((x) => x.id === idEntidade)!
    await corrigirClassificacao(opened.db, t.id, t.versao, { categoria: { acao: 'definir', valor: 'Lazer' }, subcategoria: { acao: 'definir', valor: 'Lazer' } })
    const itau = (await avaliarProntidaoFiltroFaturas(opened.db)).instituicoes.find((i) => i.instituicao === 'itau')!
    expect(itau).toMatchObject({ documentos: 2, semVigenteResolvida: 0, emConflito: 0, decisoesManuaisEmRisco: 0 })
    // a versão com a correção manual é a vigente (a decisão da pessoa nunca fica de fora)
    const { avaliarVigenciaItau } = await import('../../app/persistence/repositorio-vigencia-itau.js')
    expect((await avaliarVigenciaItau(opened.db)).documentosVigentes).toEqual(new Set([idDe(equiv)]))
  })
})

describe('aviso informativo do escopo das faturas (leitura)', () => {
  it('fatura importada SEM a chave (sem escopo) é contada; C6 indeterminado (por desenho) e faturas únicas não geram aviso', async () => {
    const { obterResumoEscopoFaturas } = await import('../../app/application/escopo-faturas.js')
    await comChave()(faturaItauPdf())
    await comChave()(await faturaC6Cifrada(senhaC6, [LINHA_UNICA]))
    expect(await obterResumoEscopoFaturas(opened.db)).toMatchObject({ estado: 'ok', semEscopo: 0, requerAtencao: false })
    await semChave()(faturaItauPdf({ vencimento: '10/06/2026', emissao: '01/06/2026' }))
    expect(await obterResumoEscopoFaturas(opened.db)).toMatchObject({ estado: 'ok', semEscopo: 1, requerAtencao: true })
  })

  it('equivalentes, colisão e conflito aparecem; falha de leitura é `erro`, nunca "sem nada a informar"', async () => {
    const { obterResumoEscopoFaturas } = await import('../../app/application/escopo-faturas.js')
    await comChave()(BASE())
    await comChave()(DIVERGENTE()) //, versão contida resolve sozinha; a divergente é conflito e segue pedindo atenção
    expect(await obterResumoEscopoFaturas(opened.db)).toMatchObject({ estado: 'ok', emConflito: 2, requerAtencao: true })
    opened.sqlite.exec('DROP TABLE fatura_escopo_historico; DROP TABLE fatura_escopo')
    expect(await obterResumoEscopoFaturas(opened.db)).toEqual({ estado: 'erro' })
  })
})

describe('achado de auditori — cobertura do subtotal Itaú em Financeiro', () => {
  const REGIME_COMPETENCIA_ITAU = { filtroVigenciaItau: true, atribuirCompetenciaItau: true }
  const MARCO = { ano: 2026, mes: 3 }

  it('documento SEM seções fora do escopo: cobertura "completa"', async () => {
    await comChave()(BASE())
    const financeiro = await obterFinanceiroMensal(opened.db, MARCO, REGIME_COMPETENCIA_ITAU)
    expect(financeiro.coberturaItauFatura).toEqual({ estado: 'completa' })
  })

  it('Documento COM seção "Lançamentos internacionais": a seção passa a ser EXTRAÍDA, a cobertura é "completa" e a compra entra no subtotal', async () => {
    const bytes = faturaItauPdf({ secaoInternacionalCompras: [{ data: '07/03', estabelecimento: 'LOJA EXTERIOR', valor: '50,00' }] })
    await comChave()(bytes)

    const [escopo] = await listarEscoposFatura(opened.db)
    expect(escopo!.secoesNaoExtraidas).toEqual([])

    const financeiro = await obterFinanceiroMensal(opened.db, MARCO, REGIME_COMPETENCIA_ITAU)
    expect(financeiro.coberturaItauFatura).toEqual({ estado: 'completa' })
    // As 3 compras nacionais de sempre + a compra internacional agora lida.
    expect(financeiro.despesasIdentificadas.parcelas.compraFaturaItau.quantidade).toBe(4)
  })

  it('escopo de documento antigo que registrou seção não extraída continua a declarar cobertura "parcial" (nunca completa por omissão)', async () => {
    await comChave()(BASE())
    opened.sqlite.exec("UPDATE fatura_escopo SET secoes_nao_extraidas_json = '[\"internacional\"]'")
    const financeiro = await obterFinanceiroMensal(opened.db, MARCO, REGIME_COMPETENCIA_ITAU)
    expect(financeiro.coberturaItauFatura).toEqual({ estado: 'parcial', secoesNaoExtraidas: ['internacional'] })
  })

  it('nenhum documento Itaú contribui ao mês: cobertura "sem-fatura-no-mes" (nunca "completa" por omissão)', async () => {
    const financeiro = await obterFinanceiroMensal(opened.db, MARCO, REGIME_COMPETENCIA_ITAU)
    expect(financeiro.coberturaItauFatura).toEqual({ estado: 'sem-fatura-no-mes' })
  })

  it('documento LEGADO (escopo registrado com contrato anterior a esta evidência existir): cobertura "indeterminada", nunca "completa" silenciosamente', async () => {
    await comChave()(BASE())
    // Simula um documento importado ANTES da migration 26/bump do contrato — rebaixa o contrato manualmente,
    // nunca via código de produção (não há caminho de produção que grave contrato_versao < atual).
    opened.sqlite.exec("UPDATE fatura_escopo SET contrato_versao = 1, secoes_nao_extraidas_json = '[]'")
    const financeiro = await obterFinanceiroMensal(opened.db, MARCO, REGIME_COMPETENCIA_ITAU)
    expect(financeiro.coberturaItauFatura).toEqual({ estado: 'indeterminada' })
  })
})

describe('Leitura Itaú que não fecha com o documento', () => {
  const REGIME = { filtroVigenciaItau: true, atribuirCompetenciaItau: true }
  const MARCO = { ano: 2026, mes: 3 }
  const gravarConferencia = (c: object) =>
    opened.sqlite.prepare("UPDATE registro_extraido SET payload_json = json_set(payload_json, '$.conferencia', json(?)) WHERE tipo = 'itau-fatura-documento'").run(JSON.stringify(c))

  it('nunca é cobertura completa; a reapresentação repete o aviso em vez de dizer integral', async () => {
    await comChave()(BASE())
    gravarConferencia({ estado: 'divergente', diferencaCentavos: 20_000, linhasNaoInterpretadas: 1, subtotaisDivergentes: 1 })
    expect((await obterFinanceiroMensal(opened.db, MARCO, REGIME)).coberturaItauFatura).toEqual({ estado: 'indeterminada', motivo: 'leitura-nao-confere' })
    const { avaliarIntegridadeImportacao } = await import('../../app/application/integridade-importacao.js')
    const re = await comChave()(BASE())
    expect(re).toMatchObject({ reconhecido: true, modelo: 'fatura-itau', reaproveitado: true, conferencia: { estado: 'divergente', diferencaCentavos: 20_000 } })
    expect(avaliarIntegridadeImportacao(re)).toMatchObject({ nivel: 'parcial' })
  })

  it('leitura exata continua completa', async () => {
    await comChave()(BASE())
    gravarConferencia({ estado: 'exata', diferencaCentavos: 0, linhasNaoInterpretadas: 0, subtotaisDivergentes: 0 })
    expect((await obterFinanceiroMensal(opened.db, MARCO, REGIME)).coberturaItauFatura).toEqual({ estado: 'completa' })
  })
})
