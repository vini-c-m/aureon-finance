import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { decidirFluxo, desfazerDecisao, resolverFluxosDoEscopo, DecisaoFluxoRecusadaError } from '../../app/application/decisoes-fluxo.js'
import { listarEscoposExtratoConta, listarFluxosContaVigentes } from '../../app/persistence/repositorio-vigencia-extrato-conta.js'
import { ChaveSolicitacaoReutilizadaError, listarHistoricoDecisao } from '../../app/persistence/repositorio-decisao-fluxo.js'
import { CONTA_SINTETICA_A, CONTA_SINTETICA_B, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'

/**
 * Decisões humanas sobre fluxos, por ESCOPO. Fixtures 100% sintéticas.
 * Conta A envia 3.600 para a conta B (mesmo dia): evidência de ENVIO em A e RECEBIMENTO em B. Conta A também recebe um PIX.
 */

const CHAVE = new Uint8Array(32).fill(7)
const ENVIO = 'ENVIO TRANSFERÊNCIA - CONTRAPARTE FICTICIA'
const RECEBIMENTO = 'RECEBIMENTO TRANSFERÊNCIA - CONTRAPARTE FICTICIA'
const PIX = 'TRANSFERÊNCIA A CRÉDITO VIA PIX - CONTRAPARTE FICTICIA 00000000000 BANCO TESTE'

let tempDir: string
let dbPath: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-decisoes-fluxo-'))
  dbPath = path.join(tempDir, 'aureon.db')
  opened = openDatabase(dbPath)
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const br = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`

async function extrato(conta: typeof CONTA_SINTETICA_A, movimentos: { data: string; descricao: string; valor: number }[], emitido = '01/04/26 09:00') {
  return construirBtgSintetico({
    incluirReceita: false,
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-03-01', fim: '2026-03-31' }, 10000, movimentos),
    capa: { ...conta, periodoInicio: br('2026-03-01'), periodoFim: br('2026-03-31'), emitidoEm: emitido }
  })
}

const processar = () => criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })

async function prepararDuasContas() {
  await processar()(
    await extrato(CONTA_SINTETICA_A, [
      { data: '2026-03-05', descricao: ENVIO, valor: -3600 },
      { data: '2026-03-06', descricao: PIX, valor: 500 }
    ]),
    'a.xlsx'
  )
  await processar()(await extrato(CONTA_SINTETICA_B, [{ data: '2026-03-05', descricao: RECEBIMENTO, valor: 3600 }]), 'b.xlsx')
  const escopos = await listarEscoposExtratoConta(opened.db)
  const fluxos = await listarFluxosContaVigentes(opened.db)
  const envio = fluxos.find((f) => f.meio === 'transferencia-btg-envio')!
  const recebimento = fluxos.find((f) => f.meio === 'transferencia-btg-recebimento')!
  const pix = fluxos.find((f) => f.meio === 'pix')!
  return { contaA: envio.contaId, contaB: recebimento.contaId, envio, recebimento, pix, totalEscopos: escopos.length }
}

const dumpEvidencia = async () => JSON.stringify(await opened.db.selectFrom('registro_extraido').selectAll().orderBy('id').execute())
let seq = 0
const chave = () => `solicitacao-${++seq}`

describe('mesma transferência, escopos diferentes', () => {
  it('conta A isolada: o envio é RETIRADA externa (interna é recusada); conjunto A+B: é INTERNA (retirada é recusada); ambas as decisões coexistem', async () => {
    const { contaA, contaB, envio } = await prepararDuasContas()

    await expect(decidirFluxo(opened.db, { fluxoReferencia: envio.referencia, escopoContas: [contaA], natureza: 'transferencia-interna', chaveSolicitacao: chave() })).rejects.toMatchObject({
      codigo: 'interna-exige-contraparte-provada-no-escopo'
    })
    await decidirFluxo(opened.db, { fluxoReferencia: envio.referencia, escopoContas: [contaA], natureza: 'retirada-externa', chaveSolicitacao: chave() })

    await expect(decidirFluxo(opened.db, { fluxoReferencia: envio.referencia, escopoContas: [contaA, contaB], natureza: 'retirada-externa', chaveSolicitacao: chave() })).rejects.toMatchObject({
      codigo: 'contraparte-dentro-do-escopo'
    })
    await decidirFluxo(opened.db, { fluxoReferencia: envio.referencia, escopoContas: [contaB, contaA], natureza: 'transferencia-interna', chaveSolicitacao: chave() })

    const individual = (await resolverFluxosDoEscopo(opened.db, [contaA])).find((f) => f.referencia === envio.referencia)!
    const conjunto = (await resolverFluxosDoEscopo(opened.db, [contaA, contaB])).find((f) => f.referencia === envio.referencia)!
    expect(individual).toMatchObject({ natureza: 'retirada-externa', efeito: { efeito: 'externo-saida' } })
    expect(conjunto).toMatchObject({ natureza: 'transferencia-interna', efeito: { efeito: 'interno' } })

    const linhas = await opened.db.selectFrom('fluxo_decisao').selectAll().execute()
    expect(linhas).toHaveLength(2) // uma por escopo, nunca fundidas
    expect(new Set(linhas.map((l) => l.escopo_chave)).size).toBe(2)
  })

  it('a ordem das contas no escopo é irrelevante (mesma chave de escopo → mesma decisão, sem duplicar)', async () => {
    const { contaA, contaB, envio } = await prepararDuasContas()
    await decidirFluxo(opened.db, { fluxoReferencia: envio.referencia, escopoContas: [contaA, contaB], natureza: 'transferencia-interna', chaveSolicitacao: chave() })
    const r = await decidirFluxo(opened.db, { fluxoReferencia: envio.referencia, escopoContas: [contaB, contaA, contaA], natureza: 'transferencia-interna', chaveSolicitacao: chave() })
    expect(r.resultado).toBe('sem-alteracao')
    expect(await opened.db.selectFrom('fluxo_decisao').selectAll().execute()).toHaveLength(1)
  })
})

describe('estado não classificado e recusas', () => {
  it('sem decisão (ou "não identificado") o fluxo continua listado como NÃO RESOLVIDO — nunca omitido, nunca zero', async () => {
    const { contaA, pix } = await prepararDuasContas()
    let fluxos = await resolverFluxosDoEscopo(opened.db, [contaA])
    expect(fluxos).toHaveLength(2)
    expect(fluxos.every((f) => f.natureza === null && f.efeito.efeito === 'nao-resolvido')).toBe(true)

    await decidirFluxo(opened.db, { fluxoReferencia: pix.referencia, escopoContas: [contaA], natureza: 'nao-identificado', chaveSolicitacao: chave() })
    fluxos = await resolverFluxosDoEscopo(opened.db, [contaA])
    expect(fluxos.find((f) => f.referencia === pix.referencia)).toMatchObject({ natureza: 'nao-identificado', efeito: { efeito: 'nao-resolvido', motivo: 'nao-identificado' } })
  })

  it('recusa fluxo inexistente, fluxo de conta fora do escopo e natureza incompatível com o sentido', async () => {
    const { contaA, contaB, envio, recebimento, pix } = await prepararDuasContas()
    await expect(decidirFluxo(opened.db, { fluxoReferencia: 'inexistente#Conta Corrente#9', escopoContas: [contaA], natureza: 'aporte-externo', chaveSolicitacao: chave() })).rejects.toBeInstanceOf(DecisaoFluxoRecusadaError)
    await expect(decidirFluxo(opened.db, { fluxoReferencia: recebimento.referencia, escopoContas: [contaA], natureza: 'aporte-externo', chaveSolicitacao: chave() })).rejects.toMatchObject({ codigo: 'fluxo-fora-do-escopo' })
    await expect(decidirFluxo(opened.db, { fluxoReferencia: pix.referencia, escopoContas: [contaA], natureza: 'retirada-externa', chaveSolicitacao: chave() })).rejects.toMatchObject({ codigo: 'natureza-incompativel-com-o-sentido' })
    await expect(decidirFluxo(opened.db, { fluxoReferencia: envio.referencia, escopoContas: [contaA, contaB], natureza: 'aporte-externo', chaveSolicitacao: chave() })).rejects.toMatchObject({ codigo: 'natureza-incompativel-com-o-sentido' })
    expect(await opened.db.selectFrom('fluxo_decisao').selectAll().execute()).toHaveLength(0) // recusa nunca grava nada
  })
})

describe('auditoria, reversibilidade, idempotência e evidência intacta', () => {
  it('a evidência documental e os fatos financeiros não mudam por causa das decisões', async () => {
    const { contaA, contaB, envio, pix } = await prepararDuasContas()
    const antes = await dumpEvidencia()
    const definitivasAntes = await opened.db.selectFrom('entidade_definitiva').select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst()
    await decidirFluxo(opened.db, { fluxoReferencia: envio.referencia, escopoContas: [contaA, contaB], natureza: 'transferencia-interna', chaveSolicitacao: chave() })
    await decidirFluxo(opened.db, { fluxoReferencia: pix.referencia, escopoContas: [contaA], natureza: 'aporte-externo', chaveSolicitacao: chave() })
    await desfazerDecisao(opened.db, { fluxoReferencia: pix.referencia, escopoContas: [contaA], chaveSolicitacao: chave() })
    expect(await dumpEvidencia()).toBe(antes)
    const definitivasDepois = await opened.db.selectFrom('entidade_definitiva').select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst()
    expect(Number(definitivasDepois?.n)).toBe(Number(definitivasAntes?.n))
  })

  it('repetir o MESMO pedido (mesma chave) ou a mesma natureza não cria nova linha nem novo passo de histórico', async () => {
    const { contaA, pix } = await prepararDuasContas()
    const mesma = chave()
    const a = await decidirFluxo(opened.db, { fluxoReferencia: pix.referencia, escopoContas: [contaA], natureza: 'aporte-externo', chaveSolicitacao: mesma })
    const b = await decidirFluxo(opened.db, { fluxoReferencia: pix.referencia, escopoContas: [contaA], natureza: 'aporte-externo', chaveSolicitacao: mesma })
    const c = await decidirFluxo(opened.db, { fluxoReferencia: pix.referencia, escopoContas: [contaA], natureza: 'aporte-externo', chaveSolicitacao: chave() })
    expect([a.resultado, b.resultado, c.resultado]).toEqual(['criada', 'sem-alteracao', 'sem-alteracao'])
    expect(await opened.db.selectFrom('fluxo_decisao').selectAll().execute()).toHaveLength(1)
    expect(await listarHistoricoDecisao(opened.db, pix.referencia, [contaA])).toHaveLength(1)
  })

  it('a mesma chave de solicitação reutilizada para OUTRO pedido é erro explícito — nunca "sem alteração" silencioso — e nada muda', async () => {
    const { contaA, pix } = await prepararDuasContas()
    const k = chave()
    await decidirFluxo(opened.db, { fluxoReferencia: pix.referencia, escopoContas: [contaA], natureza: 'aporte-externo', chaveSolicitacao: k })
    await expect(decidirFluxo(opened.db, { fluxoReferencia: pix.referencia, escopoContas: [contaA], natureza: 'nao-identificado', chaveSolicitacao: k })).rejects.toBeInstanceOf(ChaveSolicitacaoReutilizadaError)
    await expect(desfazerDecisao(opened.db, { fluxoReferencia: pix.referencia, escopoContas: [contaA], chaveSolicitacao: k })).rejects.toThrow()
    const [linha] = await opened.db.selectFrom('fluxo_decisao').selectAll().execute()
    expect(linha).toMatchObject({ natureza: 'aporte-externo', estado: 'ativa', versao: 1 })
    expect(await listarHistoricoDecisao(opened.db, pix.referencia, [contaA])).toHaveLength(1)
  })

  it('reversível e auditável: alterar, desfazer e redecidir deixam o histórico completo e o fluxo volta a "sem decisão" quando desfeito', async () => {
    const { contaA, pix } = await prepararDuasContas()
    const args = { fluxoReferencia: pix.referencia, escopoContas: [contaA] }
    expect((await decidirFluxo(opened.db, { ...args, natureza: 'aporte-externo', chaveSolicitacao: chave() })).resultado).toBe('criada')
    expect((await decidirFluxo(opened.db, { ...args, natureza: 'nao-identificado', chaveSolicitacao: chave() })).resultado).toBe('alterada')
    expect((await desfazerDecisao(opened.db, { ...args, chaveSolicitacao: chave() })).resultado).toBe('revogada')
    expect((await resolverFluxosDoEscopo(opened.db, [contaA])).find((f) => f.referencia === pix.referencia)).toMatchObject({ natureza: null, efeito: { efeito: 'nao-resolvido', motivo: 'sem-decisao' } })
    expect((await desfazerDecisao(opened.db, { ...args, chaveSolicitacao: chave() })).resultado).toBe('sem-alteracao')
    expect((await decidirFluxo(opened.db, { ...args, natureza: 'aporte-externo', chaveSolicitacao: chave() })).resultado).toBe('reativada')

    const historico = await listarHistoricoDecisao(opened.db, pix.referencia, [contaA])
    expect(historico.map((h) => [h.naturezaAnterior, h.estadoAnterior, h.naturezaNova, h.estadoNovo])).toEqual([
      [null, null, 'aporte-externo', 'ativa'],
      ['aporte-externo', 'ativa', 'nao-identificado', 'ativa'],
      ['nao-identificado', 'ativa', 'nao-identificado', 'revogada'],
      ['nao-identificado', 'revogada', 'aporte-externo', 'ativa']
    ])
    expect(await opened.db.selectFrom('fluxo_decisao').selectAll().execute()).toHaveLength(1)
  })

  it('sobrevive ao reinício: fechar e reabrir o banco preserva decisão, histórico e efeito', async () => {
    const { contaA, contaB, envio } = await prepararDuasContas()
    await decidirFluxo(opened.db, { fluxoReferencia: envio.referencia, escopoContas: [contaA, contaB], natureza: 'transferencia-interna', chaveSolicitacao: chave() })
    await closeDatabase(opened)
    opened = openDatabase(dbPath)
    const f = (await resolverFluxosDoEscopo(opened.db, [contaA, contaB])).find((x) => x.referencia === envio.referencia)!
    expect(f).toMatchObject({ natureza: 'transferencia-interna', efeito: { efeito: 'interno' } })
    expect(await listarHistoricoDecisao(opened.db, envio.referencia, [contaA, contaB])).toHaveLength(1)
  })

  it('decisão sobre fluxo de documento substituído não migra para a reemissão (nada é generalizado em silêncio)', async () => {
    const { contaA, pix } = await prepararDuasContas()
    await decidirFluxo(opened.db, { fluxoReferencia: pix.referencia, escopoContas: [contaA], natureza: 'aporte-externo', chaveSolicitacao: chave() })
    // Reemissão do mesmo intervalo da conta A (outro documento): a evidência anterior deixa de ser vigente.
    await processar()(await extrato(CONTA_SINTETICA_A, [{ data: '2026-03-06', descricao: PIX, valor: 500 }], '16/04/26 14:47'), 'a2.xlsx')
    const novo = (await listarFluxosContaVigentes(opened.db)).find((f) => f.meio === 'pix')!
    expect(novo.referencia).not.toBe(pix.referencia)
    const resolvido = (await resolverFluxosDoEscopo(opened.db, [contaA])).find((f) => f.referencia === novo.referencia)!
    expect(resolvido).toMatchObject({ natureza: null, efeito: { efeito: 'nao-resolvido', motivo: 'sem-decisao' } })
  })

  it('a decisão não guarda valor, texto de documento nem nome de pessoa', async () => {
    const { contaA, envio } = await prepararDuasContas()
    await decidirFluxo(opened.db, { fluxoReferencia: envio.referencia, escopoContas: [contaA], natureza: 'retirada-externa', chaveSolicitacao: chave() })
    const dump = JSON.stringify(await opened.db.selectFrom('fluxo_decisao').selectAll().execute()) + JSON.stringify(await opened.db.selectFrom('fluxo_decisao_historico').selectAll().execute())
    expect(dump).not.toContain('CONTRAPARTE')
    expect(dump).not.toContain('FICTICIA')
    expect(dump).not.toContain('3600')
  })
})
