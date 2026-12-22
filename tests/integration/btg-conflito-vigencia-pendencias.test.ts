import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import {
  listarEscoposExtratoConta,
  listarHistoricoVigenciaExtratoConta,
  listarRendasRecebidasVigentes
} from '../../app/persistence/repositorio-vigencia-extrato-conta.js'
import { aplicarVigenciaBtg, obterPendenciasVigenciaBtg } from '../../app/application/vigencia-btg-pendencias.js'
import { listarPeriodosRendasRecebidas, obterRendasRecebidasMensal } from '../../app/application/rendas-recebidas.js'
import { obterRendasAnuais } from '../../app/application/rendas-anuais.js'
import { lerProventosDoMes } from '../../app/application/receitas-identificadas.js'
import { situacaoDoProvento } from '../../app/domain/receitas-identificadas.js'
import { CONTA_SINTETICA_A, construirBtgSintetico, linhasExtratoContaCorrente, type MovimentoExtratoSintetico } from '../unit/ingestion/btg/fixtures.js'

/**
 * QA-BTG-01 — conflitos de vigência da Conta Corrente BTG: pendência resolúvel, leitura que respeita o conflito e decisão
 * humana auditável. Fixtures 100% sintéticas, banco novo e descartável por teste (nenhum documento real, nenhum banco do QA).
 */

const CHAVE = new Uint8Array(32).fill(7)
const DIVIDENDO = 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'
const JCP = 'JUROS S/ CAPITAL - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-conflito-btg-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const br = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`

interface Extrato {
  ini: string
  fim: string
  emitido: string
  abertura: number
  movimentos: MovimentoExtratoSintetico[]
}

async function processar(e: Extrato): Promise<string> {
  const bytes = await construirBtgSintetico({
    incluirReceita: false,
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: e.ini, fim: e.fim }, e.abertura, e.movimentos),
    capa: { ...CONTA_SINTETICA_A, periodoInicio: br(e.ini), periodoFim: br(e.fim), emitidoEm: e.emitido }
  })
  await criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })(bytes, 'qualquer-nome.xlsx')
  return identificarDocumentoFisico(bytes).id
}

const MAIO: Extrato = {
  ini: '2026-05-01',
  fim: '2026-05-31',
  emitido: '16/06/26 14:47',
  abertura: 100,
  movimentos: [
    { data: '2026-05-05', descricao: DIVIDENDO, valor: 10 },
    { data: '2026-05-10', descricao: JCP, valor: 20 }
  ]
}
/** Mesma conta e mesmo período, mesma emissão (empate) e conteúdo divergente: vira conflito `emissao-empatada`. */
const MAIO_EMPATE: Extrato = { ...MAIO, movimentos: [{ data: '2026-05-05', descricao: DIVIDENDO, valor: 77 }] }

const estadoDe = async (id: string) => (await listarEscoposExtratoConta(opened.db)).find((x) => x.documentoFisicoId === id)!

describe('QA-BTG-01 — conflito de vigência BTG como pendência resolúvel', () => {
  it('o conflito aparece em Pendências com período, emissão, motivo e créditos NÃO contabilizados — sem conta, hash ou valor', async () => {
    await processar(MAIO)
    await processar(MAIO_EMPATE)

    const r = await obterPendenciasVigenciaBtg(opened.db)
    expect(r.estado).toBe('ok')
    if (r.estado !== 'ok') return
    expect(r.conflitos).toHaveLength(1)
    const c = r.conflitos[0]!
    expect(c).toMatchObject({
      ref: 'c1',
      conta: 'Conta BTG 1',
      periodoInicio: '2026-05-01',
      periodoFim: '2026-05-31',
      motivo: 'emissao-empatada',
      creditosNoExtrato: 1,
      podeAdotar: true,
      motivoNaoAdotar: null
    })
    expect(c.vigentesSobrepostos).toEqual([{ periodoInicio: '2026-05-01', periodoFim: '2026-05-31', emitidoEm: '2026-06-16 14:47' }])
    expect(c.diasDivergentes).toBeGreaterThan(0)
    expect(c.impressao).toMatch(/^[0-9a-f]{32}$/)
    // Nada de identificadores técnicos nem valores na superfície de IPC.
    const json = JSON.stringify({ ...r, conflitos: r.conflitos.map((x) => ({ ...x, impressao: '' })) })
    expect(json).not.toMatch(/77|conta_id|documentoFisicoId/)
  })

  it('sem conflito não há pendência BTG', async () => {
    await processar(MAIO)
    expect(await obterPendenciasVigenciaBtg(opened.db)).toEqual({ estado: 'ok', conflitos: [] })
  })

  it('Meus Proventos: o conflito nunca soma e impede o mês de ser apresentado como completo', async () => {
    await processar(MAIO)
    // Controle: sem conflito, maio é completo.
    const antes = await obterRendasRecebidasMensal(opened.db, { ano: 2026, mes: 5 })
    expect(antes).toMatchObject({ estado: 'disponivel', totalRecebido: '30.00' })
    expect(antes.estado === 'disponivel' && antes.cobertura.estado).toBe('completa')

    await processar(MAIO_EMPATE)
    const depois = await obterRendasRecebidasMensal(opened.db, { ano: 2026, mes: 5 })
    expect(depois.estado).toBe('disponivel')
    if (depois.estado !== 'disponivel') return
    expect(depois.totalRecebido).toBe('30.00') // só o vigente; os R$ 77 do candidato não entram
    expect(depois.cobertura).toMatchObject({ estado: 'parcial', conflitoVigencia: true })
  })

  it('mês zero legítimo deixa de ser afirmado quando um conflito toca o mês', async () => {
    // Vigente de maio SEM créditos + candidato em conflito (mesmo período) COM crédito: maio não pode virar "zero legítimo".
    await processar({ ...MAIO, movimentos: [{ data: '2026-05-05', descricao: 'PIX RECEBIDO TESTE', valor: 1 }] })
    await processar(MAIO_EMPATE)
    const m = await obterRendasRecebidasMensal(opened.db, { ano: 2026, mes: 5 })
    expect(m).toMatchObject({ estado: 'ausente', motivo: 'conflito-de-vigencia' })

    const proventos = await lerProventosDoMes(opened.db, { ano: 2026, mes: 5 })
    expect(proventos).toMatchObject({ estado: 'ausente', motivo: 'conflito-de-vigencia' })
    expect(situacaoDoProvento('Dividendos', proventos)).toMatchObject({ situacao: 'ausencia-nao-confirmada', motivo: 'conflito-de-vigencia', totalCentavos: null })
  })

  it('Receitas identificadas: com créditos e conflito, o grupo fica "cobertura parcial" com motivo de conflito', async () => {
    await processar(MAIO)
    await processar(MAIO_EMPATE)
    const proventos = await lerProventosDoMes(opened.db, { ano: 2026, mes: 5 })
    expect(proventos).toMatchObject({ estado: 'disponivel', coberturaCompleta: false, conflitoVigencia: true })
    expect(situacaoDoProvento('Dividendos', proventos)).toMatchObject({ situacao: 'cobertura-parcial', motivo: 'conflito-de-vigencia', totalCentavos: 3000 })
  })

  it('visão anual: o ano não é completo e a conta de meses cobertos exclui o mês em conflito', async () => {
    await processar(MAIO)
    await processar(MAIO_EMPATE)
    const anual = await obterRendasAnuais(opened.db, 2026)
    expect(anual.proventos.estado).toBe('disponivel')
    if (anual.proventos.estado !== 'disponivel') return
    expect(anual.proventos.anoCompleto).toBe(false)
    expect(anual.proventos.meses[4]).toMatchObject({ mes: 5, estado: 'com-renda', cobertura: { estado: 'parcial', conflitoVigencia: true } })
    expect(anual.proventos.mesesComCoberturaCompleta).toBe(0)
    expect(anual.tipos.find((t) => t.tipo === 'Dividendos')?.motivo).toMatch(/conflito de versão/)
  })

  it('períodos disponíveis continuam vindo só do fato vigente', async () => {
    await processar(MAIO)
    await processar(MAIO_EMPATE)
    const p = await listarPeriodosRendasRecebidas(opened.db)
    expect(p).toMatchObject({ estado: 'disponivel', periodos: [{ ano: 2026, mes: 5 }] })
  })

  it('vigente sem créditos + conflito com créditos: a lista de períodos sinaliza o conflito (vazio não é "sem proventos")', async () => {
    await processar({ ...MAIO, movimentos: [{ data: '2026-05-05', descricao: 'PIX RECEBIDO TESTE', valor: 1 }] })
    expect(await listarPeriodosRendasRecebidas(opened.db)).toEqual({ estado: 'disponivel', periodos: [], processamentoDesatualizado: false })
    await processar(MAIO_EMPATE)
    expect(await listarPeriodosRendasRecebidas(opened.db)).toEqual({ estado: 'disponivel', periodos: [], processamentoDesatualizado: false, conflitoVigencia: true })
  })

  it('DESCARTAR o candidato: preservado como substituído, auditado, o vigente intacto e o mês volta a ser completo', async () => {
    const vigente = await processar(MAIO)
    const cand = await processar(MAIO_EMPATE)
    const r = await obterPendenciasVigenciaBtg(opened.db)
    if (r.estado !== 'ok') throw new Error('leitura')

    const res = await aplicarVigenciaBtg(opened.db, { ref: 'c1', impressao: r.conflitos[0]!.impressao, decisao: 'descartar' })
    expect(res).toEqual({ resultado: 'aplicado' })

    expect(await estadoDe(cand)).toMatchObject({ estado: 'substituido', motivo: 'decisao-humana-descartar-candidato' })
    expect((await estadoDe(vigente)).estado).toBe('vigente')
    const hist = await listarHistoricoVigenciaExtratoConta(opened.db, cand)
    expect(hist.map((h) => [h.estado_anterior, h.estado_novo, h.motivo])).toEqual([
      [null, 'conflito', 'emissao-empatada'],
      ['conflito', 'substituido', 'decisao-humana-descartar-candidato']
    ])
    expect(await obterPendenciasVigenciaBtg(opened.db)).toEqual({ estado: 'ok', conflitos: [] })
    const m = await obterRendasRecebidasMensal(opened.db, { ano: 2026, mes: 5 })
    expect(m).toMatchObject({ estado: 'disponivel', totalRecebido: '30.00' })
    expect(m.estado === 'disponivel' && m.cobertura).toEqual({ estado: 'completa', contasConhecidas: 1, contasComCoberturaCompleta: 1 })
  })

  it('ADOTAR o candidato (cobre por inteiro o vigente): vigente vira substituído, candidato passa a contar UMA vez, sem duplicação', async () => {
    const vigente = await processar(MAIO)
    const cand = await processar(MAIO_EMPATE)
    const r = await obterPendenciasVigenciaBtg(opened.db)
    if (r.estado !== 'ok') throw new Error('leitura')

    expect(await aplicarVigenciaBtg(opened.db, { ref: 'c1', impressao: r.conflitos[0]!.impressao, decisao: 'adotar' })).toEqual({ resultado: 'aplicado' })

    expect(await estadoDe(vigente)).toMatchObject({ estado: 'substituido', motivo: 'substituido-por-decisao-humana', substituidoPor: cand })
    expect(await estadoDe(cand)).toMatchObject({ estado: 'vigente', motivo: 'decisao-humana-adotar-candidato' })
    const rendas = await listarRendasRecebidasVigentes(opened.db)
    expect(rendas.map((x) => [x.documentoFisicoId === cand, x.valorCreditado])).toEqual([[true, '77.00']])
    const m = await obterRendasRecebidasMensal(opened.db, { ano: 2026, mes: 5 })
    expect(m).toMatchObject({ estado: 'disponivel', totalRecebido: '77.00' })
    expect(m.estado === 'disponivel' && m.cobertura.estado).toBe('completa')
    // Preservação: o fato original do vigente anterior segue gravado (nada apagado) e o histórico registra a troca.
    const histAntigo = await listarHistoricoVigenciaExtratoConta(opened.db, vigente)
    expect(histAntigo.map((h) => h.motivo)).toEqual([null, 'substituido-por-decisao-humana'])
  })

  it('ADOTAR é recusado quando o candidato não cobre por inteiro o vigente — nada muda', async () => {
    const vigente = await processar({ ...MAIO, ini: '2026-05-01', fim: '2026-05-25' })
    const cand = await processar({ ini: '2026-05-17', fim: '2026-05-30', emitido: '17/06/26 10:00', abertura: 130, movimentos: [{ data: '2026-05-20', descricao: DIVIDENDO, valor: 8 }] })
    const r = await obterPendenciasVigenciaBtg(opened.db)
    if (r.estado !== 'ok') throw new Error('leitura')
    expect(r.conflitos[0]).toMatchObject({ motivo: 'sobreposicao-parcial', podeAdotar: false, motivoNaoAdotar: 'sobreposicao-parcial-com-vigente' })

    const res = await aplicarVigenciaBtg(opened.db, { ref: 'c1', impressao: r.conflitos[0]!.impressao, decisao: 'adotar' })
    expect(res).toMatchObject({ resultado: 'recusado', motivo: 'recusada', requerRevisao: false })
    expect((await estadoDe(vigente)).estado).toBe('vigente')
    expect((await estadoDe(cand)).estado).toBe('conflito')
  })

  it('estado antigo: se algo mudou desde a leitura, a decisão é recusada e pede nova revisão', async () => {
    await processar(MAIO)
    const cand = await processar(MAIO_EMPATE)
    const r = await obterPendenciasVigenciaBtg(opened.db)
    if (r.estado !== 'ok') throw new Error('leitura')
    // Outro conflito chega entre a leitura e a decisão e muda a ordem/estado.
    await processar({ ...MAIO, movimentos: [{ data: '2026-05-05', descricao: DIVIDENDO, valor: 55 }] })
    const res = await aplicarVigenciaBtg(opened.db, { ref: 'c1', impressao: '0'.repeat(32), decisao: 'adotar' })
    expect(res).toMatchObject({ resultado: 'recusado', motivo: 'estado-antigo', requerRevisao: true })
    expect((await estadoDe(cand)).estado).toBe('conflito')
  })

  it('decisão repetida sobre conflito já resolvido não altera nada', async () => {
    await processar(MAIO)
    await processar(MAIO_EMPATE)
    const r = await obterPendenciasVigenciaBtg(opened.db)
    if (r.estado !== 'ok') throw new Error('leitura')
    const entrada = { ref: 'c1', impressao: r.conflitos[0]!.impressao, decisao: 'descartar' as const }
    expect(await aplicarVigenciaBtg(opened.db, entrada)).toEqual({ resultado: 'aplicado' })
    expect(await aplicarVigenciaBtg(opened.db, entrada)).toMatchObject({ resultado: 'recusado', requerRevisao: true })
  })

  it('reemissão VÁLIDA (mais nova, mesmas bordas) continua substituindo sem duplicar e sem abrir pendência', async () => {
    await processar({ ...MAIO, emitido: '16/06/26 14:47' })
    await processar({ ...MAIO, emitido: '17/06/26 09:00', movimentos: [{ data: '2026-05-05', descricao: DIVIDENDO, valor: 10 }, { data: '2026-05-10', descricao: JCP, valor: 20 }] })
    expect(await obterPendenciasVigenciaBtg(opened.db)).toEqual({ estado: 'ok', conflitos: [] })
    const m = await obterRendasRecebidasMensal(opened.db, { ano: 2026, mes: 5 })
    expect(m).toMatchObject({ estado: 'disponivel', totalRecebido: '30.00', quantidade: 2 })
    expect(m.estado === 'disponivel' && m.cobertura.estado).toBe('completa')
  })
})
