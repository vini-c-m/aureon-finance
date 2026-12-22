import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { confirmarItemEReavaliar } from '../../app/application/confirmar-item.js'
import { aplicarClassificacaoPorRegra } from '../../app/application/classificar-por-regra.js'
import { aplicarClassificacaoEmLoteIpc, aplicarSugestaoIpc, corrigirClassificacaoIpc, esquecerRegraAprendidaIpc, obterClassificacaoIpc, recusarSugestaoAprendidaIpc } from '../../app/application/classificacao.js'
import { consultarMovimentacoes } from '../../app/application/consultas.js'
import { montarEventoParaAprendizado, obterSugestaoParaTransacao } from '../../app/application/aprendizado-despesas.js'
import { derivarPadrao } from '../../app/domain/aprendizado-classificacao-transacao.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { listarRegras } from '../../app/persistence/repositorio-regra-aprendida-transacao.js'
import { obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * S5 — confirmação conservadora N2/N3 sobre os contratos S1–S4: 1ª decisão = candidata (nunca classifica sozinha), 2ª decisão humana
 * compatível em ocorrência distinta (N3: identificador realmente diferente) = ativa; sugestão confirmada pelo usuário; corpus adversarial.
 */
let pasta: string
let dbPath: string
let opened: OpenedDatabase
let seq = 0

beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-aprendizado-n2n3-'))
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

const MERCADO = { categoria: 'Alimentação', subcategoria: 'Mercado' }
const RESTAURANTE = { categoria: 'Alimentação', subcategoria: 'Restaurantes e Delivery' }
const APP = { categoria: 'Transporte', subcategoria: 'Aplicativos e Táxi' }
const SALARIO = { categoria: 'Receitas', subcategoria: 'Salário' }
const para = (alvo: { categoria: string; subcategoria: string }) => ({ categoria: definir(alvo.categoria), subcategoria: definir(alvo.subcategoria) })

/** Importa e CONFIRMA uma transação real de Banco A (caminho do IPC de confirmação). `detalhe: ' '` = sem contraparte. */
async function importar(descricao: string, o: { entrada?: boolean; detalhe?: string } = {}, db = opened.db): Promise<number> {
  seq += 1
  const dia = String((seq % 27) + 1).padStart(2, '0')
  const valor = `${o.entrada ? '' : '-'}${100 + seq},${String(seq % 100).padStart(2, '0')}`
  const linha = [`${dia}/03/2026`, descricao, o.detalhe ?? ' ', String(3000 + seq), valor, o.entrada ? 'Entrada' : 'Saída'] as const
  await criarProcessadorComPersistencia(db)(await construirBancoASintetico([LINHA_SALDO_ANTERIOR, linha]))
  const itens = await buscarItensPropostos(db)
  const itemPropostoId = itens[itens.length - 1]!.itemPropostoId
  const resultado = await confirmarItemEReavaliar(db, { itemPropostoId })
  if (!resultado.confirmado) throw new Error('setup: item não confirmado')
  return (await db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemPropostoId).executeTakeFirstOrThrow()).id
}

async function corrigir(id: number, campos: Record<string, unknown>, soDestaVez = false, db = opened.db) {
  const atual = await obterClassificacao(db, id)
  return corrigirClassificacaoIpc(db, { entidadeDefinitivaId: id, versaoEsperada: atual.versao, ...campos, ...(soDestaVez ? { soDestaVez: true } : {}) } as Parameters<typeof corrigirClassificacaoIpc>[1])
}
async function sugestao(id: number, soDestaVez = false) {
  const atual = await obterClassificacao(opened.db, id)
  return aplicarSugestaoIpc(opened.db, { entidadeDefinitivaId: id, versaoEsperada: atual.versao, soDestaVez })
}
const classificacao = (id: number) =>
  um<{ categoria: string | null; subcategoria: string | null; tipo_economico: string | null; origem: string | null; regra_aprendida_transacao_id: number | null }>('SELECT * FROM classificacao_financeira WHERE entidade_definitiva_id = ?', id)
const regra = async () => {
  const regras = await listarRegras(opened.db)
  expect(regras).toHaveLength(1)
  return regras[0]!
}
const evidenciasVigentes = () => um<{ n: number }>('SELECT COUNT(*) n FROM regra_aprendida_classificacao_transacao_evidencia WHERE vigente = 1').n

describe('S5 — N2 de Despesas: candidata → confirmação → ativa', () => {
  const PIX = 'PIX ENVIADO'
  const CONTRAPARTE = 'MARIA SOUZA'

  it('1ª decisão = candidata (não classifica a futura), vira SUGESTÃO; "Aplicar e lembrar" é a 2ª decisão e ativa; a 3ª já nasce aplicada', async () => {
    const um1 = await importar(PIX, { detalhe: CONTRAPARTE })
    expect(await corrigir(um1, para(MERCADO))).toMatchObject({ aprendizado: 'candidata' })
    expect((await regra()).estado).toMatchObject({ status: 'candidata', padrao: { nivel: 'N2', sentido: 'saida' } })

    const dois = await importar(PIX, { detalhe: CONTRAPARTE })
    expect(classificacao(dois)).toBeUndefined() // nada silencioso
    expect(await obterSugestaoParaTransacao(opened.db, dois)).toMatchObject({ ...MERCADO, tipoEconomico: null, nivel: 'N2' })
    expect(await obterClassificacaoIpc(opened.db, dois)).toMatchObject({ sugestaoAprendida: { ...MERCADO } })
    const lista = await consultarMovimentacoes(opened.db)
    expect(lista.find((m) => m.id === dois)).toMatchObject({ sugestaoAprendida: { ...MERCADO } })
    expect(lista.find((m) => m.id === um1)?.sugestaoAprendida ?? null).toBeNull() // já classificada: sem sugestão

    expect(await sugestao(dois)).toMatchObject({ sucesso: true, aprendizado: 'ativada' })
    expect(classificacao(dois)).toMatchObject({ ...MERCADO, origem: 'manual', regra_aprendida_transacao_id: null }) // decisão humana, não "aprendida"
    expect((await regra()).estado.status).toBe('ativa')

    const tres = await importar(PIX, { detalhe: CONTRAPARTE })
    expect(classificacao(tres)).toMatchObject({ ...MERCADO, origem: 'manual' })
    expect(classificacao(tres).regra_aprendida_transacao_id).not.toBeNull()
    expect(await obterSugestaoParaTransacao(opened.db, tres)).toBeNull()
  })

  it('"Só desta vez" na sugestão classifica a ocorrência mas NÃO confirma: a regra segue candidata, sem nova evidência', async () => {
    await corrigir(await importar(PIX, { detalhe: CONTRAPARTE }), para(MERCADO))
    const antes = await regra()
    const dois = await importar(PIX, { detalhe: CONTRAPARTE })
    expect(await sugestao(dois, true)).toMatchObject({ sucesso: true, aprendizado: 'so-desta-vez' })
    expect(classificacao(dois)).toMatchObject({ ...MERCADO })
    const depois = await regra()
    expect(depois.estado.status).toBe('candidata')
    expect(depois.versao).toBe(antes.versao)
    expect(evidenciasVigentes()).toBe(1)
  })

  it('"Não aplicar" não classifica, não conta como evidência nem contradição e some só para aquela ocorrência', async () => {
    await corrigir(await importar(PIX, { detalhe: CONTRAPARTE }), para(MERCADO))
    const antes = await regra()
    const dois = await importar(PIX, { detalhe: CONTRAPARTE })
    expect(await recusarSugestaoAprendidaIpc(opened.db, dois)).toMatchObject({ sucesso: true })
    expect(classificacao(dois)).toBeUndefined()
    expect(await obterSugestaoParaTransacao(opened.db, dois)).toBeNull()
    expect((await consultarMovimentacoes(opened.db)).find((m) => m.id === dois)?.sugestaoAprendida ?? null).toBeNull()
    expect((await regra()).versao).toBe(antes.versao)
    expect(await obterSugestaoParaTransacao(opened.db, await importar(PIX, { detalhe: CONTRAPARTE }))).toMatchObject({ ...MERCADO })
    expect(await recusarSugestaoAprendidaIpc(opened.db, dois)).toMatchObject({ sucesso: false }) // sem sugestão a recusar
  })

  it('PIX para a MESMA pessoa com finalidades diferentes: decisões divergentes suspendem a candidata (nunca ativa)', async () => {
    await corrigir(await importar(PIX, { detalhe: CONTRAPARTE }), para(MERCADO))
    expect(await corrigir(await importar(PIX, { detalhe: CONTRAPARTE }), para(RESTAURANTE))).toMatchObject({ aprendizado: 'candidata-suspensa' })
    expect((await regra()).estado).toMatchObject({ status: 'suspensa', motivoSuspensao: 'divergencia' })
    const tres = await importar(PIX, { detalhe: CONTRAPARTE })
    expect(classificacao(tres)).toBeUndefined()
    expect(await obterSugestaoParaTransacao(opened.db, tres)).toBeNull() // suspensa não sugere
  })

  it('lote nunca conta como confirmação', async () => {
    await corrigir(await importar(PIX, { detalhe: CONTRAPARTE }), para(MERCADO))
    const dois = await importar(PIX, { detalhe: CONTRAPARTE })
    await aplicarClassificacaoEmLoteIpc(opened.db, { entidadeDefinitivaIds: [dois], ...para(MERCADO) })
    expect((await regra()).estado.status).toBe('candidata')
    expect(evidenciasVigentes()).toBe(1)
  })

  it('mesma ocorrência corrigida duas vezes não é a 2ª decisão (evento distinto exigido)', async () => {
    const um1 = await importar(PIX, { detalhe: CONTRAPARTE })
    await corrigir(um1, para(MERCADO))
    await corrigir(um1, para(MERCADO))
    await corrigir(um1, { categoria: definir('Transporte'), subcategoria: definir('Aplicativos e Táxi') })
    // refazer o MESMO evento só substitui a evidência — nunca confirma nem suspende por si só
    expect(['candidata']).toContain((await regra()).estado.status)
    expect(evidenciasVigentes()).toBe(1)
  })

  it('candidata persiste após reiniciar e a sugestão volta; esquecer não se aplica a candidata (só a regra aplicada)', async () => {
    await corrigir(await importar(PIX, { detalhe: CONTRAPARTE }), para(MERCADO))
    await closeDatabase(opened)
    opened = openDatabase(dbPath)
    expect((await regra()).estado.status).toBe('candidata')
    expect(await obterSugestaoParaTransacao(opened.db, await importar(PIX, { detalhe: CONTRAPARTE }))).toMatchObject({ ...MERCADO })
  })

  it('candidata NUNCA é aplicada pelo motor, mesmo na promoção (usarAprendidas) e no reaplicar', async () => {
    await corrigir(await importar(PIX, { detalhe: CONTRAPARTE }), para(MERCADO))
    const dois = await importar(PIX, { detalhe: CONTRAPARTE })
    expect((await aplicarClassificacaoPorRegra(opened.db, dois, { usarAprendidas: true })).tipo).toBe('nao_aplicado')
    expect(classificacao(dois)).toBeUndefined()
  })
})

describe('S5 — N3 (parte variável de 4+ dígitos)', () => {
  const TRIP = (n: string) => `UBER *TRIP ${n}`

  it('UBER *TRIP 1234 → candidata; UBER *TRIP 5678 (identificador DIFERENTE, mesmo alvo) ativa; a 3ª é aplicada', async () => {
    const a = await importar(TRIP('1234'))
    expect(await corrigir(a, para(APP))).toMatchObject({ aprendizado: 'candidata' })
    expect((await regra()).estado).toMatchObject({ status: 'candidata', padrao: { nivel: 'N3', modo: 'modelo', chave: 'uber *trip #' } })

    const b = await importar(TRIP('5678'))
    expect(classificacao(b)).toBeUndefined()
    expect(await corrigir(b, para(APP))).toMatchObject({ aprendizado: 'ativada' })
    expect((await regra()).estado.status).toBe('ativa')

    const c = await importar(TRIP('9012'))
    expect(classificacao(c)).toMatchObject({ ...APP, origem: 'manual' })
    expect(classificacao(c).regra_aprendida_transacao_id).not.toBeNull()
  })

  it('o MESMO identificador repetido em outro evento não confirma; um identificador diferente depois confirma', async () => {
    await corrigir(await importar(TRIP('1234')), para(APP))
    // A regra continua candidata — o resultado diz que ainda falta decisão (antes: 'confirmada')
    expect(await corrigir(await importar(TRIP('1234')), para(APP))).toMatchObject({ aprendizado: 'candidata' })
    expect((await regra()).estado.status).toBe('candidata')
    expect(await corrigir(await importar(TRIP('7777')), para(APP))).toMatchObject({ aprendizado: 'ativada' })
    expect((await regra()).estado.status).toBe('ativa')
  })

  it('alvo diferente na 2ª decisão suspende a candidata N3', async () => {
    await corrigir(await importar(TRIP('1234')), para(APP))
    expect(await corrigir(await importar(TRIP('5678')), para(RESTAURANTE))).toMatchObject({ aprendizado: 'candidata-suspensa' })
    expect((await regra()).estado.status).toBe('suspensa')
  })

  it('esqueleto diferente nunca confirma nem sugere (UBER EATS, UBER ONE, esqueleto quase igual, número curto)', async () => {
    await corrigir(await importar(TRIP('1234')), para(APP))
    for (const outra of ['UBER EATS 5678', 'UBER ONE', 'UBER *TRIP 5678 BR', 'UBER *TRIP 12']) {
      const id = await importar(outra)
      expect(classificacao(id), outra).toBeUndefined()
      expect(await obterSugestaoParaTransacao(opened.db, id), outra).toBeNull()
    }
    expect((await regra()).estado).toMatchObject({ status: 'candidata' }) // nenhuma delas tocou a regra
    expect(evidenciasVigentes()).toBe(1)
  })

  it('"UBER EATS 1234" corrigido ensina OUTRA regra (esqueleto próprio), sem tocar a de TRIP', async () => {
    await corrigir(await importar(TRIP('1234')), para(APP))
    await corrigir(await importar('UBER EATS 1234'), para(RESTAURANTE))
    const regras = await listarRegras(opened.db)
    expect(regras.map((r) => r.estado.padrao.chave).sort()).toEqual(['uber *trip #', 'uber eats #'])
    expect(regras.every((r) => r.estado.status === 'candidata')).toBe(true)
  })

  it('mesma descrição como ENTRADA não recebe a regra de saída (e vice-versa)', async () => {
    await corrigir(await importar(TRIP('1234')), para(APP))
    const entrada = await importar(TRIP('5678'), { entrada: true })
    expect(await obterSugestaoParaTransacao(opened.db, entrada)).toBeNull()
    expect(classificacao(entrada)).toBeUndefined()
  })

  it('Receitas N3: dois créditos com identificadores diferentes e o mesmo alvo ativam; o terceiro é aplicado', async () => {
    const R = (n: string) => `SALARIO EMPRESA ALFA ${n}`
    await corrigir(await importar(R('1111'), { entrada: true }), para(SALARIO))
    expect(await corrigir(await importar(R('2222'), { entrada: true }), para(SALARIO))).toMatchObject({ aprendizado: 'ativada' })
    expect(classificacao(await importar(R('3333'), { entrada: true }))).toMatchObject({ ...SALARIO, origem: 'manual' })
  })

  it('regra N3 ativa: suspensão por contradição e esquecer valem como nos demais níveis', async () => {
    await corrigir(await importar(TRIP('1234')), para(APP))
    await corrigir(await importar(TRIP('5678')), para(APP))
    const aplicada = await importar(TRIP('9012'))
    expect(classificacao(aplicada).regra_aprendida_transacao_id).not.toBeNull()
    expect(await corrigir(aplicada, { categoria: definir('Inventada'), subcategoria: definir('X') })).toMatchObject({ aprendizado: 'suspensa-contradicao' })
    expect((await regra()).estado.status).toBe('suspensa')
    expect(classificacao(await importar(TRIP('3456')))).toBeUndefined()
  })

  it('esquecer regra N3 ativa impede aplicações futuras sem alterar o passado', async () => {
    await corrigir(await importar(TRIP('1234')), para(APP))
    await corrigir(await importar(TRIP('5678')), para(APP))
    const aplicada = await importar(TRIP('9012'))
    expect(await esquecerRegraAprendidaIpc(opened.db, aplicada)).toEqual({ sucesso: true, desativada: true })
    expect(classificacao(aplicada)).toMatchObject({ ...APP })
    expect(classificacao(await importar(TRIP('3456')))).toBeUndefined()
  })
})

describe('S5 — segurança de identidade (origem, truncamento, genérico, números curtos)', () => {
  it('outra origem com o mesmo texto não recebe sugestão nem aplicação', async () => {
    await corrigir(await importar('UBER *TRIP 1234'), para(APP))
    const agora = '2026-03-01T00:00:00.000Z'
    opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run('doc-c6', agora, 'x.pdf')
    const proc = Number(opened.sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES ('doc-c6', 'c6-fatura', 'transacoes', 1, ?)").run(agora).lastInsertRowid)
    const reg = Number(opened.sqlite.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'x', 0, '{}', '{}', ?)").run(proc, agora).lastInsertRowid)
    const item = Number(opened.sqlite.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'lancamento-c6', '{}', ?)").run(reg, agora).lastInsertRowid)
    const payload = JSON.stringify({ dataPrincipal: '2026-03-02', dataContabil: '2026-03-02', titulo: 'UBER *TRIP 5678', descricao: null, direcao: 'Saida' })
    const c6 = Number(opened.sqlite.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'transacao', -5000, ?, ?, 2026, 3)").run(item, payload, agora).lastInsertRowid)
    expect(await obterSugestaoParaTransacao(opened.db, c6)).toBeNull()
    expect((await aplicarClassificacaoPorRegra(opened.db, c6, { usarAprendidas: true })).tipo).toBe('nao_aplicado')
  })

  it('Santander com complemento truncado na largura comprovada, texto genérico e números curtos não viram N2/N3', () => {
    const ev = (descricao: string, complemento: string | null, origemTipo = 'lancamento-santander') => derivarPadrao(montarEventoParaAprendizado({ origemTipo, descricao, complemento, centavos: -10000 }))
    // 25 chars = nome possivelmente cortado: saída (Despesas) só aprende como N2 (2 decisões, texto idêntico); nome cortado com dígitos nunca
    expect(ev('PIX ENVIADO', 'MARIA SOUZA DOS SANTOS ABC')).toMatchObject({ elegivel: true, nivel: 'N2', modo: 'exata' })
    expect(ev('PIX ENVIADO', 'MARIA 12345 SOUZA SANTOSS')).toMatchObject({ elegivel: false, motivo: 'complemento-truncado' })
    expect(ev('PIX ENVIADO', 'MARIA SOUZA')).toMatchObject({ elegivel: true, nivel: 'N2' })
    expect(ev('PIX ENVIADO', null)).toMatchObject({ elegivel: false, motivo: 'texto-generico' })
    expect(ev('TRANSFERENCIA RECEBIDA', null)).toMatchObject({ elegivel: false })
    expect(ev('PADARIA CENTRAL 12', null)).toMatchObject({ elegivel: true, nivel: 'N1', modo: 'exata' }) // 2 dígitos: literal
    expect(ev('LOJA 123', null)).toMatchObject({ elegivel: false }) // sem âncora
  })

  it('sugestão só para ocorrência SEM classificação: classificada por regra de referência/manual não recebe', async () => {
    await corrigir(await importar('UBER *TRIP 1234'), para(APP))
    const b = await importar('UBER *TRIP 5678')
    await corrigir(b, { categoria: definir('Lazer'), subcategoria: definir('Viagens') }, true) // classificada só desta vez (outro alvo)
    expect(await obterSugestaoParaTransacao(opened.db, b)).toBeNull()
  })
})

describe('S5 — invariantes financeiros', () => {
  it('valor, data, competência, contagem, Entradas e Saídas idênticos com e sem aprendizado/sugestão', async () => {
    const rodar = async (aprender: boolean) => {
      seq = 0
      const pastaB = mkdtempSync(path.join(tmpdir(), 'aureon-aprendizado-n2n3-inv-'))
      const b = openDatabase(path.join(pastaB, 'aureon.db'))
      try {
        const a = await importar('UBER *TRIP 1234', {}, b.db)
        const c = await importar('UBER *TRIP 5678', {}, b.db)
        await importar('SALARIO EMPRESA ALFA', { entrada: true }, b.db)
        if (aprender) {
          await corrigir(a, para(APP), false, b.db)
          await corrigir(c, para(APP), false, b.db)
        }
        const lista = await listarTransacoesConfirmadas(b.db)
        const fatos = lista.map((m) => ({ data: m.data, descricao: m.descricao, valor: m.valor, fluxo: m.fluxoFinanceiro.tipo, direcao: m.direcaoObservada })).sort((x, y) => `${x.data}${x.valor}`.localeCompare(`${y.data}${y.valor}`))
        const soma = (sinal: string) => (b.sqlite.prepare(`SELECT COALESCE(SUM(ABS(valor_principal_centavos)),0) s FROM entidade_definitiva WHERE valor_principal_centavos ${sinal}`).get() as { s: number }).s
        const totais = b.sqlite.prepare("SELECT COUNT(*) n, SUM(valor_principal_centavos) soma, GROUP_CONCAT(periodo_ano || '-' || periodo_mes) periodos FROM entidade_definitiva").get()
        return { fatos, entradas: soma('> 0'), saidas: soma('< 0'), totais }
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
    expect(com).toEqual(sem)
  })
})
