import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { confirmarItemEReavaliar } from '../../app/application/confirmar-item.js'
import { aplicarClassificacaoPorRegra } from '../../app/application/classificar-por-regra.js'
import { reprocessarClassificacaoAutomaticaElegivel } from '../../app/application/reprocessar-classificacao-automatica.js'
import { corrigirClassificacaoIpc, esquecerRegraAprendidaIpc, obterClassificacaoIpc } from '../../app/application/classificacao.js'
import { aplicarClassificacaoEmLoteIpc } from '../../app/application/classificacao.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { listarRegras } from '../../app/persistence/repositorio-regra-aprendida-transacao.js'
import { obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * S3 — aprendizado conservador de Despesas N1 ponta a ponta (sintético): correção humana → regra aprendida (atômica) → ocorrência NOVA
 * idêntica é promovida com a regra → proveniência/UI → reinício. Cobre os cenários adversariais A–K.
 */
let pasta: string
let dbPath: string
let opened: OpenedDatabase
let seq = 0

beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-aprendizado-despesas-'))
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

const ASSINATURAS = { categoria: 'Lazer', subcategoria: 'Assinaturas' }
const VIAGENS = { categoria: 'Lazer', subcategoria: 'Viagens' }
const CULTURA = { categoria: 'Lazer', subcategoria: 'Cultura e Entretenimento' }

/** Importa e CONFIRMA uma transação real de Banco A pelo MESMO caminho do IPC de confirmação (promoção de ocorrência nova). */
async function importar(db: OpenedDatabase['db'], descricao: string, o: { entrada?: boolean; detalhe?: string } = {}): Promise<number> {
  seq += 1
  const dia = String((seq % 27) + 1).padStart(2, '0')
  const valor = `${o.entrada ? '' : '-'}${10 + seq},${String(seq % 100).padStart(2, '0')}`
  const linha = [`${dia}/03/2026`, descricao, o.detalhe ?? 'Estabelecimento Teste', String(1000 + seq), valor, o.entrada ? 'Entrada' : 'Saída'] as const
  const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, linha])
  await criarProcessadorComPersistencia(db)(bytes)
  const itens = await buscarItensPropostos(db)
  const itemPropostoId = itens[itens.length - 1]!.itemPropostoId
  const resultado = await confirmarItemEReavaliar(db, { itemPropostoId })
  if (!resultado.confirmado) throw new Error('setup: item não confirmado')
  return (await db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemPropostoId).executeTakeFirstOrThrow()).id
}

/** Insere diretamente uma fatura C6 (outra origem) com a mesma descrição — origem diferente, mesma evidência textual. */
function inserirFaturaC6(descricao: string): number {
  const agora = '2026-03-01T00:00:00.000Z'
  const doc = `doc-c6-${++seq}`
  opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run(doc, agora, `${doc}.pdf`)
  const proc = Number(opened.sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'c6-fatura', 'transacoes', 1, ?)").run(doc, agora).lastInsertRowid)
  const reg = Number(opened.sqlite.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'c6-fatura-corrente', 0, '{}', '{}', ?)").run(proc, agora).lastInsertRowid)
  const item = Number(opened.sqlite.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'lancamento-fatura-c6', '{}', ?)").run(reg, agora).lastInsertRowid)
  const payload = JSON.stringify({ data: '2026-03-02', descricao, categoriaEmissor: null, parcela: {}, sinalValor: 'Positivo', internacional: false, valorDolares: 0 })
  return Number(opened.sqlite.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'transacao', 5000, ?, ?, 2026, 3)").run(item, payload, agora).lastInsertRowid)
}

/** Correção humana pela MESMA função do IPC `classificacao:corrigir`. */
async function corrigir(id: number, alvo: { categoria: string; subcategoria: string }, extra: { soDestaVez?: boolean; tipoEconomico?: string } = {}) {
  const atual = await obterClassificacao(opened.db, id)
  return corrigirClassificacaoIpc(opened.db, {
    entidadeDefinitivaId: id,
    versaoEsperada: atual.versao,
    categoria: { acao: 'definir', valor: alvo.categoria },
    subcategoria: { acao: 'definir', valor: alvo.subcategoria },
    ...(extra.tipoEconomico ? { tipoEconomico: { acao: 'definir' as const, valor: extra.tipoEconomico } } : {}),
    ...(extra.soDestaVez ? { soDestaVez: true } : {})
  })
}

const classificacao = (id: number) => um<{ categoria: string | null; subcategoria: string | null; tipo_economico: string | null; origem: string | null; regra_aprendida_transacao_id: number | null; regra_aprendida_transacao_versao_aplicada: number | null }>('SELECT * FROM classificacao_financeira WHERE entidade_definitiva_id = ?', id)
const regraUnica = async () => {
  const regras = await listarRegras(opened.db)
  expect(regras).toHaveLength(1)
  return regras[0]!
}

describe('S3 — fluxo ponta a ponta (A)', () => {
  it('A: corrige NETFLIX → Lazer/Assinaturas; nova ocorrência idêntica já nasce classificada, com proveniência e versão aplicada', async () => {
    const primeira = await importar(opened.db, 'NETFLIX Assinatura')
    expect(await corrigir(primeira, ASSINATURAS)).toMatchObject({ sucesso: true, alterado: true, aprendizado: 'criada' })

    const regra = await regraUnica()
    expect(regra.estado).toMatchObject({ status: 'ativa', alvo: { ...ASSINATURAS, tipoEconomico: null }, padrao: { nivel: 'N1', sentido: 'saida' } })

    const nova = await importar(opened.db, 'NETFLIX Assinatura')
    const c = classificacao(nova)
    expect(c).toMatchObject({ categoria: 'Lazer', subcategoria: 'Assinaturas', tipo_economico: null, origem: 'manual', regra_aprendida_transacao_id: regra.id, regra_aprendida_transacao_versao_aplicada: regra.versao })

    // UI: lista e obter distinguem "aprendida" de digitada e de regra de referência.
    const ipc = await obterClassificacaoIpc(opened.db, nova)
    expect(ipc).toMatchObject({ origem: 'manual', aprendidaDeDecisaoAnterior: true, regraAprendidaAtiva: true })
    const lista = await listarTransacoesConfirmadas(opened.db)
    expect(lista.find((m) => m.id === nova)).toMatchObject({ aprendidaDeDecisaoAnterior: true, regraAprendidaAtiva: true })
    expect(lista.find((m) => m.id === primeira)).toMatchObject({ aprendidaDeDecisaoAnterior: false, regraAprendidaAtiva: false })
  })

  it('A2: o tipo econômico Despesa digitado também é aprendido e aplicado (concorda com o sentido)', async () => {
    const primeira = await importar(opened.db, 'SPOTIFY Premium')
    await corrigir(primeira, ASSINATURAS, { tipoEconomico: 'Despesa' })
    const nova = await importar(opened.db, 'SPOTIFY Premium')
    expect(classificacao(nova)).toMatchObject({ categoria: 'Lazer', subcategoria: 'Assinaturas', tipo_economico: 'Despesa', origem: 'manual' })
  })

  it('tipo estrutural nunca é aprendido: a ocorrência é salva, mas nenhuma regra nasce', async () => {
    const primeira = await importar(opened.db, 'NETFLIX Assinatura')
    // A decisão é salva e o resultado diz que não pôde ser memorizada (antes: silêncio, 'nenhum')
    expect(await corrigir(primeira, ASSINATURAS, { tipoEconomico: 'Estorno' })).toMatchObject({ sucesso: true, aprendizado: 'nao-memorizada-restricao' })
    expect(await listarRegras(opened.db)).toHaveLength(0)
  })

  it('categoria fora da taxonomia salva a ocorrência mas não vira conhecimento', async () => {
    const primeira = await importar(opened.db, 'NETFLIX Assinatura')
    expect(await corrigir(primeira, { categoria: 'Inventada', subcategoria: 'Qualquer' })).toMatchObject({ sucesso: true, alterado: true, aprendizado: 'nao-memorizada-restricao' })
    expect(await listarRegras(opened.db)).toHaveLength(0)
  })
})

describe('S3 — identidade: origem, sentido e escopo (B, C)', () => {
  it('B: mesma descrição em OUTRA origem não recebe a regra', async () => {
    const primeira = await importar(opened.db, 'NETFLIX Assinatura', { detalhe: ' ' })
    await corrigir(primeira, ASSINATURAS)
    const c6 = inserirFaturaC6('NETFLIX Assinatura')
    const r = await aplicarClassificacaoPorRegra(opened.db, c6, { usarAprendidas: true })
    expect(r.tipo).toBe('nao_aplicado')
    expect(classificacao(c6)).toBeUndefined()
  })

  it('C: mesma descrição como ENTRADA não recebe a regra de saída', async () => {
    const primeira = await importar(opened.db, 'NETFLIX Assinatura')
    await corrigir(primeira, ASSINATURAS)
    const entrada = await importar(opened.db, 'NETFLIX Assinatura', { entrada: true })
    expect(classificacao(entrada)).toBeUndefined()
  })

  it('N3 (parte variável de 4+ dígitos) não aprende silenciosamente: vira candidata (S5) e nunca classifica sozinha', async () => {
    const primeira = await importar(opened.db, 'UBER TRIP 123456')
    expect(await corrigir(primeira, VIAGENS)).toMatchObject({ sucesso: true, aprendizado: 'candidata' })
    expect((await regraUnica()).estado.status).toBe('candidata')
    expect(classificacao(await importar(opened.db, 'UBER TRIP 123456'))).toBeUndefined()
  })
})

describe('S3 — sem retroatividade (D)', () => {
  it('D: ocorrência antiga não muda — nem por reprocessamento genérico, reapresentação, nem aplicação sem a promoção', async () => {
    const antiga = await importar(opened.db, 'NETFLIX Assinatura')
    const outra = await importar(opened.db, 'NETFLIX Assinatura')
    await corrigir(outra, ASSINATURAS) // ensina com a "outra"; a "antiga" já existia sem classificação
    expect(classificacao(antiga)).toBeUndefined()

    await reprocessarClassificacaoAutomaticaElegivel(opened.db)
    expect(classificacao(antiga)).toBeUndefined()

    await aplicarClassificacaoPorRegra(opened.db, antiga)
    expect(classificacao(antiga)).toBeUndefined()

    // Reapresentar o mesmo item já confirmado (reaproveitado) também não reclassifica o passado.
    const item = (await opened.db.selectFrom('entidade_definitiva').select('item_proposto_id').where('id', '=', antiga).executeTakeFirstOrThrow()).item_proposto_id
    expect(await confirmarItemEReavaliar(opened.db, { itemPropostoId: item })).toMatchObject({ confirmado: true, reaproveitado: true })
    expect(classificacao(antiga)).toBeUndefined()
  })

  it('lote continua sendo o mecanismo explícito para o passado e nunca conta como aprendizado', async () => {
    const a = await importar(opened.db, 'MERCADINHO Bairro')
    const b = await importar(opened.db, 'MERCADINHO Bairro')
    const r = await aplicarClassificacaoEmLoteIpc(opened.db, { entidadeDefinitivaIds: [a, b], categoria: { acao: 'definir', valor: 'Alimentação' }, subcategoria: { acao: 'definir', valor: 'Mercado' } })
    expect(r).toBeDefined()
    expect(await listarRegras(opened.db)).toHaveLength(0)
    expect(classificacao(a)).toMatchObject({ categoria: 'Alimentação', origem: 'manual', regra_aprendida_transacao_id: null })
  })
})

describe('S3 — Só desta vez (E)', () => {
  it('E: corrige a ocorrência sem criar regra; a próxima idêntica não é classificada', async () => {
    const primeira = await importar(opened.db, 'NETFLIX Assinatura')
    expect(await corrigir(primeira, ASSINATURAS, { soDestaVez: true })).toMatchObject({ sucesso: true, alterado: true, aprendizado: 'so-desta-vez' })
    expect(classificacao(primeira)).toMatchObject({ categoria: 'Lazer', subcategoria: 'Assinaturas', origem: 'manual' })
    expect(await listarRegras(opened.db)).toHaveLength(0)
    expect(um<{ n: number }>('SELECT COUNT(*) n FROM regra_aprendida_classificacao_transacao_excecao').n).toBe(1)
    expect(classificacao(await importar(opened.db, 'NETFLIX Assinatura'))).toBeUndefined()
  })

  it('Numa ocorrência classificada pela regra, Só desta vez não atualiza, não confirma, não conta e não suspende', async () => {
    await corrigir(await importar(opened.db, 'NETFLIX Assinatura'), ASSINATURAS)
    const antes = await regraUnica()
    const aplicada = await importar(opened.db, 'NETFLIX Assinatura')
    expect(classificacao(aplicada).regra_aprendida_transacao_id).toBe(antes.id)

    expect(await corrigir(aplicada, VIAGENS, { soDestaVez: true })).toMatchObject({ aprendizado: 'so-desta-vez' })
    const depois = await regraUnica()
    expect(depois.versao).toBe(antes.versao)
    expect(depois.estado).toMatchObject({ status: 'ativa', correcoes: 0, alvo: { ...ASSINATURAS } })
    expect(classificacao(aplicada)).toMatchObject({ ...VIAGENS, regra_aprendida_transacao_id: null }) // a ocorrência virou decisão digitada

    // A regra segue ativa para uma ocorrência futura.
    expect(classificacao(await importar(opened.db, 'NETFLIX Assinatura'))).toMatchObject({ ...ASSINATURAS, regra_aprendida_transacao_id: antes.id })
  })
})

describe('S3 — correção de ocorrência classificada pela regra (F, G, H)', () => {
  it('F: a correção atualiza a regra (também a 2ª); G: voltar a uma classificação anterior suspende; H: suspensa não se aplica a ocorrência futura', async () => {
    await corrigir(await importar(opened.db, 'NETFLIX Assinatura'), ASSINATURAS)

    const segunda = await importar(opened.db, 'NETFLIX Assinatura')
    expect(await corrigir(segunda, VIAGENS)).toMatchObject({ aprendizado: 'atualizada' })
    expect((await regraUnica()).estado).toMatchObject({ status: 'ativa', correcoes: 1, alvo: { ...VIAGENS } })

    const terceira = await importar(opened.db, 'NETFLIX Assinatura') // F: já nasce com o alvo atualizado
    expect(classificacao(terceira)).toMatchObject({ ...VIAGENS })

    expect(await corrigir(terceira, CULTURA)).toMatchObject({ aprendizado: 'atualizada' }) // refinamento: vale a última decisão
    const refinada = await importar(opened.db, 'NETFLIX Assinatura')
    expect(classificacao(refinada)).toMatchObject({ ...CULTURA })

    expect(await corrigir(refinada, VIAGENS)).toMatchObject({ aprendizado: 'suspensa' }) // G
    expect((await regraUnica()).estado).toMatchObject({ status: 'suspensa', motivoSuspensao: 'segunda-correcao' })

    const quarta = await importar(opened.db, 'NETFLIX Assinatura') // H
    expect(classificacao(quarta)).toBeUndefined()
    expect(await obterClassificacaoIpc(opened.db, terceira)).toMatchObject({ aprendidaDeDecisaoAnterior: false })
  })
})

describe('S3 — contradição: alvo inaprendível que diverge da regra aplicada suspende na hora', () => {
  /** Ensina a regra, importa uma ocorrência NOVA (classificada pela regra) e devolve o id dela. */
  async function regraComOcorrenciaAplicada() {
    await corrigir(await importar(opened.db, 'NETFLIX Assinatura'), ASSINATURAS)
    const aplicada = await importar(opened.db, 'NETFLIX Assinatura')
    expect(classificacao(aplicada).regra_aprendida_transacao_id).not.toBeNull()
    return aplicada
  }
  async function corrigirCampos(id: number, campos: Record<string, unknown>, soDestaVez = false) {
    const atual = await obterClassificacao(opened.db, id)
    return corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: id, versaoEsperada: atual.versao, ...campos, ...(soDestaVez ? { soDestaVez: true } : {}) } as Parameters<typeof corrigirClassificacaoIpc>[1])
  }
  const definir = (valor: string) => ({ acao: 'definir' as const, valor })
  const suspensaPorContradicao = async () => {
    const r = await regraUnica()
    expect(r.estado).toMatchObject({ status: 'suspensa', motivoSuspensao: 'divergencia', correcoes: 0, alvo: { ...ASSINATURAS } })
    const efeitos = q<{ efeito: string }>('SELECT efeito FROM regra_aprendida_classificacao_transacao_historico ORDER BY id').map((h) => h.efeito)
    expect(efeitos).toEqual(['criada-ativa', 'suspensa-divergencia'])
    return r
  }
  const aindaAtiva = async () => {
    const r = await regraUnica()
    expect(r.estado).toMatchObject({ status: 'ativa', correcoes: 0, alvo: { ...ASSINATURAS } })
    return r
  }

  it('A: categoria fora da taxonomia → suspende; a ocorrência é salva e a próxima idêntica não recebe', async () => {
    const aplicada = await regraComOcorrenciaAplicada()
    expect(await corrigirCampos(aplicada, { categoria: definir('Inventada'), subcategoria: definir('Qualquer') })).toMatchObject({ sucesso: true, alterado: true, aprendizado: 'suspensa-contradicao' })
    expect(classificacao(aplicada)).toMatchObject({ categoria: 'Inventada', regra_aprendida_transacao_id: null })
    await suspensaPorContradicao()
    expect(classificacao(await importar(opened.db, 'NETFLIX Assinatura'))).toBeUndefined()
  })

  it('B: remoção de categoria e subcategoria que diverge do alvo → suspende', async () => {
    const aplicada = await regraComOcorrenciaAplicada()
    expect(await corrigirCampos(aplicada, { categoria: { acao: 'limpar' }, subcategoria: { acao: 'limpar' } })).toMatchObject({ aprendizado: 'suspensa-contradicao' })
    await suspensaPorContradicao()
  })

  it('B2: remover só a subcategoria também suspende', async () => {
    const aplicada = await regraComOcorrenciaAplicada()
    expect(await corrigirCampos(aplicada, { subcategoria: { acao: 'limpar' } })).toMatchObject({ aprendizado: 'suspensa-contradicao' })
    await suspensaPorContradicao()
  })

  it('C: tipo estrutural sobre a ocorrência aplicada (mesma categoria) → suspende', async () => {
    const aplicada = await regraComOcorrenciaAplicada()
    expect(await corrigirCampos(aplicada, { tipoEconomico: definir('Estorno') })).toMatchObject({ aprendizado: 'suspensa-contradicao' })
    await suspensaPorContradicao()
  })

  it('D: Receita sobre ocorrência de saída → suspende', async () => {
    const aplicada = await regraComOcorrenciaAplicada()
    expect(await corrigirCampos(aplicada, { tipoEconomico: definir('Receita') })).toMatchObject({ aprendizado: 'suspensa-contradicao' })
    await suspensaPorContradicao()
  })

  it('E e F: só tipo Despesa, ou tipo limpo, mantendo categoria/subcategoria → NÃO contradiz', async () => {
    const aplicada = await regraComOcorrenciaAplicada()
    expect(await corrigirCampos(aplicada, { tipoEconomico: definir('Despesa') })).toMatchObject({ alterado: true, aprendizado: 'nenhum' })
    await aindaAtiva()
    expect(await corrigirCampos(aplicada, { tipoEconomico: { acao: 'limpar' } })).toMatchObject({ alterado: true, aprendizado: 'nenhum' })
    await aindaAtiva()
  })

  it('G: Só desta vez nunca contradiz nem suspende, mesmo com alvo inaprendível', async () => {
    const aplicada = await regraComOcorrenciaAplicada()
    const antes = await regraUnica()
    expect(await corrigirCampos(aplicada, { categoria: definir('Inventada'), subcategoria: definir('Qualquer') }, true)).toMatchObject({ aprendizado: 'so-desta-vez' })
    expect(await corrigirCampos(aplicada, { categoria: { acao: 'limpar' }, subcategoria: { acao: 'limpar' } }, true)).toMatchObject({ aprendizado: 'so-desta-vez' })
    const depois = await aindaAtiva()
    expect(depois.versao).toBe(antes.versao)
  })

  it('H: novo alvo APRENDÍVEL segue o fluxo normal — atualiza; só a volta ao alvo anterior suspende (segunda-correcao), sem contradição', async () => {
    const aplicada = await regraComOcorrenciaAplicada()
    expect(await corrigirCampos(aplicada, { categoria: definir('Lazer'), subcategoria: definir('Viagens') })).toMatchObject({ aprendizado: 'atualizada' })
    expect((await regraUnica()).estado).toMatchObject({ status: 'ativa', correcoes: 1, alvo: { ...VIAGENS } })
    const terceira = await importar(opened.db, 'NETFLIX Assinatura')
    expect(await corrigirCampos(terceira, { categoria: definir('Lazer'), subcategoria: definir('Assinaturas') })).toMatchObject({ aprendizado: 'suspensa' })
    expect((await regraUnica()).estado).toMatchObject({ status: 'suspensa', motivoSuspensao: 'segunda-correcao' })
  })

  it('sem proveniência, "não aprendível" não suspende: ocorrência digitada com alvo inaprendível não toca a regra ativa', async () => {
    await corrigir(await importar(opened.db, 'NETFLIX Assinatura'), ASSINATURAS)
    const digitada = await importar(opened.db, 'OUTRA LOJA Qualquer')
    expect(await corrigirCampos(digitada, { categoria: definir('Inventada'), subcategoria: definir('Qualquer') })).toMatchObject({ aprendizado: 'nao-memorizada-restricao' })
    await aindaAtiva()
  })

  it('regra já desativada: contradição posterior é ignorada (sem nova versão)', async () => {
    const aplicada = await regraComOcorrenciaAplicada()
    await esquecerRegraAprendidaIpc(opened.db, aplicada)
    const antes = await regraUnica()
    expect(await corrigirCampos(aplicada, { tipoEconomico: definir('Estorno') })).toMatchObject({ aprendizado: 'nenhum' })
    expect((await regraUnica()).versao).toBe(antes.versao)
  })
})

describe('S3 — Esquecer regra (I)', () => {
  it('I: desativa sem apagar nada; ocorrência futura não recebe; a já classificada não muda', async () => {
    await corrigir(await importar(opened.db, 'NETFLIX Assinatura'), ASSINATURAS)
    const aplicada = await importar(opened.db, 'NETFLIX Assinatura')
    const antes = await regraUnica()
    const evidencias = um<{ n: number }>('SELECT COUNT(*) n FROM regra_aprendida_classificacao_transacao_evidencia').n

    expect(await esquecerRegraAprendidaIpc(opened.db, aplicada)).toEqual({ sucesso: true, desativada: true })
    const depois = await regraUnica()
    expect(depois.estado.status).toBe('desativada')
    expect(depois.versao).toBe(antes.versao + 1)
    expect(um<{ n: number }>('SELECT COUNT(*) n FROM regra_aprendida_classificacao_transacao_evidencia').n).toBe(evidencias)
    expect(q('SELECT efeito FROM regra_aprendida_classificacao_transacao_historico ORDER BY id').map((l) => (l as { efeito: string }).efeito)).toEqual(['criada-ativa', 'desativada'])

    expect(classificacao(aplicada)).toMatchObject({ ...ASSINATURAS }) // nada retroativo
    expect(await obterClassificacaoIpc(opened.db, aplicada)).toMatchObject({ aprendidaDeDecisaoAnterior: true, regraAprendidaAtiva: false })
    expect(classificacao(await importar(opened.db, 'NETFLIX Assinatura'))).toBeUndefined()

    // Idempotente e restrito a ocorrência classificada por regra aprendida.
    expect(await esquecerRegraAprendidaIpc(opened.db, aplicada)).toEqual({ sucesso: true, desativada: false })
    const digitada = await importar(opened.db, 'OUTRA COISA Loja')
    expect(await esquecerRegraAprendidaIpc(opened.db, digitada)).toMatchObject({ sucesso: false })
  })
})

describe('S3 — reinício (J)', () => {
  it('J: fechar e reabrir o banco mantém regra, proveniência e aplicação futura', async () => {
    await corrigir(await importar(opened.db, 'NETFLIX Assinatura'), ASSINATURAS)
    const aplicada = await importar(opened.db, 'NETFLIX Assinatura')
    const regraId = (await regraUnica()).id

    await closeDatabase(opened)
    opened = openDatabase(dbPath)

    expect((await regraUnica()).estado.status).toBe('ativa')
    expect(classificacao(aplicada)).toMatchObject({ regra_aprendida_transacao_id: regraId })
    expect(await obterClassificacaoIpc(opened.db, aplicada)).toMatchObject({ aprendidaDeDecisaoAnterior: true, regraAprendidaAtiva: true })
    expect(classificacao(await importar(opened.db, 'NETFLIX Assinatura'))).toMatchObject({ ...ASSINATURAS, regra_aprendida_transacao_id: regraId })
  })
})

describe('S3 — segurança financeira (K) e atomicidade', () => {
  it('K: fatos (valor, data, competência, contagem, direção e fluxo) idênticos com e sem aprendizado', async () => {
    const fatos = async (db: OpenedDatabase['db']) => {
      const lista = await listarTransacoesConfirmadas(db)
      return lista
        .map((m) => ({ data: m.data, descricao: m.descricao, valor: m.valor, direcao: m.direcaoObservada, fluxo: m.fluxoFinanceiro.tipo }))
        .sort((a, b) => `${a.data}${a.valor}`.localeCompare(`${b.data}${b.valor}`))
    }
    const base = async (aprender: boolean) => {
      seq = 0 // mesmas datas/valores nas duas execuções
      const pastaB = mkdtempSync(path.join(tmpdir(), 'aureon-aprendizado-K-'))
      const b = openDatabase(path.join(pastaB, 'aureon.db'))
      try {
        const primeira = await importar(b.db, 'NETFLIX Assinatura')
        if (aprender) {
          const atual = await obterClassificacao(b.db, primeira)
          await corrigirClassificacaoIpc(b.db, { entidadeDefinitivaId: primeira, versaoEsperada: atual.versao, categoria: { acao: 'definir', valor: 'Lazer' }, subcategoria: { acao: 'definir', valor: 'Assinaturas' } })
        }
        await importar(b.db, 'NETFLIX Assinatura')
        await importar(b.db, 'NETFLIX Assinatura')
        const totais = b.sqlite.prepare("SELECT COUNT(*) n, SUM(valor_principal_centavos) soma, GROUP_CONCAT(periodo_ano || '-' || periodo_mes) periodos FROM entidade_definitiva").get() as Record<string, unknown>
        const classificadas = (b.sqlite.prepare('SELECT COUNT(*) n FROM classificacao_financeira WHERE categoria IS NOT NULL').get() as { n: number }).n
        return { fatos: await fatos(b.db), totais, classificadas }
      } finally {
        await closeDatabase(b)
        try {
          rmSync(pastaB, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
        } catch {
          /* handle do SQLite no Windows; pasta descartável */
        }
      }
    }
    const sem = await base(false)
    const com = await base(true)
    expect(com.fatos).toEqual(sem.fatos)
    expect(com.totais).toEqual(sem.totais)
    expect(sem.classificadas).toBe(0)
    expect(com.classificadas).toBe(3) // só a classificação muda: 1 digitada + 2 aprendidas
  })

  it('correção + aprendizado são atômicos: falha ao gravar o conhecimento desfaz a correção da ocorrência', async () => {
    const primeira = await importar(opened.db, 'NETFLIX Assinatura')
    opened.sqlite.exec('DROP TABLE regra_aprendida_classificacao_transacao_historico')
    await expect(corrigir(primeira, ASSINATURAS)).rejects.toBeDefined()
    expect(classificacao(primeira)).toBeUndefined()
    expect(await listarRegras(opened.db)).toHaveLength(0)
  })

  it('versão desatualizada recusa a correção e não toca o conhecimento', async () => {
    const primeira = await importar(opened.db, 'NETFLIX Assinatura')
    const r = await corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: primeira, versaoEsperada: 7, categoria: { acao: 'definir', valor: 'Lazer' }, subcategoria: { acao: 'definir', valor: 'Assinaturas' } })
    expect(r).toMatchObject({ sucesso: false, motivo: 'conflito_versao' })
    expect(await listarRegras(opened.db)).toHaveLength(0)
  })

  it('repetir a mesma correção (sem mudança efetiva) não ensina nem confirma', async () => {
    const primeira = await importar(opened.db, 'NETFLIX Assinatura')
    await corrigir(primeira, ASSINATURAS)
    const antes = await regraUnica()
    expect(await corrigir(primeira, ASSINATURAS)).toMatchObject({ alterado: false, aprendizado: 'nenhum' })
    expect((await regraUnica()).versao).toBe(antes.versao)
  })
})
