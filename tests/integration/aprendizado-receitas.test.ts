import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { confirmarItemEReavaliar } from '../../app/application/confirmar-item.js'
import { corrigirClassificacaoIpc, esquecerRegraAprendidaIpc, obterClassificacaoIpc } from '../../app/application/classificacao.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { listarRegras } from '../../app/persistence/repositorio-regra-aprendida-transacao.js'
import { obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * S4 — aprendizado conservador de RECEITAS (créditos importados) sobre a MESMA infraestrutura S1–S3: sentido canônico = entrada,
 * identidade textual segura (contraparte), N1 ativa na 1ª decisão e N2 (marcador PIX/TED + contraparte) só na 2ª decisão distinta.
 */
let pasta: string
let dbPath: string
let opened: OpenedDatabase
let seq = 0

beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-aprendizado-receitas-'))
  dbPath = path.join(pasta, 'aureon.db')
  opened = openDatabase(dbPath)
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
const q = <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => opened.sqlite.prepare(sql).all(...p) as T[]

const SALARIO = { categoria: 'Receitas', subcategoria: 'Salário' }
const ALUGUEL = { categoria: 'Receitas', subcategoria: 'Aluguel' }
const OUTRAS = { categoria: 'Receitas', subcategoria: 'Outras receitas' }
const definir = (valor: string) => ({ acao: 'definir' as const, valor })

/** Importa e CONFIRMA uma transação real de Banco A (caminho do IPC de confirmação). `detalhe: ' '` = sem contraparte no documento. */
async function importar(db: OpenedDatabase['db'], descricao: string, o: { saida?: boolean; detalhe?: string } = {}): Promise<number> {
  seq += 1
  const dia = String((seq % 27) + 1).padStart(2, '0')
  const valor = `${o.saida ? '-' : ''}${100 + seq},${String(seq % 100).padStart(2, '0')}`
  const linha = [`${dia}/03/2026`, descricao, o.detalhe ?? ' ', String(2000 + seq), valor, o.saida ? 'Saída' : 'Entrada'] as const
  await criarProcessadorComPersistencia(db)(await construirBancoASintetico([LINHA_SALDO_ANTERIOR, linha]))
  const itens = await buscarItensPropostos(db)
  const itemPropostoId = itens[itens.length - 1]!.itemPropostoId
  const resultado = await confirmarItemEReavaliar(db, { itemPropostoId })
  if (!resultado.confirmado) throw new Error('setup: item não confirmado')
  return (await db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemPropostoId).executeTakeFirstOrThrow()).id
}

/** Insere diretamente uma entidade de outro formato/tipo (cadeia completa, FKs ligadas). */
function inserirDireta(origemTipo: string, tipoEntidade: string, payload: Record<string, unknown>, centavos: number): number {
  const agora = '2026-03-01T00:00:00.000Z'
  const doc = `doc-direto-${++seq}`
  opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run(doc, agora, `${doc}.pdf`)
  const proc = Number(opened.sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'c6-fatura', 'transacoes', 1, ?)").run(doc, agora).lastInsertRowid)
  const reg = Number(opened.sqlite.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'x', 0, '{}', '{}', ?)").run(proc, agora).lastInsertRowid)
  const item = Number(opened.sqlite.prepare('INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, ?, ?, ?)').run(reg, origemTipo, '{}', agora).lastInsertRowid)
  return Number(opened.sqlite.prepare('INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, ?, ?, ?, ?, 2026, 3)').run(item, tipoEntidade, centavos, JSON.stringify(payload), agora).lastInsertRowid)
}

async function corrigir(id: number, campos: Record<string, unknown>, soDestaVez = false) {
  const atual = await obterClassificacao(opened.db, id)
  return corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: id, versaoEsperada: atual.versao, ...campos, ...(soDestaVez ? { soDestaVez: true } : {}) } as Parameters<typeof corrigirClassificacaoIpc>[1])
}
const para = (alvo: { categoria: string; subcategoria: string }, tipo?: string) => ({
  categoria: definir(alvo.categoria),
  subcategoria: definir(alvo.subcategoria),
  ...(tipo ? { tipoEconomico: definir(tipo) } : {})
})
const classificacao = (id: number) =>
  um<{ categoria: string | null; subcategoria: string | null; tipo_economico: string | null; origem: string | null; regra_aprendida_transacao_id: number | null; regra_aprendida_transacao_versao_aplicada: number | null }>(
    'SELECT * FROM classificacao_financeira WHERE entidade_definitiva_id = ?',
    id
  )
const regraUnica = async () => {
  const regras = await listarRegras(opened.db)
  expect(regras).toHaveLength(1)
  return regras[0]!
}

describe('S4 — Receitas N1 ponta a ponta (A, B, C)', () => {
  it('A+B: crédito corrigido para Receitas/Salário ensina; crédito futuro idêntico nasce classificado, com proveniência e versão', async () => {
    const primeiro = await importar(opened.db, 'SALARIO EMPRESA ALFA')
    expect(await corrigir(primeiro, para(SALARIO, 'Receita'))).toMatchObject({ sucesso: true, alterado: true, aprendizado: 'criada' })

    const regra = await regraUnica()
    expect(regra.estado).toMatchObject({ status: 'ativa', alvo: { ...SALARIO, tipoEconomico: 'Receita' }, padrao: { nivel: 'N1', sentido: 'entrada' } })

    const novo = await importar(opened.db, 'SALARIO EMPRESA ALFA')
    expect(classificacao(novo)).toMatchObject({ ...{ categoria: 'Receitas', subcategoria: 'Salário' }, tipo_economico: 'Receita', origem: 'manual', regra_aprendida_transacao_id: regra.id, regra_aprendida_transacao_versao_aplicada: regra.versao })
    expect(await obterClassificacaoIpc(opened.db, novo)).toMatchObject({ aprendidaDeDecisaoAnterior: true, regraAprendidaAtiva: true })
    expect((await listarTransacoesConfirmadas(opened.db)).find((m) => m.id === novo)).toMatchObject({ aprendidaDeDecisaoAnterior: true, fluxoFinanceiro: { tipo: 'entrada' } })
  })

  it('C: fechar e reabrir preserva a regra, a proveniência e a aplicação futura', async () => {
    await corrigir(await importar(opened.db, 'SALARIO EMPRESA ALFA'), para(SALARIO))
    const aplicada = await importar(opened.db, 'SALARIO EMPRESA ALFA')
    const regraId = (await regraUnica()).id
    await closeDatabase(opened)
    opened = openDatabase(dbPath)
    expect((await regraUnica()).estado.status).toBe('ativa')
    expect(classificacao(aplicada)).toMatchObject({ regra_aprendida_transacao_id: regraId })
    expect(classificacao(await importar(opened.db, 'SALARIO EMPRESA ALFA'))).toMatchObject({ categoria: 'Receitas', subcategoria: 'Salário', regra_aprendida_transacao_id: regraId })
  })

  it('taxonomia: Receitas fora da taxonomia salva a ocorrência mas não vira regra; tipo Despesa em crédito não ensina', async () => {
    const a = await importar(opened.db, 'SALARIO EMPRESA ALFA')
    expect(await corrigir(a, para({ categoria: 'Receitas', subcategoria: 'Inventada' }))).toMatchObject({ aprendizado: 'nao-memorizada-restricao' })
    const b = await importar(opened.db, 'SALARIO EMPRESA BETA')
    expect(await corrigir(b, para(SALARIO, 'Despesa'))).toMatchObject({ aprendizado: 'nao-memorizada-restricao' })
    expect(await listarRegras(opened.db)).toHaveLength(0)
  })
})

describe('S4 — identidade: origem, sentido e contraparte (D, E, F)', () => {
  it('D: mesma descrição em OUTRA origem (extrato C6) não recebe a regra', async () => {
    await corrigir(await importar(opened.db, 'SALARIO EMPRESA ALFA'), para(SALARIO))
    const c6 = inserirDireta('lancamento-c6', 'transacao', { dataPrincipal: '2026-03-02', dataContabil: '2026-03-02', titulo: 'SALARIO EMPRESA ALFA', descricao: null, direcao: 'Entrada' }, 500000)
    const { aplicarClassificacaoPorRegra } = await import('../../app/application/classificar-por-regra.js')
    expect((await aplicarClassificacaoPorRegra(opened.db, c6, { usarAprendidas: true })).tipo).toBe('nao_aplicado')
    expect(classificacao(c6)).toBeUndefined()
  })

  it('E: mesma descrição como SAÍDA não recebe a regra de entrada (e a regra de saída não aprende com ela)', async () => {
    await corrigir(await importar(opened.db, 'SALARIO EMPRESA ALFA'), para(SALARIO))
    expect(classificacao(await importar(opened.db, 'SALARIO EMPRESA ALFA', { saida: true }))).toBeUndefined()
  })

  it.each(['PIX RECEBIDO', 'TED RECEBIDA', 'TRANSFERENCIA RECEBIDA'])('F: "%s" sem contraparte segura não aprende nem aplica', async (descricao) => {
    const primeiro = await importar(opened.db, descricao)
    expect(await corrigir(primeiro, para(OUTRAS))).toMatchObject({ sucesso: true, alterado: true, aprendizado: 'nao-memorizada-restricao' })
    expect(await listarRegras(opened.db)).toHaveLength(0)
    expect(classificacao(await importar(opened.db, descricao))).toBeUndefined()
  })

  it('complemento truncado (largura comprovada do Santander) não aprende', async () => {
    const { derivarPadrao } = await import('../../app/domain/aprendizado-classificacao-transacao.js')
    const { montarEventoParaAprendizado } = await import('../../app/application/aprendizado-despesas.js')
    const truncado = derivarPadrao(montarEventoParaAprendizado({ origemTipo: 'lancamento-santander', descricao: 'PIX RECEBIDO', complemento: 'EMPRESA ALFA COMERCIO LTD', centavos: 100000 }))
    expect(truncado).toMatchObject({ elegivel: false, motivo: 'complemento-truncado' })
  })
})

describe('S4 — contraparte segura: N2 só ativa na 2ª decisão distinta (G)', () => {
  it('G: PIX + contraparte nasce candidata (não aplica), 2ª decisão igual ativa, 3ª ocorrência é aplicada', async () => {
    const um1 = await importar(opened.db, 'PIX RECEBIDO', { detalhe: 'EMPRESA ALFA' })
    expect(await corrigir(um1, para(SALARIO))).toMatchObject({ aprendizado: 'candidata' })
    expect((await regraUnica()).estado).toMatchObject({ status: 'candidata', padrao: { nivel: 'N2', sentido: 'entrada' } })

    const dois = await importar(opened.db, 'PIX RECEBIDO', { detalhe: 'EMPRESA ALFA' })
    expect(classificacao(dois)).toBeUndefined() // candidata nunca aplica
    expect(await corrigir(dois, para(SALARIO))).toMatchObject({ aprendizado: 'ativada' })
    expect((await regraUnica()).estado.status).toBe('ativa')

    const tres = await importar(opened.db, 'PIX RECEBIDO', { detalhe: 'EMPRESA ALFA' })
    expect(classificacao(tres)).toMatchObject({ categoria: 'Receitas', subcategoria: 'Salário', origem: 'manual' })
    expect(classificacao(tres).regra_aprendida_transacao_id).not.toBeNull()
    // Outra contraparte não recebe.
    expect(classificacao(await importar(opened.db, 'PIX RECEBIDO', { detalhe: 'EMPRESA BETA' }))).toBeUndefined()
  })

  it('2ª decisão divergente suspende a candidata', async () => {
    await corrigir(await importar(opened.db, 'PIX RECEBIDO', { detalhe: 'EMPRESA ALFA' }), para(SALARIO))
    expect(await corrigir(await importar(opened.db, 'PIX RECEBIDO', { detalhe: 'EMPRESA ALFA' }), para(ALUGUEL))).toMatchObject({ aprendizado: 'candidata-suspensa' })
    expect((await regraUnica()).estado.status).toBe('suspensa')
  })
})

describe('S4 — Só desta vez, atualização, contradição, esquecer (H, I, J, K)', () => {
  async function regraComAplicada() {
    await corrigir(await importar(opened.db, 'SALARIO EMPRESA ALFA'), para(SALARIO, 'Receita'))
    return importar(opened.db, 'SALARIO EMPRESA ALFA')
  }

  it('H: Só desta vez não ensina nem altera a regra existente (nem com alvo inaprendível)', async () => {
    const sem = await importar(opened.db, 'SALARIO EMPRESA GAMA')
    expect(await corrigir(sem, para(SALARIO), true)).toMatchObject({ aprendizado: 'so-desta-vez' })
    expect(await listarRegras(opened.db)).toHaveLength(0)

    const aplicada = await regraComAplicada()
    const antes = await regraUnica()
    expect(await corrigir(aplicada, para(ALUGUEL), true)).toMatchObject({ aprendizado: 'so-desta-vez' })
    expect(await corrigir(aplicada, { categoria: definir('Inventada'), subcategoria: definir('X') }, true)).toMatchObject({ aprendizado: 'so-desta-vez' })
    const depois = await regraUnica()
    expect(depois.versao).toBe(antes.versao)
    expect(depois.estado).toMatchObject({ status: 'ativa', correcoes: 0 })
  })

  it('I: correções aprendíveis atualizam (refinamento) e a volta a uma classificação anterior suspende', async () => {
    const aplicada = await regraComAplicada()
    expect(await corrigir(aplicada, para(ALUGUEL, 'Receita'))).toMatchObject({ aprendizado: 'atualizada' })
    expect((await regraUnica()).estado).toMatchObject({ status: 'ativa', correcoes: 1, alvo: { ...ALUGUEL } })
    const terceira = await importar(opened.db, 'SALARIO EMPRESA ALFA')
    expect(classificacao(terceira)).toMatchObject({ subcategoria: 'Aluguel' })
    expect(await corrigir(terceira, para(OUTRAS, 'Receita'))).toMatchObject({ aprendizado: 'atualizada' })
    const quarta = await importar(opened.db, 'SALARIO EMPRESA ALFA')
    expect(classificacao(quarta)).toMatchObject({ subcategoria: 'Outras receitas' })
    expect(await corrigir(quarta, para(ALUGUEL, 'Receita'))).toMatchObject({ aprendizado: 'suspensa' })
    expect((await regraUnica()).estado).toMatchObject({ status: 'suspensa', motivoSuspensao: 'segunda-correcao' })
  })

  it('J: alvo inaprendível que contradiz a regra aplicada suspende na hora (fora da taxonomia, tipo Despesa em crédito, remoção)', async () => {
    for (const campos of [
      { categoria: definir('Inventada'), subcategoria: definir('X') },
      { tipoEconomico: definir('Despesa') },
      { categoria: { acao: 'limpar' as const }, subcategoria: { acao: 'limpar' as const } }
    ]) {
      await closeDatabase(opened)
      opened = openDatabase(path.join(pasta, `j-${seq}.db`))
      const aplicada = await regraComAplicada()
      expect(await corrigir(aplicada, campos)).toMatchObject({ aprendizado: 'suspensa-contradicao' })
      expect((await regraUnica()).estado).toMatchObject({ status: 'suspensa', motivoSuspensao: 'divergencia', correcoes: 0 })
      expect(classificacao(await importar(opened.db, 'SALARIO EMPRESA ALFA'))).toBeUndefined()
    }
  })

  it('J2: só tipo Receita/null mantendo categoria e subcategoria não contradiz', async () => {
    const aplicada = await regraComAplicada()
    expect(await corrigir(aplicada, { tipoEconomico: { acao: 'limpar' } })).toMatchObject({ alterado: true, aprendizado: 'nenhum' })
    expect((await regraUnica()).estado.status).toBe('ativa')
  })

  it('K: Esquecer regra funciona para Receita: futuras não recebem; a classificada permanece; nada é apagado', async () => {
    const aplicada = await regraComAplicada()
    const evidencias = um<{ n: number }>('SELECT COUNT(*) n FROM regra_aprendida_classificacao_transacao_evidencia').n
    expect(await esquecerRegraAprendidaIpc(opened.db, aplicada)).toEqual({ sucesso: true, desativada: true })
    expect((await regraUnica()).estado.status).toBe('desativada')
    expect(um<{ n: number }>('SELECT COUNT(*) n FROM regra_aprendida_classificacao_transacao_evidencia').n).toBe(evidencias)
    expect(classificacao(aplicada)).toMatchObject({ categoria: 'Receitas', subcategoria: 'Salário' })
    expect(classificacao(await importar(opened.db, 'SALARIO EMPRESA ALFA'))).toBeUndefined()
  })
})

describe('S4 — invariantes financeiros e não regressão (L, M)', () => {
  it('L: Entradas, Saídas, resultado, competência, valores e quantidade de fatos idênticos com e sem aprendizado', async () => {
    const rodar = async (aprender: boolean) => {
      seq = 0
      const pastaB = mkdtempSync(path.join(tmpdir(), 'aureon-aprendizado-receitas-L-'))
      const b = openDatabase(path.join(pastaB, 'aureon.db'))
      try {
        const primeiro = await importar(b.db, 'SALARIO EMPRESA ALFA')
        if (aprender) {
          const atual = await obterClassificacao(b.db, primeiro)
          await corrigirClassificacaoIpc(b.db, { entidadeDefinitivaId: primeiro, versaoEsperada: atual.versao, categoria: definir('Receitas'), subcategoria: definir('Salário'), tipoEconomico: definir('Receita') })
        }
        await importar(b.db, 'SALARIO EMPRESA ALFA')
        await importar(b.db, 'MERCADO ALFA', { saida: true })
        const lista = await listarTransacoesConfirmadas(b.db)
        const fatos = lista.map((m) => ({ data: m.data, descricao: m.descricao, valor: m.valor, fluxo: m.fluxoFinanceiro.tipo, direcao: m.direcaoObservada })).sort((x, y) => `${x.data}${x.valor}`.localeCompare(`${y.data}${y.valor}`))
        const soma = (tipo: string) => b.sqlite.prepare("SELECT COALESCE(SUM(ABS(valor_principal_centavos)),0) s FROM entidade_definitiva WHERE valor_principal_centavos " + (tipo === 'entrada' ? '> 0' : '< 0')).get() as { s: number }
        const totais = b.sqlite.prepare("SELECT COUNT(*) n, SUM(valor_principal_centavos) soma, GROUP_CONCAT(periodo_ano || '-' || periodo_mes) periodos FROM entidade_definitiva").get()
        return { fatos, entradas: soma('entrada').s, saidas: soma('saida').s, totais, classificadas: (b.sqlite.prepare('SELECT COUNT(*) n FROM classificacao_financeira WHERE categoria IS NOT NULL').get() as { n: number }).n }
      } finally {
        await closeDatabase(b)
        try {
          rmSync(pastaB, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
        } catch {
          /* handle do SQLite no Windows; pasta descartável */
        }
      }
    }
    const sem = await rodar(false)
    const com = await rodar(true)
    expect(com.fatos).toEqual(sem.fatos)
    expect(com.entradas).toBe(sem.entradas)
    expect(com.saidas).toBe(sem.saidas)
    expect(com.totais).toEqual(sem.totais)
    expect(sem.classificadas).toBe(0)
    expect(com.classificadas).toBe(2) // só a classificação muda: 1 digitada + 1 aprendida (a saída permanece sem)
  })

  it('M: receita-investimento (provento/receita estruturada) nunca ensina nem cria regra, mesmo corrigida', async () => {
    const provento = inserirDireta('provento-btg', 'receita-investimento', { descricao: 'PROVENTO ALFA' }, 12345)
    expect(await corrigir(provento, para(SALARIO, 'Receita'))).toMatchObject({ sucesso: true, aprendizado: 'nenhum' })
    expect(await listarRegras(opened.db)).toHaveLength(0)
    expect(q('SELECT COUNT(*) n FROM regra_aprendida_classificacao_transacao_excecao')[0]).toMatchObject({ n: 0 })
  })
})
