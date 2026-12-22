import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import {
  listarRegras,
  obterRegraPorIdentidade,
  registrarDecisao,
  registrarDecisaoNaTransacao,
  RegraAprendidaTransacaoInvalidaError
} from '../../app/persistence/repositorio-regra-aprendida-transacao.js'
import { aplicarCorrecaoClassificacaoNaTransacao, corrigirClassificacao, obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { derivarPadrao, resolverRegra, type Alvo, type DecisaoHumana, type EventoParaAprendizado, type PadraoAprendivel } from '../../app/domain/aprendizado-classificacao-transacao.js'

/**
 * S2 — persistência da regra aprendida de TRANSAÇÃO: migration 29, estados candidata/ativa/suspensa/desativada, contador de correções,
 * evidências append-only, histórico, exceções, proveniência, versão otimista, atomicidade e reinício. Sintético; sem aplicar regra a evento.
 */
let pasta: string
let dbPath: string
let opened: OpenedDatabase
let seq = 0
beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-regra-transacao-'))
  dbPath = path.join(pasta, 'aureon.db')
  opened = openDatabase(dbPath)
})
afterEach(async () => {
  await closeDatabase(opened)
  try {
    if (existsSync(pasta)) rmSync(pasta, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (e) {
    console.warn(`[teste] não foi possível limpar ${pasta}: ${(e as Error).message}`) // handle do SQLite no Windows; pasta descartável
  }
})

const q = <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => opened.sqlite.prepare(sql).all(...p) as T[]
const um = <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => opened.sqlite.prepare(sql).get(...p) as T
const contar = (t: string) => um<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`).n

/** Cria uma entidade_definitiva real (cadeia completa, FKs ligadas) e devolve o id. */
function novaEntidade(): number {
  const agora = '2026-01-01T00:00:00.000Z'
  const doc = `doc-${++seq}`
  opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run(doc, agora, `${doc}.pdf`)
  const proc = Number(opened.sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'c6-fatura', 'transacoes', 1, ?)").run(doc, agora).lastInsertRowid)
  const reg = Number(opened.sqlite.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'c6-fatura-corrente', 0, '{}', '{}', ?)").run(proc, agora).lastInsertRowid)
  const item = Number(opened.sqlite.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'lancamento-fatura-c6', '{}', ?)").run(reg, agora).lastInsertRowid)
  return Number(opened.sqlite.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'transacao', 1000, '{}', ?, 2026, 1)").run(item, agora).lastInsertRowid)
}

const ev = (descricao: string, o: Partial<EventoParaAprendizado> = {}): EventoParaAprendizado => ({
  origemTipo: 'lancamento-fatura-c6',
  descricao,
  complemento: null,
  fluxoSemTipo: { tipo: 'saida' },
  ...o
})
const padrao = (e: EventoParaAprendizado): PadraoAprendivel => {
  const r = derivarPadrao(e)
  if (!r.elegivel) throw new Error(`inelegível: ${r.motivo}`)
  return r
}
const ALIMENTACAO: Alvo = { categoria: 'Alimentação', subcategoria: 'Restaurantes e Delivery', tipoEconomico: 'Despesa' }
const MORADIA: Alvo = { categoria: 'Moradia', subcategoria: 'Aluguel', tipoEconomico: 'Despesa' }
const TRANSPORTE: Alvo = { categoria: 'Transporte', subcategoria: 'Aplicativos e Táxi', tipoEconomico: 'Despesa' }
const OUTRA: Alvo = { categoria: 'Lazer', subcategoria: 'Assinaturas', tipoEconomico: 'Despesa' }

/** Status resultante (apenas em resultado de sucesso). */
const status = (r: Awaited<ReturnType<typeof registrarDecisao>>) => (r.sucesso ? r.status : 'conflito')
/** Aplica uma decisão lendo a versão atual da regra (como o chamador real faria). */
async function decidir(p: PadraoAprendivel, decisao: DecisaoHumana) {
  const atual = await obterRegraPorIdentidade(opened.db, p)
  return registrarDecisao(opened.db, { padrao: p, decisao, versaoEsperada: atual?.versao ?? 0 })
}
const ensino = (entidadeId: number, alvo: Alvo, p: PadraoAprendivel, aplicadaPelaRegra = false): DecisaoHumana => ({ tipo: 'ensino', eventoId: String(entidadeId), alvo, variaveis: p.variaveis, aplicadaPelaRegra })

describe('S2 — migration 29 e restrições estruturais', () => {
  it('cria as 4 tabelas e as colunas de proveniência em classificacao_financeira', () => {
    const tabelas = q<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((t) => t.name)
    for (const t of ['regra_aprendida_classificacao_transacao', 'regra_aprendida_classificacao_transacao_evidencia', 'regra_aprendida_classificacao_transacao_historico', 'regra_aprendida_classificacao_transacao_excecao']) expect(tabelas).toContain(t)
    const colunas = q<{ name: string }>('PRAGMA table_info(classificacao_financeira)').map((c) => c.name)
    expect(colunas).toContain('regra_aprendida_transacao_id')
    expect(colunas).toContain('regra_aprendida_transacao_versao_aplicada')
  })

  it('CHECKs impedem estado incoerente e UNIQUE impede identidade duplicada', () => {
    const inserir = (o: Record<string, unknown> = {}) => {
      const v = { origem_tipo: 'lancamento-fatura-c6', sentido: 'saida', modo_chave: 'exata', chave_normalizada: 'x loja', nivel: 'N1', transferencia: 0, status: 'ativa', motivo_suspensao: null, categoria: 'A', subcategoria: 'B', tipo_economico: null, ...o }
      opened.sqlite
        .prepare(`INSERT INTO regra_aprendida_classificacao_transacao (origem_tipo, sentido, modo_chave, chave_normalizada, nivel, transferencia, status, motivo_suspensao, categoria, subcategoria, tipo_economico, criado_em, atualizado_em) VALUES (@origem_tipo, @sentido, @modo_chave, @chave_normalizada, @nivel, @transferencia, @status, @motivo_suspensao, @categoria, @subcategoria, @tipo_economico, 'a', 'a')`)
        .run(v)
    }
    inserir()
    expect(() => inserir()).toThrow(/UNIQUE/) // mesma identidade
    inserir({ sentido: 'entrada' }) // outro sentido: outra identidade
    inserir({ origem_tipo: 'lancamento-fatura-itau' }) // outra origem: outra identidade
    expect(() => inserir({ chave_normalizada: 'y', status: 'foo' })).toThrow(/CHECK/)
    expect(() => inserir({ chave_normalizada: 'y', status: 'suspensa', motivo_suspensao: null })).toThrow(/CHECK/) // suspensa exige motivo
    expect(() => inserir({ chave_normalizada: 'y', status: 'ativa', motivo_suspensao: 'divergencia' })).toThrow(/CHECK/) // motivo só em suspensa
    expect(() => inserir({ chave_normalizada: 'y', modo_chave: 'modelo', nivel: 'N1' })).toThrow(/CHECK/) // modelo ⇔ N3
    expect(() => inserir({ chave_normalizada: 'y', tipo_economico: 'Receita' })).toThrow(/CHECK/) // Receita com saída
    expect(() => inserir({ chave_normalizada: 'y', tipo_economico: 'Estorno' })).toThrow(/CHECK/) // tipo estrutural nunca
    expect(() => inserir({ chave_normalizada: 'y', status: 'desativada' })).not.toThrow() // desativada é válido
  })
})

describe('S2 — N1, N2 e N3 persistidos', () => {
  it('N1: a 1ª decisão cria regra ATIVA com evidência vigente e histórico; o estado reidratado é aplicável pelo resolver do domínio', async () => {
    const e1 = novaEntidade()
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    const r = await decidir(p, ensino(e1, ALIMENTACAO, p))
    expect(r).toMatchObject({ sucesso: true, alterado: true, efeito: 'criada-ativa', versao: 1, status: 'ativa' })
    expect(um('SELECT status, correcoes, versao, nivel FROM regra_aprendida_classificacao_transacao')).toEqual({ status: 'ativa', correcoes: 0, versao: 1, nivel: 'N1' })
    expect(q('SELECT entidade_definitiva_id e, vigente v FROM regra_aprendida_classificacao_transacao_evidencia')).toEqual([{ e: e1, v: 1 }])
    expect(q('SELECT efeito, status_anterior sa, status_novo sn, origem_entidade_definitiva_id o FROM regra_aprendida_classificacao_transacao_historico')).toEqual([{ efeito: 'criada-ativa', sa: null, sn: 'ativa', o: e1 }])
    const estados = (await listarRegras(opened.db)).map((x) => x.estado)
    expect(resolverRegra(ev('loja   sintetica alfa'), estados)).toMatchObject({ tipo: 'aplicar', alvo: ALIMENTACAO })
    expect(resolverRegra(ev('LOJA SINTETICA ALFA EXPRESS'), estados)).toMatchObject({ motivo: 'sem-regra' })
  })

  it('N2: 1ª decisão = candidata (não aplicável); 2ª em OUTRA entidade confirma; a MESMA entidade repetida não muda nada (sem versão nova)', async () => {
    const [e1, e2] = [novaEntidade(), novaEntidade()]
    const p = padrao(ev('PIX ENVIADO PARA JOAO SILVA', { origemTipo: 'lancamento-santander' }))
    expect(await decidir(p, ensino(e1, MORADIA, p))).toMatchObject({ efeito: 'criada-candidata' })
    const repetida = await decidir(p, ensino(e1, MORADIA, p))
    expect(repetida).toMatchObject({ sucesso: true, alterado: false, versao: 1 })
    expect(contar('regra_aprendida_classificacao_transacao_historico')).toBe(1)
    expect(resolverRegra(ev('PIX ENVIADO PARA JOAO SILVA', { origemTipo: 'lancamento-santander' }), (await listarRegras(opened.db)).map((x) => x.estado))).toMatchObject({ motivo: 'candidata' })
    expect(await decidir(p, ensino(e2, MORADIA, p))).toMatchObject({ efeito: 'candidata-confirmada', versao: 2, status: 'ativa' })
  })

  it('N3: repetir o MESMO identificador não confirma; identificador diferente confirma (parte variável persistida na evidência)', async () => {
    const [e1, e2, e3] = [novaEntidade(), novaEntidade(), novaEntidade()]
    const p1 = padrao(ev('UBER *TRIP 1234'))
    const p2 = padrao(ev('UBER *TRIP 5678'))
    await decidir(p1, ensino(e1, TRANSPORTE, p1))
    expect(status(await decidir(p1, ensino(e2, TRANSPORTE, p1)))).toBe('candidata') // mesmo identificador
    expect(status(await decidir(p2, ensino(e3, TRANSPORTE, p2)))).toBe('ativa') // identificador diferente
    expect(q<{ v: string }>('SELECT variaveis_json v FROM regra_aprendida_classificacao_transacao_evidencia ORDER BY id').map((x) => JSON.parse(x.v))).toEqual([['1234'], ['1234'], ['5678']])
  })
})

describe('S2 — correções, suspensão, exceção, desativação e reativação', () => {
  it('1ª correção atualiza o alvo (contador 1); a volta ao alvo anterior suspende (motivo segunda-correcao); evidências e histórico preservados, nada apagado', async () => {
    const [e1, e2, e3] = [novaEntidade(), novaEntidade(), novaEntidade()]
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    await decidir(p, ensino(e1, ALIMENTACAO, p))
    expect(await decidir(p, ensino(e2, MORADIA, p, true))).toMatchObject({ efeito: 'regra-atualizada', status: 'ativa', versao: 2 })
    expect(um('SELECT correcoes, categoria FROM regra_aprendida_classificacao_transacao')).toEqual({ correcoes: 1, categoria: 'Moradia' })
    expect(await decidir(p, ensino(e3, ALIMENTACAO, p, true))).toMatchObject({ efeito: 'suspensa-segunda-correcao', status: 'suspensa', versao: 3 })
    expect(um('SELECT status, motivo_suspensao m, correcoes FROM regra_aprendida_classificacao_transacao')).toEqual({ status: 'suspensa', m: 'segunda-correcao', correcoes: 2 })
    // evidências: as superadas continuam lá (vigente = 0), nada foi apagado
    expect(contar('regra_aprendida_classificacao_transacao_evidencia')).toBe(3)
    expect(q<{ v: number }>('SELECT vigente v FROM regra_aprendida_classificacao_transacao_evidencia ORDER BY id').map((x) => x.v)).toEqual([0, 1, 1]) // e1 superada pela 1ª correção; e2 e e3 formam o conjunto vigente da suspensão
    expect(q<{ e: string }>('SELECT efeito e FROM regra_aprendida_classificacao_transacao_historico ORDER BY id').map((x) => x.e)).toEqual(['criada-ativa', 'regra-atualizada', 'suspensa-segunda-correcao'])
    expect(resolverRegra(ev('LOJA SINTETICA ALFA'), (await listarRegras(opened.db)).map((x) => x.estado))).toMatchObject({ motivo: 'suspensa' })
  })

  it('refazer a MESMA ocorrência que originou a regra NÃO consome correção', async () => {
    const e1 = novaEntidade()
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    await decidir(p, ensino(e1, ALIMENTACAO, p))
    expect(await decidir(p, ensino(e1, MORADIA, p))).toMatchObject({ efeito: 'regra-atualizada', status: 'ativa' })
    expect(um('SELECT correcoes, categoria FROM regra_aprendida_classificacao_transacao')).toEqual({ correcoes: 0, categoria: 'Moradia' })
    expect(q<{ v: number }>('SELECT vigente v FROM regra_aprendida_classificacao_transacao_evidencia ORDER BY id').map((x) => x.v)).toEqual([0, 1])
  })

  it('divergência em outra ocorrência suspende; decisões compatíveis posteriores NÃO reativam; só a reativação humana explícita', async () => {
    const [e1, e2, e3, e4, e5] = [novaEntidade(), novaEntidade(), novaEntidade(), novaEntidade(), novaEntidade()]
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    await decidir(p, ensino(e1, ALIMENTACAO, p))
    expect(await decidir(p, ensino(e2, MORADIA, p))).toMatchObject({ efeito: 'suspensa-divergencia', status: 'suspensa' })
    for (const e of [e3, e4]) expect(status(await decidir(p, ensino(e, MORADIA, p)))).toBe('suspensa')
    expect(await decidir(p, { tipo: 'reativacao', eventoId: String(e5), alvo: MORADIA, variaveis: [] })).toMatchObject({ efeito: 'reativada', status: 'ativa' })
    expect(um('SELECT status, motivo_suspensao m, correcoes, categoria FROM regra_aprendida_classificacao_transacao')).toEqual({ status: 'ativa', m: null, correcoes: 0, categoria: 'Moradia' })
  })

  it('"Só desta vez": tabela própria; não altera regra, contador, evidência, histórico nem versão; não confirma candidata; idempotente', async () => {
    const [e1, e2, ex] = [novaEntidade(), novaEntidade(), novaEntidade()]
    const p = padrao(ev('PIX ENVIADO PARA JOAO SILVA', { origemTipo: 'lancamento-santander' }))
    // sem regra: registra a exceção, não cria candidata
    await decidir(p, { tipo: 'excecao', eventoId: String(ex) })
    expect(contar('regra_aprendida_classificacao_transacao')).toBe(0)
    expect(um('SELECT regra_id r FROM regra_aprendida_classificacao_transacao_excecao')).toEqual({ r: null })
    // com candidata: não confirma
    await decidir(p, ensino(e1, MORADIA, p))
    const antes = { regra: um('SELECT * FROM regra_aprendida_classificacao_transacao'), ev: contar('regra_aprendida_classificacao_transacao_evidencia'), hist: contar('regra_aprendida_classificacao_transacao_historico') }
    const e3 = novaEntidade()
    await decidir(p, { tipo: 'excecao', eventoId: String(e3) })
    await decidir(p, { tipo: 'excecao', eventoId: String(e3) }) // idempotente
    expect(um('SELECT * FROM regra_aprendida_classificacao_transacao')).toEqual(antes.regra) // inclusive versao e atualizado_em
    expect(contar('regra_aprendida_classificacao_transacao_evidencia')).toBe(antes.ev)
    expect(contar('regra_aprendida_classificacao_transacao_historico')).toBe(antes.hist)
    expect(contar('regra_aprendida_classificacao_transacao_excecao')).toBe(2)
    expect(um<{ r: number }>('SELECT regra_id r FROM regra_aprendida_classificacao_transacao_excecao WHERE entidade_definitiva_id = ?', e3).r).toBe(um<{ id: number }>('SELECT id FROM regra_aprendida_classificacao_transacao').id)
    expect(um<{ status: string }>('SELECT status FROM regra_aprendida_classificacao_transacao').status).toBe('candidata')
    // e uma exceção numa regra ATIVA não a suspende nem conta como correção
    await decidir(p, ensino(e2, MORADIA, p))
    const ativa = um('SELECT status, correcoes, versao FROM regra_aprendida_classificacao_transacao')
    await decidir(p, { tipo: 'excecao', eventoId: String(novaEntidade()) })
    expect(um('SELECT status, correcoes, versao FROM regra_aprendida_classificacao_transacao')).toEqual(ativa)
  })

  it('lote nunca conta: não escreve nada', async () => {
    const [e1, el] = [novaEntidade(), novaEntidade()]
    const p = padrao(ev('PIX ENVIADO PARA JOAO SILVA', { origemTipo: 'lancamento-santander' }))
    await decidir(p, ensino(e1, MORADIA, p))
    const antes = um('SELECT * FROM regra_aprendida_classificacao_transacao')
    await decidir(p, { tipo: 'lote', eventoId: String(el), alvo: MORADIA })
    expect(um('SELECT * FROM regra_aprendida_classificacao_transacao')).toEqual(antes)
    expect(contar('regra_aprendida_classificacao_transacao_evidencia')).toBe(1)
  })

  it('desativação (esquecer): inaplicável, histórico/evidências preservados, decisões posteriores não reativam; reativação explícita reativa', async () => {
    const [e1, e2, e3, e4] = [novaEntidade(), novaEntidade(), novaEntidade(), novaEntidade()]
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    await decidir(p, ensino(e1, ALIMENTACAO, p))
    expect(await decidir(p, { tipo: 'desativacao' })).toMatchObject({ efeito: 'desativada', status: 'desativada' })
    expect(resolverRegra(ev('LOJA SINTETICA ALFA'), (await listarRegras(opened.db)).map((x) => x.estado))).toMatchObject({ motivo: 'desativada' })
    for (const e of [e2, e3]) expect(status(await decidir(p, ensino(e, ALIMENTACAO, p)))).toBe('desativada')
    expect(await decidir(p, { tipo: 'desativacao' })).toMatchObject({ alterado: false }) // já desativada
    expect(await decidir(p, { tipo: 'reativacao', eventoId: String(e4), alvo: ALIMENTACAO, variaveis: [] })).toMatchObject({ efeito: 'reativada', status: 'ativa' })
    expect(contar('regra_aprendida_classificacao_transacao')).toBe(1) // a linha nunca foi removida
    expect(q<{ e: string }>('SELECT efeito e FROM regra_aprendida_classificacao_transacao_historico ORDER BY id').map((x) => x.e)).toEqual(['criada-ativa', 'desativada', 'evidencia-registrada', 'evidencia-registrada', 'reativada'])
  })

  it('nenhuma exclusão automática: após uma história longa, contagens só crescem e nenhuma tabela perde linha', async () => {
    const ids = Array.from({ length: 7 }, () => novaEntidade())
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    const tabelas = ['regra_aprendida_classificacao_transacao', 'regra_aprendida_classificacao_transacao_evidencia', 'regra_aprendida_classificacao_transacao_historico']
    let anterior = tabelas.map(contar)
    const passos: DecisaoHumana[] = [
      ensino(ids[0]!, ALIMENTACAO, p), ensino(ids[1]!, MORADIA, p, true), ensino(ids[2]!, OUTRA, p, true), { tipo: 'desativacao' },
      { tipo: 'reativacao', eventoId: String(ids[3]!), alvo: ALIMENTACAO, variaveis: [] }, ensino(ids[4]!, ALIMENTACAO, p), ensino(ids[5]!, MORADIA, p)
    ]
    for (const d of passos) {
      await decidir(p, d)
      const agora = tabelas.map(contar)
      agora.forEach((n, i) => expect(n).toBeGreaterThanOrEqual(anterior[i]!))
      anterior = agora
    }
  })
})

describe('S2 — reinício, concorrência, atomicidade e proveniência', () => {
  it('reinício: fechar e reabrir o banco reidrata exatamente o mesmo estado (inclusive evidências vigentes e contador)', async () => {
    const [e1, e2] = [novaEntidade(), novaEntidade()]
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    await decidir(p, ensino(e1, ALIMENTACAO, p))
    await decidir(p, ensino(e2, MORADIA, p, true))
    const antes = await listarRegras(opened.db)
    await closeDatabase(opened)
    opened = openDatabase(dbPath)
    expect(await listarRegras(opened.db)).toEqual(antes)
    expect(antes[0]!.estado).toMatchObject({ status: 'ativa', correcoes: 1, alvo: MORADIA })
    expect(antes[0]!.estado.evidencias).toHaveLength(1)
  })

  it('concorrência: decisão com versão desatualizada é recusada sem escrever nada (inclusive criação concorrente)', async () => {
    const [e1, e2, e3] = [novaEntidade(), novaEntidade(), novaEntidade()]
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    await registrarDecisao(opened.db, { padrao: p, decisao: ensino(e1, ALIMENTACAO, p), versaoEsperada: 0 })
    const criacaoConcorrente = await registrarDecisao(opened.db, { padrao: p, decisao: ensino(e2, MORADIA, p), versaoEsperada: 0 })
    expect(criacaoConcorrente).toEqual({ sucesso: false, motivo: 'conflito_versao' })
    const v1 = await registrarDecisao(opened.db, { padrao: p, decisao: ensino(e2, ALIMENTACAO, p), versaoEsperada: 1 })
    expect(v1).toMatchObject({ sucesso: true, versao: 2 })
    const antes = { regra: um('SELECT * FROM regra_aprendida_classificacao_transacao'), ev: contar('regra_aprendida_classificacao_transacao_evidencia'), hist: contar('regra_aprendida_classificacao_transacao_historico') }
    expect(await registrarDecisao(opened.db, { padrao: p, decisao: ensino(e3, MORADIA, p, true), versaoEsperada: 1 })).toEqual({ sucesso: false, motivo: 'conflito_versao' })
    expect(um('SELECT * FROM regra_aprendida_classificacao_transacao')).toEqual(antes.regra)
    expect(contar('regra_aprendida_classificacao_transacao_evidencia')).toBe(antes.ev)
    expect(contar('regra_aprendida_classificacao_transacao_historico')).toBe(antes.hist)
  })

  it('atomicidade: a correção da ocorrência e a regra cometem ou revertem JUNTAS (rollback não deixa regra, evidência, histórico nem classificação)', async () => {
    const e1 = novaEntidade()
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    await expect(
      opened.db.transaction().execute(async (trx) => {
        await aplicarCorrecaoClassificacaoNaTransacao(trx, e1, 0, { categoria: { acao: 'definir', valor: 'Alimentação' }, subcategoria: { acao: 'definir', valor: 'Restaurantes e Delivery' } })
        const r = await registrarDecisaoNaTransacao(trx, { padrao: p, decisao: ensino(e1, ALIMENTACAO, p), versaoEsperada: 0 })
        expect(r).toMatchObject({ sucesso: true, status: 'ativa' })
        throw new Error('falha no meio da transação')
      })
    ).rejects.toThrow('falha no meio')
    expect(contar('regra_aprendida_classificacao_transacao')).toBe(0)
    expect(contar('regra_aprendida_classificacao_transacao_evidencia')).toBe(0)
    expect(contar('regra_aprendida_classificacao_transacao_historico')).toBe(0)
    expect(contar('classificacao_financeira')).toBe(0)
    // e o commit conjunto funciona
    await opened.db.transaction().execute(async (trx) => {
      await aplicarCorrecaoClassificacaoNaTransacao(trx, e1, 0, { categoria: { acao: 'definir', valor: 'Alimentação' }, subcategoria: { acao: 'definir', valor: 'Restaurantes e Delivery' } })
      await registrarDecisaoNaTransacao(trx, { padrao: p, decisao: ensino(e1, ALIMENTACAO, p), versaoEsperada: 0 })
    })
    expect(contar('regra_aprendida_classificacao_transacao')).toBe(1)
    expect(contar('classificacao_financeira')).toBe(1)
  })

  it('proveniência: classificação aplicada por regra aprendida grava o id/versão da regra e continua origem manual; digitada deixa NULL', async () => {
    const [e1, e2] = [novaEntidade(), novaEntidade()]
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    const r = await decidir(p, ensino(e1, ALIMENTACAO, p))
    const acoes = { categoria: { acao: 'definir' as const, valor: 'Alimentação' }, subcategoria: { acao: 'definir' as const, valor: 'Restaurantes e Delivery' } }
    await corrigirClassificacao(opened.db, e2, 0, acoes, { origem: 'manual', regraAprendidaTransacaoId: r.sucesso ? r.regraId! : 0, regraAprendidaTransacaoVersaoAplicada: r.sucesso ? r.versao : 0 })
    await corrigirClassificacao(opened.db, e1, 0, acoes) // digitada
    expect(um('SELECT origem, regra_aprendida_transacao_id r, regra_aprendida_transacao_versao_aplicada v FROM classificacao_financeira WHERE entidade_definitiva_id = ?', e2)).toEqual({ origem: 'manual', r: r.sucesso ? r.regraId : 0, v: 1 })
    expect(um('SELECT origem, regra_aprendida_transacao_id r FROM classificacao_financeira WHERE entidade_definitiva_id = ?', e1)).toEqual({ origem: 'manual', r: null })
    expect((await obterClassificacao(opened.db, e2)).categoria).toBe('Alimentação')
  })

  it('entradas inválidas: eventoId não numérico é erro de programação; identidades distintas (origem/sentido) são regras separadas', async () => {
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    await expect(registrarDecisao(opened.db, { padrao: p, decisao: { tipo: 'ensino', eventoId: 'abc', alvo: ALIMENTACAO, variaveis: [], aplicadaPelaRegra: false }, versaoEsperada: 0 })).rejects.toThrow(RegraAprendidaTransacaoInvalidaError)
    const [e1, e2, e3] = [novaEntidade(), novaEntidade(), novaEntidade()]
    const pItau = padrao(ev('LOJA SINTETICA ALFA', { origemTipo: 'lancamento-fatura-itau' }))
    const pEntrada = padrao(ev('LOJA SINTETICA ALFA', { fluxoSemTipo: { tipo: 'entrada' } }))
    await decidir(p, ensino(e1, ALIMENTACAO, p))
    await decidir(pItau, ensino(e2, MORADIA, pItau))
    await decidir(pEntrada, { ...ensino(e3, { categoria: 'Receitas', subcategoria: 'Salário', tipoEconomico: 'Receita' }, pEntrada) })
    expect(contar('regra_aprendida_classificacao_transacao')).toBe(3)
  })
})

describe('S2 — migration 29 re-executável (schema_migrations rebobinada)', () => {
  const esquema = () => ({
    objetos: q<{ type: string; name: string; sql: string | null }>("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"),
    colunasClassificacao: q('PRAGMA table_info(classificacao_financeira)')
  })
  const contagens = () => Object.fromEntries(['regra_aprendida_classificacao_transacao', 'regra_aprendida_classificacao_transacao_evidencia', 'regra_aprendida_classificacao_transacao_historico', 'regra_aprendida_classificacao_transacao_excecao', 'classificacao_financeira', 'classificacao_historico'].map((t) => [t, contar(t)]))

  it.each([17, 21, 28])('rebobinada para >= %i: reabre sem erro, schema estruturalmente idêntico, dados e histórico preservados, sem duplicar', async (versaoMinima) => {
    const entidade = novaEntidade()
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    await decidir(p, ensino(entidade, ALIMENTACAO, p))
    const outra = novaEntidade()
    await corrigirClassificacao(opened.db, outra, 0, { categoria: { acao: 'definir', valor: 'Alimentação' } }, { origem: 'manual', regraAprendidaTransacaoId: (await listarRegras(opened.db))[0]!.id, regraAprendidaTransacaoVersaoAplicada: 1 })
    const esquemaAntes = esquema()
    const dadosAntes = contagens()
    const regrasAntes = await listarRegras(opened.db)
    const versaoFinal = um<{ v: number }>('SELECT MAX(version) v FROM schema_migrations').v

    // rebobina só a tabela de versões: o esquema físico (inclusive as colunas de proveniência) continua completo
    opened.sqlite.prepare('DELETE FROM schema_migrations WHERE version >= ?').run(versaoMinima)
    await closeDatabase(opened)
    opened = openDatabase(dbPath) // não pode lançar "duplicate column name"

    expect(um<{ v: number }>('SELECT MAX(version) v FROM schema_migrations').v).toBe(versaoFinal)
    expect(esquema()).toEqual(esquemaAntes)
    expect(contagens()).toEqual(dadosAntes)
    expect(await listarRegras(opened.db)).toEqual(regrasAntes)
    expect(q("SELECT name FROM sqlite_master WHERE name LIKE 'idx_regra_aprendida_transacao%'")).toHaveLength(esquemaAntes.objetos.filter((o) => o.name.startsWith('idx_regra_aprendida_transacao')).length)
    // e o aprendizado continua funcional depois da reexecução
    const nova = novaEntidade()
    expect((await decidir(p, ensino(nova, ALIMENTACAO, p))).sucesso).toBe(true)
  })

  it('migração normal 28 → 29: acrescenta as 2 colunas e as 4 tabelas a um banco já na versão 28', async () => {
    opened.sqlite.exec('ALTER TABLE classificacao_financeira DROP COLUMN regra_aprendida_transacao_id')
    opened.sqlite.exec('ALTER TABLE classificacao_financeira DROP COLUMN regra_aprendida_transacao_versao_aplicada')
    for (const t of ['regra_aprendida_classificacao_transacao_excecao', 'regra_aprendida_classificacao_transacao_historico', 'regra_aprendida_classificacao_transacao_evidencia', 'regra_aprendida_classificacao_transacao']) opened.sqlite.exec(`DROP TABLE ${t}`)
    opened.sqlite.prepare('DELETE FROM schema_migrations WHERE version = 29').run()
    await closeDatabase(opened)
    opened = openDatabase(dbPath)
    const colunas = q<{ name: string }>('PRAGMA table_info(classificacao_financeira)').map((c) => c.name)
    expect(colunas).toEqual(expect.arrayContaining(['regra_aprendida_transacao_id', 'regra_aprendida_transacao_versao_aplicada']))
    expect(contar('regra_aprendida_classificacao_transacao')).toBe(0)
    expect(um<{ v: number }>('SELECT MAX(version) v FROM schema_migrations').v).toBe(73)
  })
})
