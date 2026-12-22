import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { aplicarClassificacaoPorRegra } from '../../app/application/classificar-por-regra.js'
import { corrigirClassificacao, obterOrigemClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarRegrasParaCorrespondencia } from '../../app/persistence/repositorio-regras.js'

/**
 * O motor real (`aplicarClassificacaoPorRegra`) com a correspondência SELETIVA, em banco descartável e dados 100% sintéticos
 * bloqueio por conflito comprovado, específica prevalece, palavra genérica e revisão comprovada rebaixadas, chave curta por palavra inteira,
 * categoria de Receitas nunca numa saída (estorno × compra parcelada) e decisão manual preservada.
 */
let tempDir: string
let opened: OpenedDatabase
let seq = 0

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-seletiva-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  try {
    if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (e) {
    console.warn('[teste] não foi possível limpar ' + tempDir + ': ' + (e as Error).message)
  }
})

function regra(chave: string, categoria: string, subcategoria: string, estado: 'ativa' | 'necessita_revisao' = 'ativa', motivo: string | null = null): void {
  const agora = '2026-03-01T00:00:00.000Z'
  opened.sqlite
    .prepare('INSERT INTO regra_categorizacao (palavra_chave, chave_normalizada, categoria, subcategoria, estado, motivo_revisao, versao, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)')
    .run(chave, chave.trim().toLowerCase().replace(/\s+/g, ' '), categoria, subcategoria, estado, motivo, agora, agora)
}

/** Lançamento Banco A (extrato): centavos < 0 = saída; > 0 = entrada. */
function lancamento(descricao: string, centavos: number): number {
  const agora = '2026-03-01T00:00:00.000Z'
  const doc = `doc-seletiva-${++seq}`
  opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run(doc, agora, `${doc}.xlsx`)
  const proc = Number(opened.sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'x', 'transacoes', 1, ?)").run(doc, agora).lastInsertRowid)
  const reg = Number(opened.sqlite.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'x', 0, '{}', '{}', ?)").run(proc, agora).lastInsertRowid)
  const item = Number(opened.sqlite.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'lancamento-banco-a', '{}', ?)").run(reg, agora).lastInsertRowid)
  const payload = JSON.stringify({ data: '2026-03-10', descricaoLancamento: descricao, detalheLancamento: null, identificadorDocumentoBanco: null, direcaoDeclarada: null })
  return Number(opened.sqlite.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'transacao', ?, ?, ?, 2026, 3)").run(item, centavos, payload, agora).lastInsertRowid)
}

const classificacao = (id: number) =>
  opened.sqlite.prepare('SELECT categoria, subcategoria, origem FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id) as { categoria: string | null; subcategoria: string | null; origem: string | null } | undefined
const alvoDe = (id: number) => {
  const c = classificacao(id)
  return c?.categoria ? `${c.categoria}/${c.subcategoria}` : null
}
const classificar = (id: number) => aplicarClassificacaoPorRegra(opened.db, id)

describe('Estorno × compra parcelada (categoria de Receitas nunca numa saída)', () => {
  it('a mesma regra de estorno classifica a ENTRADA e é barrada na SAÍDA da mesma loja', async () => {
    regra('loja sintetica', 'Receitas', 'Restituições, Estornos e Devoluções')
    const estorno = lancamento('LOJA SINTETICA', 5000)
    const compra = lancamento('LOJA SINTETICA', -5000)
    await classificar(estorno)
    await classificar(compra)
    expect(alvoDe(estorno)).toBe('Receitas/Restituições, Estornos e Devoluções')
    expect(alvoDe(compra)).toBeNull()
  })

  it('despesa numa saída continua automática (o guarda é só para Receitas)', async () => {
    regra('loja sintetica', 'Casa', 'Manutenção')
    const compra = lancamento('LOJA SINTETICA', -5000)
    await classificar(compra)
    expect(alvoDe(compra)).toBe('Casa/Manutenção')
  })
})

describe('Bloqueio seletivo por conflito comprovado', () => {
  it('revisão por divergência, mais específica, com alvo na taxonomia → bloqueia (fica para decisão)', async () => {
    regra('nome sintetico', 'Despesas das Meninas', 'Mesada')
    regra('pix enviado nome sintetico', 'Despesas das Meninas', 'Roupas', 'necessita_revisao', 'keyword_conflitante')
    const id = lancamento('PIX ENVIADO NOME SINTETICO', -10000)
    const r = await classificar(id)
    expect(r).toMatchObject({ tipo: 'nao_aplicado', motivo: 'conflito' })
    expect(alvoDe(id)).toBeNull()
  })

  it('"Analisar" do usuário bloqueia', async () => {
    regra('obra sintetica', 'Casa', 'Manutenção')
    regra('obra sintetica', 'Investimento', 'Analisar', 'necessita_revisao', 'placeholder')
    const id = lancamento('OBRA SINTETICA LTDA', -10000)
    expect(await classificar(id)).toMatchObject({ tipo: 'nao_aplicado', motivo: 'conflito' })
  })

  it('revisão por alvo fora da plano de contas NÃO bloqueia', async () => {
    regra('nome sintetico', 'Despesas das Meninas', 'Mesada')
    regra('pix enviado nome sintetico', 'Pagamentos Diversos', 'Transferências', 'necessita_revisao', 'categoria_fora_do_plano')
    const id = lancamento('PIX ENVIADO NOME SINTETICO', -10000)
    await classificar(id)
    expect(alvoDe(id)).toBe('Despesas das Meninas/Mesada')
  })

  it('PIX/TED: a regra mais longa NÃO prevalece sobre o nome da pessoa — mesma contraparte com duas finalidades fica pendente', async () => {
    regra('nome sintetico', 'Pagamento de Cartões', 'Pagamento de Cartões')
    regra('pix recebido nome sintetico', 'Receitas', 'Cotas Imóveis')
    const id = lancamento('PIX RECEBIDO NOME SINTETICO', 20000)
    expect(await classificar(id)).toMatchObject({ tipo: 'nao_aplicado', motivo: 'conflito' })
    expect(alvoDe(id)).toBeNull()
  })

  it('específica prevalece: "uber eats" vence "uber"', async () => {
    regra('uber', 'Transporte', 'Táxi')
    regra('uber eats', 'Alimentação', 'Restaurante')
    const eats = lancamento('UBER EATS SP', -3000)
    const corrida = lancamento('UBER* TRIP', -3000)
    await classificar(eats)
    await classificar(corrida)
    expect(alvoDe(eats)).toBe('Alimentação/Restaurante')
    expect(alvoDe(corrida)).toBe('Transporte/Táxi')
  })
})

describe('Palavras genéricas, revisão comprovada e chave curta', () => {
  it('regra ATIVA que é palavra genérica ("boleto", "pagamento de boleto", "99") não classifica sozinha', async () => {
    regra('boleto', 'Despesas Diversas', 'Doação')
    regra('pagamento de boleto', 'Pagamento de Cartões', 'Pagamento de Cartões')
    regra('99', 'Despesas das Meninas', 'Transporte')
    const a = lancamento('PAGAMENTO DE BOLETO OUTROS BANCOS', -10000)
    const b = lancamento('PAYAPP 99 RECARGA', -2000)
    await classificar(a)
    await classificar(b)
    expect(alvoDe(a)).toBeNull()
    expect(alvoDe(b)).toBeNull()
  })

  it('"azul" (revisão comprovada) não classifica o posto de combustível', async () => {
    regra('azul', 'Lazer e Viagens', 'Passagens Aéreas')
    const id = lancamento('AUTO POSTO MAR AZUL', -15000)
    await classificar(id)
    expect(alvoDe(id)).toBeNull()
  })

  it('chave curta só como palavra inteira', async () => {
    regra('uber', 'Transporte', 'Táxi')
    const dentro = lancamento('POSTO UBERABA CENTRO', -8000)
    const palavra = lancamento('UBER* TRIP', -8000)
    await classificar(dentro)
    await classificar(palavra)
    expect(alvoDe(dentro)).toBeNull()
    expect(alvoDe(palavra)).toBe('Transporte/Táxi')
  })

  it('leitura combinada: genérica e comprovada saem das ativas e entram em revisão com o motivo', async () => {
    regra('boleto', 'Despesas Diversas', 'Doação')
    regra('azul', 'Lazer e Viagens', 'Passagens Aéreas')
    regra('farmacia teste', 'Saúde', 'Farmácia')
    const { ativas, emRevisao } = await listarRegrasParaCorrespondencia(opened.db)
    expect(ativas.map((r) => r.chaveNormalizada)).toEqual(['farmacia teste'])
    expect(emRevisao.map((r) => [r.chaveNormalizada, ...r.motivos]).sort()).toEqual([['azul', 'revisao_comprovada'], ['boleto', 'palavra_generica']])
  })
})

describe('Decisão manual preservada', () => {
  it('uma classificação manual nunca é sobrescrita pelo motor, mesmo com regra casando', async () => {
    regra('loja sintetica', 'Casa', 'Manutenção')
    const id = lancamento('LOJA SINTETICA', -5000)
    const origem = await obterOrigemClassificacao(opened.db, id)
    await corrigirClassificacao(opened.db, id, origem.versao, { categoria: { acao: 'definir', valor: 'Lazer' }, subcategoria: { acao: 'definir', valor: 'Viagem' } }, { origem: 'manual' })
    const r = await classificar(id)
    expect(r).toMatchObject({ tipo: 'nao_aplicado', motivo: 'classificacao_manual_existente' })
    expect(alvoDe(id)).toBe('Lazer/Viagem')
    expect(classificacao(id)!.origem).toBe('manual')
  })
})

describe('Coincidência frágil não classifica', () => {
  it('palavra de investimento dentro de outro nome fica sem classificação e continua despesa', async () => {
    regra('nomex', 'Investimento', 'Cotas de Imóveis')
    regra('zelta', 'Casa', 'Manutenção')
    const marca = lancamento('NOMEX KORZ', -46500)
    const trecho = lancamento('REZELTA AUTOMOTIVA', -5000)
    const legitima = lancamento('ZELTA RECIFE', -5000)
    for (const x of [marca, trecho, legitima]) await classificar(x)
    expect(alvoDe(marca)).toBeNull()
    expect(alvoDe(trecho)).toBeNull()
    expect(alvoDe(legitima)).toBe('Casa/Manutenção')
  })
})
