import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import {
  decidirFluxoConta,
  desfazerDecisaoFluxoConta,
  obterRevisaoFluxosConta
} from '../../app/application/revisao-fluxos-conta.js'
import { listarFluxosContaVigentes } from '../../app/persistence/repositorio-vigencia-extrato-conta.js'
import { CONTA_SINTETICA_A, CONTA_SINTETICA_B, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'

/**
 *  (UX) — revisão e decisão de fluxos pela camada de aplicação/IPC. Fixtures 100% sintéticas.
 * Conta A envia 3.600 para a conta B (mesmo dia): ENVIO em A e RECEBIMENTO em B. Conta A também recebe um PIX.
 */

const CHAVE = new Uint8Array(32).fill(7)
const ENVIO = 'ENVIO TRANSFERÊNCIA - CONTRAPARTE FICTICIA'
const RECEBIMENTO = 'RECEBIMENTO TRANSFERÊNCIA - CONTRAPARTE FICTICIA'
const PIX = 'TRANSFERÊNCIA A CRÉDITO VIA PIX - CONTRAPARTE FICTICIA 00000000000 BANCO TESTE'

let tempDir: string
let dbPath: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-revisao-fluxos-'))
  dbPath = path.join(tempDir, 'aureon.db')
  opened = openDatabase(dbPath)
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const br = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`

async function extrato(conta: typeof CONTA_SINTETICA_A, movimentos: { data: string; descricao: string; valor: number }[]) {
  return construirBtgSintetico({
    incluirReceita: false,
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-03-01', fim: '2026-03-31' }, 10000, movimentos),
    capa: { ...conta, periodoInicio: br('2026-03-01'), periodoFim: br('2026-03-31'), emitidoEm: '01/04/26 09:00' }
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
  const fluxos = await listarFluxosContaVigentes(opened.db)
  const envio = fluxos.find((f) => f.meio === 'transferencia-btg-envio')!
  const recebimento = fluxos.find((f) => f.meio === 'transferencia-btg-recebimento')!
  return { contaA: envio.contaId, contaB: recebimento.contaId, envio, recebimento }
}

const dumpEvidencia = async () => JSON.stringify(await opened.db.selectFrom('registro_extraido').selectAll().orderBy('id').execute())
let seq = 0
const chave = () => `solicitacao-${++seq}-abcdef`

async function revisao(escopo?: string[]) {
  const r = await obterRevisaoFluxosConta(opened.db, escopo ? { escopo } : {})
  if (r.estado !== 'ok') throw new Error('revisão indisponível')
  return r
}

describe('leitura da revisão', () => {
  it('apresenta contas e fluxos com ordinais opacos, evidência e candidata; nada sensível chega ao renderer', async () => {
    const base = await prepararDuasContas()
    const r = await revisao()
    expect(r.contas.map((c) => c.ref)).toEqual(['a1', 'a2'])
    expect(r.contas.every((c) => c.noEscopo && c.coberturaInicio === '2026-03-01' && c.coberturaFim === '2026-03-31')).toBe(true)
    expect(r.escopo).toEqual(['a1', 'a2'])
    expect(r.fluxos).toHaveLength(3)
    expect(r.resumo).toMatchObject({ total: 3, semDecisao: 3, comDecisao: 0, naoResolvidos: 3, movimentosDeAplicacao: 0 })

    const envio = r.fluxos.find((f) => f.meio === 'transferencia-btg-envio')!
    expect(envio).toMatchObject({ sentido: 'saida', valorCentavos: 360000, natureza: null, efeito: { tipo: 'nao-resolvido', motivo: 'sem-decisao' } })
    expect(envio.candidatas).toEqual([{ tipo: 'btg-btg', confianca: 'media', contraparte: expect.stringMatching(/^Conta BTG [12]$/), alternativasNoOutroLado: 1 }])
    // No escopo A+B a contraparte está dentro: retirada é recusada e interna é permitida.
    const opc = (n: string) => envio.opcoes.find((o) => o.natureza === n)!
    expect(opc('transferencia-interna').permitida).toBe(true)
    expect(opc('retirada-externa')).toMatchObject({ permitida: false, motivoRecusa: 'contraparte-dentro-do-escopo' })
    expect(opc('aporte-externo')).toMatchObject({ permitida: false, motivoRecusa: 'natureza-incompativel-com-o-sentido' })
    expect(opc('nao-identificado').permitida).toBe(true)

    const json = JSON.stringify(r)
    for (const proibido of [base.contaA, base.contaB, base.envio.documentoFisicoId, base.envio.referencia, 'FICTICIA', 'CONTRAPARTE', 'BANCO TESTE', '00000000000']) {
      expect(json).not.toContain(proibido)
    }
  })

  it('escopo restrito a uma conta: o envio dela vira retirada permitida e a interna é recusada (contraparte fora do escopo)', async () => {
    const { contaA, contaB } = await prepararDuasContas()
    const refA = contaA < contaB ? 'a1' : 'a2'
    const r = await revisao([refA])
    expect(r.escopo).toEqual([refA])
    expect(r.contas.filter((c) => c.noEscopo).map((c) => c.ref)).toEqual([refA])
    expect(r.fluxos.map((f) => f.meio).sort()).toEqual(['pix', 'transferencia-btg-envio'])
    const envio = r.fluxos.find((f) => f.meio === 'transferencia-btg-envio')!
    expect(envio.opcoes.find((o) => o.natureza === 'retirada-externa')!.permitida).toBe(true)
    expect(envio.opcoes.find((o) => o.natureza === 'transferencia-interna')).toMatchObject({ permitida: false, motivoRecusa: 'interna-exige-contraparte-provada-no-escopo' })
  })

  it('sem nenhum extrato o resultado é ok e vazio; escopo com conta inexistente é erro, nunca "vazio"', async () => {
    expect(await obterRevisaoFluxosConta(opened.db, {})).toMatchObject({ estado: 'ok', contas: [], fluxos: [] })
    await prepararDuasContas()
    expect(await obterRevisaoFluxosConta(opened.db, { escopo: ['a9'] })).toEqual({ estado: 'erro' })
  })
})

describe('decidir, impressão do estado, reversão e histórico', () => {
  it('decide com a impressão vista; reenviar o pedido antigo não duplica; a evidência permanece intacta', async () => {
    await prepararDuasContas()
    const antes = await dumpEvidencia()
    const r0 = await revisao()
    const envio = r0.fluxos.find((f) => f.meio === 'transferencia-btg-envio')!
    const base = { fluxoRef: envio.ref, escopo: r0.escopo, natureza: 'transferencia-interna' as const, impressao: envio.impressao, chaveSolicitacao: chave() }
    expect(await decidirFluxoConta(opened.db, base)).toEqual({ resultado: 'aplicado' })
    // O mesmo pedido de novo (retry/duplo clique) leva a impressão antiga: o estado já mudou, então vira "estado antigo", sem duplicar.
    expect(await decidirFluxoConta(opened.db, base)).toMatchObject({ resultado: 'recusado', motivo: 'estado-antigo', requerRevisao: true })

    const r1 = await revisao()
    const depois = r1.fluxos.find((f) => f.ref === envio.ref)!
    expect(depois).toMatchObject({ natureza: 'transferencia-interna', efeito: { tipo: 'interno', motivo: null } })
    expect(depois.impressao).not.toBe(envio.impressao)
    expect(depois.historico).toEqual([{ natureza: 'transferencia-interna', estado: 'ativa', alteradoEm: expect.any(String) }])
    expect(r1.resumo).toMatchObject({ semDecisao: 2, comDecisao: 1 })
    expect(await opened.db.selectFrom('fluxo_decisao').selectAll().execute()).toHaveLength(1)
    expect(await dumpEvidencia()).toBe(antes)

    // Decidir o mesmo estado de novo, com a impressão atual e outra chave: sem alteração.
    expect(await decidirFluxoConta(opened.db, { ...base, impressao: depois.impressao, chaveSolicitacao: chave() })).toEqual({ resultado: 'sem-alteracao' })
  })

  it('decisão inválida pelo domínio volta como recusa clara e nada é gravado', async () => {
    await prepararDuasContas()
    const r0 = await revisao()
    const envio = r0.fluxos.find((f) => f.meio === 'transferencia-btg-envio')!
    const r = await decidirFluxoConta(opened.db, { fluxoRef: envio.ref, escopo: r0.escopo, natureza: 'retirada-externa', impressao: envio.impressao, chaveSolicitacao: chave() })
    expect(r).toMatchObject({ resultado: 'recusado', motivo: 'recusada', requerRevisao: false })
    expect((r as { mensagem: string }).mensagem).toContain('Nada foi alterado')
    expect(await opened.db.selectFrom('fluxo_decisao').selectAll().execute()).toHaveLength(0)
  })

  it('desfazer devolve o fluxo a "sem decisão", mantém o histórico append-only e pode ser refeito', async () => {
    await prepararDuasContas()
    const r0 = await revisao()
    const pix = r0.fluxos.find((f) => f.meio === 'pix')!
    expect(pix.sentido).toBe('entrada')
    await decidirFluxoConta(opened.db, { fluxoRef: pix.ref, escopo: r0.escopo, natureza: 'aporte-externo', impressao: pix.impressao, chaveSolicitacao: chave() })
    const r1 = await revisao()
    const p1 = r1.fluxos.find((f) => f.ref === pix.ref)!
    expect(p1).toMatchObject({ natureza: 'aporte-externo', efeito: { tipo: 'externo-entrada' } })

    expect(await desfazerDecisaoFluxoConta(opened.db, { fluxoRef: pix.ref, escopo: r1.escopo, impressao: p1.impressao, chaveSolicitacao: chave() })).toEqual({ resultado: 'aplicado' })
    const r2 = await revisao()
    const p2 = r2.fluxos.find((f) => f.ref === pix.ref)!
    expect(p2).toMatchObject({ natureza: null, efeito: { tipo: 'nao-resolvido', motivo: 'sem-decisao' } })
    expect(p2.historico.map((h) => h.estado)).toEqual(['ativa', 'revogada'])

    await decidirFluxoConta(opened.db, { fluxoRef: pix.ref, escopo: r2.escopo, natureza: 'nao-identificado', impressao: p2.impressao, chaveSolicitacao: chave() })
    const p3 = (await revisao()).fluxos.find((f) => f.ref === pix.ref)!
    expect(p3).toMatchObject({ natureza: 'nao-identificado', efeito: { tipo: 'nao-resolvido', motivo: 'nao-identificado' } })
    expect(p3.historico.map((h) => h.estado)).toEqual(['ativa', 'revogada', 'ativa'])
  })

  it('desfazer sem decisão é recusado; a impressão de outro escopo é recusada como estado antigo', async () => {
    const { contaA, contaB } = await prepararDuasContas()
    const r0 = await revisao()
    const pix = r0.fluxos.find((f) => f.meio === 'pix')!
    expect(await desfazerDecisaoFluxoConta(opened.db, { fluxoRef: pix.ref, escopo: r0.escopo, impressao: pix.impressao, chaveSolicitacao: chave() })).toMatchObject({ resultado: 'recusado', motivo: 'recusada' })
    const refA = contaA < contaB ? 'a1' : 'a2'
    const noutro = (await revisao([refA])).fluxos.find((f) => f.ref === pix.ref)!
    expect(noutro.impressao).not.toBe(pix.impressao) // a impressão depende do escopo
    expect(await decidirFluxoConta(opened.db, { fluxoRef: pix.ref, escopo: r0.escopo, natureza: 'aporte-externo', impressao: noutro.impressao, chaveSolicitacao: chave() })).toMatchObject({
      resultado: 'recusado',
      motivo: 'estado-antigo'
    })
  })

  it('a decisão sobrevive a fechar e reabrir o banco', async () => {
    await prepararDuasContas()
    const r0 = await revisao()
    const pix = r0.fluxos.find((f) => f.meio === 'pix')!
    await decidirFluxoConta(opened.db, { fluxoRef: pix.ref, escopo: r0.escopo, natureza: 'aporte-externo', impressao: pix.impressao, chaveSolicitacao: chave() })
    await closeDatabase(opened)
    opened = openDatabase(dbPath)
    const p = (await revisao()).fluxos.find((f) => f.ref === pix.ref)!
    expect(p).toMatchObject({ natureza: 'aporte-externo', efeito: { tipo: 'externo-entrada' } })
  })
})
