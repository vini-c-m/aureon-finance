import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { confirmarItemEReavaliar } from '../../app/application/confirmar-item.js'
import { corrigirClassificacaoIpc, obterClassificacaoIpc } from '../../app/application/classificacao.js'
import { consultarPosicoes, consultarMovimentacoes } from '../../app/application/consultas.js'
import { esquecerRegraAprendidaDaListaIpc, listarRegrasAprendidasIpc, reativarRegraAprendidaDaListaIpc } from '../../app/application/regras-aprendidas.js'
import { garantirTaxonomiaPadrao } from '../../app/application/taxonomia-padrao.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarRegras } from '../../app/persistence/repositorio-regra-aprendida-transacao.js'
import { aplicarEscritaRegraAprendidaNaTransacao, registrarRegraAprendida } from '../../app/persistence/repositorio-regra-aprendida-patrimonial.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * S6 — governança do aprendizado: lista (ativa/candidata/suspensa/desativada, Despesa/Receita/Patrimônio), Esquecer, Reativar,
 * reinício, não retroatividade, privacidade da lista e proveniência patrimonial. Sobre a infraestrutura S1–S5 e a patrimonial existente.
 */
let pasta: string
let dbPath: string
let opened: OpenedDatabase
let seq = 0

beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-governanca-'))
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
const definir = (valor: string) => ({ acao: 'definir' as const, valor })
const MERCADO = { categoria: definir('Alimentação'), subcategoria: definir('Mercado') }
const RESTAURANTE = { categoria: definir('Alimentação'), subcategoria: definir('Restaurantes e Delivery') }
const SALARIO = { categoria: definir('Receitas'), subcategoria: definir('Salário') }

async function importar(descricao: string, o: { entrada?: boolean; detalhe?: string } = {}): Promise<number> {
  seq += 1
  const dia = String((seq % 27) + 1).padStart(2, '0')
  const valor = `${o.entrada ? '' : '-'}${100 + seq},${String(seq % 100).padStart(2, '0')}`
  const linha = [`${dia}/03/2026`, descricao, o.detalhe ?? ' ', String(4000 + seq), valor, o.entrada ? 'Entrada' : 'Saída'] as const
  await criarProcessadorComPersistencia(opened.db)(await construirBancoASintetico([LINHA_SALDO_ANTERIOR, linha]))
  const itens = await buscarItensPropostos(opened.db)
  const itemPropostoId = itens[itens.length - 1]!.itemPropostoId
  const resultado = await confirmarItemEReavaliar(opened.db, { itemPropostoId })
  if (!resultado.confirmado) throw new Error('setup: item não confirmado')
  return (await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemPropostoId).executeTakeFirstOrThrow()).id
}
async function corrigir(id: number, campos: Record<string, unknown>) {
  const atual = await obterClassificacao(opened.db, id)
  return corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: id, versaoEsperada: atual.versao, ...campos } as Parameters<typeof corrigirClassificacaoIpc>[1])
}
const classificacao = (id: number) => um<{ categoria: string | null; regra_aprendida_transacao_id: number | null }>('SELECT * FROM classificacao_financeira WHERE entidade_definitiva_id = ?', id)
const lista = () => listarRegrasAprendidasIpc(opened.db)
const porIdentificacao = async (trecho: string) => {
  const item = (await lista()).find((r) => r.identificacao.includes(trecho))
  if (!item) throw new Error(`regra não listada: ${trecho}`)
  return item
}

describe('S6 — lista: estados, domínio, origem e privacidade', () => {
  it('mostra ativa, candidata, suspensa e desativada com o rótulo certo, sem id/versão/JSON/chave normalizada nem valor', async () => {
    await corrigir(await importar('NETFLIX Assinatura'), { ...MERCADO }) // N1 ativa (Despesa)
    await corrigir(await importar('PIX ENVIADO', { detalhe: 'MARIA SOUZA' }), { ...MERCADO }) // N2 candidata
    await corrigir(await importar('SALARIO EMPRESA ALFA', { entrada: true }), { ...SALARIO }) // N1 ativa (Receita)
    const suspensa = await importar('SPOTIFY Premium')
    await corrigir(suspensa, { ...MERCADO })
    const aplicada = await importar('SPOTIFY Premium')
    await corrigir(aplicada, { categoria: definir('Inventada'), subcategoria: definir('X') }) // contradição → suspensa
    await corrigir(await importar('UBER *TRIP 1234'), { ...RESTAURANTE }) // N3 candidata
    const desativada = await importar('PADARIA CENTRAL')
    await corrigir(desativada, { ...MERCADO })
    const aDesativar = await importar('PADARIA CENTRAL')
    expect(classificacao(aDesativar).regra_aprendida_transacao_id).not.toBeNull()
    expect(await esquecerRegraAprendidaDaListaIpc(opened.db, (await porIdentificacao('PADARIA CENTRAL')).ref)).toEqual({ sucesso: true })

    const itens = await lista()
    const por = (t: string) => itens.find((r) => r.identificacao.includes(t))!
    expect(por('NETFLIX')).toMatchObject({ dominio: 'Despesa', estado: 'ativa', categoria: 'Alimentação', subcategoria: 'Mercado', origem: 'Extrato de conta corrente', aguardandoConfirmacao: false, podeEsquecer: true, podeReativar: false })
    expect(por('SALARIO')).toMatchObject({ dominio: 'Receita', estado: 'ativa', categoria: 'Receitas', subcategoria: 'Salário' })
    expect(por('PIX ENVIADO')).toMatchObject({ estado: 'candidata', aguardandoConfirmacao: true, podeEsquecer: false, podeReativar: false })
    expect(por('PIX ENVIADO').identificacao).toBe('PIX ENVIADO · contraparte identificada') // sem o nome da contraparte
    expect(por('PIX ENVIADO').observacao).toContain('Aguardando confirmação')
    expect(por('SPOTIFY')).toMatchObject({ estado: 'suspensa', podeEsquecer: false, podeReativar: true })
    expect(por('SPOTIFY').observacao).toContain('Suspensa')
    expect(por('UBER')).toMatchObject({ estado: 'candidata' })
    expect(por('UBER').identificacao).toBe('UBER *TRIP …') // identificador específico nunca é mostrado como se fosse a regra
    expect(por('PADARIA')).toMatchObject({ estado: 'desativada', podeEsquecer: false, podeReativar: true })

    // Privacidade: nada de id/versão/JSON/chave normalizada/valor/contraparte na carga útil exibível.
    const texto = JSON.stringify(itens.map(({ ref: _ref, ...resto }) => resto))
    expect(texto).not.toMatch(/MARIA SOUZA|maria souza/)
    expect(texto).not.toMatch(/R\$|\d+,\d{2}/)
    expect(texto).not.toMatch(/versao|chave|json|"id"/i)
    for (const item of itens) expect(Object.keys(item).sort()).toEqual(['aguardandoConfirmacao', 'categoria', 'dominio', 'estado', 'identificacao', 'observacao', 'origem', 'podeEsquecer', 'podeReativar', 'ref', 'subcategoria'])
  })
})

describe('S6 — esquecer e reativar (transação)', () => {
  it('esquecer: desativa sem apagar nada e sem tocar o passado; futura não recebe; esquecer só vale para ativa', async () => {
    await corrigir(await importar('NETFLIX Assinatura'), { ...MERCADO })
    const aplicada = await importar('NETFLIX Assinatura')
    const evidencias = um<{ n: number }>('SELECT COUNT(*) n FROM regra_aprendida_classificacao_transacao_evidencia').n
    const { ref } = await porIdentificacao('NETFLIX')

    expect(await esquecerRegraAprendidaDaListaIpc(opened.db, ref)).toEqual({ sucesso: true })
    expect((await listarRegras(opened.db))[0]!.estado.status).toBe('desativada')
    expect(um<{ n: number }>('SELECT COUNT(*) n FROM regra_aprendida_classificacao_transacao_evidencia').n).toBe(evidencias)
    expect(classificacao(aplicada)).toMatchObject({ categoria: 'Alimentação' }) // passado intacto
    expect(classificacao(await importar('NETFLIX Assinatura'))).toBeUndefined()
    expect(await esquecerRegraAprendidaDaListaIpc(opened.db, ref)).toMatchObject({ sucesso: false }) // já desativada
  })

  it('reativar: ato explícito; contador reinicia, evidências/histórico preservados, passado intacto, futuras voltam a usar a regra', async () => {
    await corrigir(await importar('NETFLIX Assinatura'), { ...MERCADO })
    const aplicada = await importar('NETFLIX Assinatura')
    await corrigir(aplicada, { ...RESTAURANTE }) // 1ª correção: atualiza (correcoes 1)
    const segunda = await importar('NETFLIX Assinatura')
    await corrigir(segunda, { categoria: definir('Lazer'), subcategoria: definir('Viagens') }) // 2ª: suspende
    expect((await listarRegras(opened.db))[0]!.estado).toMatchObject({ status: 'suspensa', correcoes: 2 })
    const ocorrenciaDuranteSuspensao = await importar('NETFLIX Assinatura')
    expect(classificacao(ocorrenciaDuranteSuspensao)).toBeUndefined()
    const historico = um<{ n: number }>('SELECT COUNT(*) n FROM regra_aprendida_classificacao_transacao_historico').n

    const { ref, podeReativar } = await porIdentificacao('NETFLIX')
    expect(podeReativar).toBe(true)
    expect(await reativarRegraAprendidaDaListaIpc(opened.db, ref)).toEqual({ sucesso: true })

    const regra = (await listarRegras(opened.db))[0]!
    expect(regra.estado).toMatchObject({ status: 'ativa', correcoes: 0, motivoSuspensao: null })
    expect(um<{ n: number }>('SELECT COUNT(*) n FROM regra_aprendida_classificacao_transacao_historico').n).toBe(historico + 1) // histórico só cresce
    expect(classificacao(ocorrenciaDuranteSuspensao)).toBeUndefined() // não reclassifica o passado
    expect(classificacao(await importar('NETFLIX Assinatura'))).toMatchObject({ categoria: regra.estado.alvo.categoria }) // futuras voltam a usar
  })

  it('reativar uma desativada; candidata NÃO é reativável; reativar não vale para ativa; ref inválida é recusada', async () => {
    await corrigir(await importar('NETFLIX Assinatura'), { ...MERCADO })
    await corrigir(await importar('PIX ENVIADO', { detalhe: 'MARIA SOUZA' }), { ...MERCADO })
    const netflix = await porIdentificacao('NETFLIX')
    const candidata = await porIdentificacao('PIX ENVIADO')
    expect(await reativarRegraAprendidaDaListaIpc(opened.db, netflix.ref)).toMatchObject({ sucesso: false }) // ativa
    expect(await reativarRegraAprendidaDaListaIpc(opened.db, candidata.ref)).toMatchObject({ sucesso: false })
    expect(await esquecerRegraAprendidaDaListaIpc(opened.db, candidata.ref)).toMatchObject({ sucesso: false })
    expect(await esquecerRegraAprendidaDaListaIpc(opened.db, netflix.ref)).toEqual({ sucesso: true })
    expect(await reativarRegraAprendidaDaListaIpc(opened.db, netflix.ref)).toEqual({ sucesso: true })
    expect((await porIdentificacao('NETFLIX')).estado).toBe('ativa')
    expect(await esquecerRegraAprendidaDaListaIpc(opened.db, 'transacao:999')).toMatchObject({ sucesso: false })
    expect(await esquecerRegraAprendidaDaListaIpc(opened.db, "x'; DROP TABLE y;--")).toMatchObject({ sucesso: false })
  })

  it('reinício: estados, lista e aplicação futura sobrevivem; reativar depois do reinício funciona', async () => {
    await corrigir(await importar('NETFLIX Assinatura'), { ...MERCADO })
    await esquecerRegraAprendidaDaListaIpc(opened.db, (await porIdentificacao('NETFLIX')).ref)
    await closeDatabase(opened)
    opened = openDatabase(dbPath)
    expect((await porIdentificacao('NETFLIX')).estado).toBe('desativada')
    expect(classificacao(await importar('NETFLIX Assinatura'))).toBeUndefined()
    expect(await reativarRegraAprendidaDaListaIpc(opened.db, (await porIdentificacao('NETFLIX')).ref)).toEqual({ sucesso: true })
    expect(classificacao(await importar('NETFLIX Assinatura'))).toMatchObject({ categoria: 'Alimentação' })
  })

  it('proveniência continua distinguindo digitada / referência / aprendida na lista de movimentações', async () => {
    const digitada = await importar('NETFLIX Assinatura')
    await corrigir(digitada, { ...MERCADO })
    const aprendida = await importar('NETFLIX Assinatura')
    const movs = await consultarMovimentacoes(opened.db)
    expect(movs.find((m) => m.id === digitada)).toMatchObject({ origem: 'manual', aprendidaDeDecisaoAnterior: false })
    expect(movs.find((m) => m.id === aprendida)).toMatchObject({ origem: 'manual', aprendidaDeDecisaoAnterior: true })
  })
})

describe('S6 — Patrimônio: governança e proveniência', () => {
  const IDENTIDADE = { tipo: 'nomeLivre' as const, nomeNormalizado: 'alfa fundo xp', origemTipo: 'posicao-xp' }
  const FORTE = { tipo: 'forte' as const, codigoNormalizado: 'ALFA3' }

  function posicaoXp(nome: string): number {
    const agora = '2026-03-01T00:00:00.000Z'
    const doc = `doc-pos-${++seq}`
    opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run(doc, agora, `${doc}.pdf`)
    const proc = Number(opened.sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'xp-posicao', 'posicoes', 1, ?)").run(doc, agora).lastInsertRowid)
    const reg = Number(opened.sqlite.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'x', 0, '{}', '{}', ?)").run(proc, agora).lastInsertRowid)
    const item = Number(opened.sqlite.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'posicao-xp', '{}', ?)").run(reg, agora).lastInsertRowid)
    const payload = JSON.stringify({ dataPosicao: '2026-03-01', numeroConta: '1', titularObservado: 'Titular Teste', classeAtivo: 'Alternativos', nomeAtivo: nome, percentualAlocacao: 10, rentabilidadeLiquida: 0, rentabilidadeBruta: 0, valorAplicadoCentavos: null, valorLiquidoCentavos: null })
    return Number(opened.sqlite.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'posicao-observada', 100000, ?, ?, 2026, 3)").run(item, payload, agora).lastInsertRowid)
  }

  it('lista regra patrimonial com o nome reconhecível; esquecer e reativar reaproveitam a infraestrutura patrimonial', async () => {
    await garantirTaxonomiaPadrao(opened.db)
    const posicao = posicaoXp('ALFA FUNDO XP')
    await opened.db.transaction().execute((trx) => aplicarEscritaRegraAprendidaNaTransacao(trx, IDENTIDADE, 0, () => ({ categoria: 'Renda Variável', subcategoria: 'Opções', estado: 'ativa' }), posicao))
    await registrarRegraAprendida(opened.db, FORTE, 0, 'Renda Variável', 'Opções')

    const itens = await lista()
    const nome = itens.find((r) => r.identificacao === 'ALFA FUNDO XP')!
    expect(nome).toMatchObject({ dominio: 'Patrimônio', estado: 'ativa', categoria: 'Renda Variável', subcategoria: 'Opções', origem: 'XP', podeEsquecer: true, podeReativar: false })
    const forte = itens.find((r) => r.identificacao === 'ALFA3')!
    expect(forte).toMatchObject({ dominio: 'Patrimônio', origem: 'Qualquer instituição (código do ativo)' })

    expect(await esquecerRegraAprendidaDaListaIpc(opened.db, nome.ref)).toEqual({ sucesso: true })
    expect(await porIdentificacao('ALFA FUNDO XP')).toMatchObject({ estado: 'desativada', podeEsquecer: false, podeReativar: true })
    expect(um<{ n: number }>("SELECT COUNT(*) n FROM regra_aprendida_classificacao_patrimonial WHERE estado = 'desativada'").n).toBe(1) // linha preservada
    expect(await reativarRegraAprendidaDaListaIpc(opened.db, nome.ref)).toEqual({ sucesso: true })
    expect(await porIdentificacao('ALFA FUNDO XP')).toMatchObject({ estado: 'ativa' })
    expect(await esquecerRegraAprendidaDaListaIpc(opened.db, 'patrimonio:99999')).toMatchObject({ sucesso: false })
  })

  it('posição reaplicada por regra patrimonial expõe origem e proveniência de aprendizado (lista e obter); a manual não', async () => {
    await garantirTaxonomiaPadrao(opened.db)
    const regra = await registrarRegraAprendida(opened.db, IDENTIDADE, 0, 'Renda Variável', 'Opções')
    if (!regra.sucesso) throw new Error('setup')
    const aprendida = posicaoXp('ALFA FUNDO XP')
    const manual = posicaoXp('BETA FUNDO XP')
    const agora = '2026-03-01T00:00:00.000Z'
    const inserir = opened.sqlite.prepare("INSERT INTO classificacao_financeira (entidade_definitiva_id, categoria, subcategoria, origem, versao, atualizado_em, regra_aprendida_patrimonial_id, regra_aprendida_patrimonial_versao_aplicada) VALUES (?, 'Renda Variável', 'Opções', 'manual', 1, ?, ?, ?)")
    inserir.run(aprendida, agora, regra.regraId, regra.versao)
    inserir.run(manual, agora, null, null)

    const posicoes = await consultarPosicoes(opened.db)
    expect(posicoes.find((p) => p.id === aprendida)).toMatchObject({ origem: 'manual', aprendidaDeDecisaoAnterior: true })
    expect(posicoes.find((p) => p.id === manual)).toMatchObject({ origem: 'manual', aprendidaDeDecisaoAnterior: false })
    expect(await obterClassificacaoIpc(opened.db, aprendida)).toMatchObject({ aprendidaDeDecisaoAnterior: true })
    expect(await obterClassificacaoIpc(opened.db, manual)).toMatchObject({ aprendidaDeDecisaoAnterior: false })
  })
})
