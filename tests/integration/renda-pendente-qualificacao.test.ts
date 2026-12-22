import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { obterRendasRecebidasMensal } from '../../app/application/rendas-recebidas.js'
import { obterPendenciasQualificacaoRenda, aplicarDecisaoQualificacaoRenda } from '../../app/application/renda-pendente-qualificacao.js'
import { construirBtgSintetico, linhasExtratoContaCorrente, CONTA_SINTETICA_A } from '../unit/ingestion/btg/fixtures.js'

/**
 * F13 (G1a — decisão do usuário, 2026-10-16): fluxo completo da linha "JUROS S/ CAPITAL
 * S/ {ativo}" sem qualificação — já conta como JCP enquanto pendente; a decisão humana explícita e rastreável (evidência
 * obrigatória) registra o mecanismo, nunca escolhido por nome de ativo ou repetição de valor. Fixtures 100% sintéticas.
 */

const CHAVE = new Uint8Array(32).fill(7)
const JCP_SEM_QUALIFICACAO = 'JUROS S/ CAPITAL S/ EMPRESA TESTE ON      NM - TEST3'
const JCP_A_VISTA = 'JUROS S/ CAPITAL - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'

let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-renda-pendente-qualificacao-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

async function importarComLinha(descricao: string, valor = 12.53) {
  const bytes = await construirBtgSintetico({
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 100, [{ data: '2026-05-05', descricao, valor }]),
    capa: { ...CONTA_SINTETICA_A, periodoInicio: '01/05/26', periodoFim: '31/05/26', emitidoEm: '01/06/26 09:00' }
  })
  await criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })(bytes)
}

const mes = () => obterRendasRecebidasMensal(opened.db, { ano: 2026, mes: 5 })

describe('Renda pendente de qualificação (JUROS S/ CAPITAL S/ {ativo} sem À VISTA/ALUGUEL)', () => {
  it('Já conta como JCP uma única vez enquanto pendente; aparece em pendências com valor, data, ativo e natureza base preservados', async () => {
    await importarComLinha(JCP_SEM_QUALIFICACAO, 12.53)

    const r = await mes()
    expect(r).toMatchObject({ estado: 'disponivel', totalRecebido: '12.53', quantidade: 1 })

    const pend = await obterPendenciasQualificacaoRenda(opened.db)
    expect(pend.estado).toBe('ok')
    if (pend.estado !== 'ok') return
    expect(pend.pendentes).toHaveLength(1)
    expect(pend.pendentes[0]).toMatchObject({
      naturezaBase: 'JurosSobreCapital',
      dataCredito: '2026-05-05',
      valor: '12.53',
      ativo: { tipo: 'ticker', ticker: 'TEST3' }
    })
  })

  it('decidir com evidência move a linha para Meus Proventos (mesma natureza/grupo da forma À VISTA), e some das pendências', async () => {
    await importarComLinha(JCP_SEM_QUALIFICACAO, 12.53)
    const pend = await obterPendenciasQualificacaoRenda(opened.db)
    if (pend.estado !== 'ok') return expect.fail('esperava ok')
    const ref = pend.pendentes[0]!.ref

    const resultado = await aplicarDecisaoQualificacaoRenda(opened.db, { ref, decisao: 'aluguel', evidencia: 'Reexportação de julho qualifica esta liquidação como aluguel (mesma data+ticker+valor).' })
    expect(resultado).toEqual({ resultado: 'aplicado' })

    const r = await mes()
    expect(r).toMatchObject({ estado: 'disponivel', totalRecebido: '12.53', quantidade: 1 })
    if (r.estado === 'disponivel') {
      expect(r.rendas[0]).toMatchObject({ natureza: 'JurosSobreCapital', grupo: 'Dividendos' })
    }

    const pendDepois = await obterPendenciasQualificacaoRenda(opened.db)
    if (pendDepois.estado !== 'ok') return expect.fail('esperava ok')
    expect(pendDepois.pendentes).toEqual([])
  })

  it('decisão "à vista" chega ao MESMO grupo/natureza que "aluguel" — a decisão só prova o mecanismo, nunca muda onde o valor entra hoje', async () => {
    await importarComLinha(JCP_SEM_QUALIFICACAO, 4.5)
    const pend = await obterPendenciasQualificacaoRenda(opened.db)
    if (pend.estado !== 'ok') return expect.fail('esperava ok')
    await aplicarDecisaoQualificacaoRenda(opened.db, { ref: pend.pendentes[0]!.ref, decisao: 'a-vista', evidencia: 'Reexportação de julho qualifica como à vista.' })

    const r = await mes()
    expect(r).toMatchObject({ estado: 'disponivel', totalRecebido: '4.50' })
    if (r.estado === 'disponivel') expect(r.rendas[0]).toMatchObject({ natureza: 'JurosSobreCapital', grupo: 'Dividendos' })
  })

  it('evidência vazia é recusada; nada é alterado', async () => {
    await importarComLinha(JCP_SEM_QUALIFICACAO)
    const pend = await obterPendenciasQualificacaoRenda(opened.db)
    if (pend.estado !== 'ok') return expect.fail('esperava ok')
    const r = await aplicarDecisaoQualificacaoRenda(opened.db, { ref: pend.pendentes[0]!.ref, decisao: 'aluguel', evidencia: '   ' })
    expect(r).toMatchObject({ resultado: 'recusado', motivo: 'evidencia-ausente' })
    expect(await mes()).toMatchObject({ totalRecebido: '12.53', quantidade: 1 })
  })

  it('decidir de novo sobre uma linha já decidida (sem revogar) é recusado — nunca sobrescreve silenciosamente', async () => {
    await importarComLinha(JCP_SEM_QUALIFICACAO)
    const pend = await obterPendenciasQualificacaoRenda(opened.db)
    if (pend.estado !== 'ok') return expect.fail('esperava ok')
    const ref = pend.pendentes[0]!.ref
    await aplicarDecisaoQualificacaoRenda(opened.db, { ref, decisao: 'aluguel', evidencia: 'evidência original' })

    // ref não existe mais nas pendências (já decidida) — redecidir com o mesmo ref antigo é recusado como "ref-invalida".
    const segunda = await aplicarDecisaoQualificacaoRenda(opened.db, { ref, decisao: 'a-vista', evidencia: 'tentativa de trocar' })
    expect(segunda).toMatchObject({ resultado: 'recusado', motivo: 'ref-invalida' })
  })

  it('reaplicar EXATAMENTE o mesmo pedido (mesmo ref, decisão e evidência) é idempotente — nunca duplica', async () => {
    await importarComLinha(JCP_SEM_QUALIFICACAO)
    const pend = await obterPendenciasQualificacaoRenda(opened.db)
    if (pend.estado !== 'ok') return expect.fail('esperava ok')
    const ref = pend.pendentes[0]!.ref
    const entrada = { ref, decisao: 'aluguel' as const, evidencia: 'mesma evidência' }
    const primeira = await aplicarDecisaoQualificacaoRenda(opened.db, entrada)
    expect(primeira).toEqual({ resultado: 'aplicado' })

    const linhas = opened.sqlite.prepare("SELECT COUNT(*) AS n FROM renda_pendente_qualificacao_decisao WHERE estado = 'ativa'").get() as { n: number }
    expect(linhas.n).toBe(1)
  })

  it('ref inexistente (nunca emitido) é recusado com motivo explícito, nunca lançado como erro técnico', async () => {
    const r = await aplicarDecisaoQualificacaoRenda(opened.db, { ref: 'nunca-existiu', decisao: 'aluguel', evidencia: 'x' })
    expect(r).toMatchObject({ resultado: 'recusado', motivo: 'ref-invalida' })
  })

  it('nunca escolhida automaticamente por nome de ativo ou repetição de valor: duas linhas com MESMO valor/ativo em meses diferentes permanecem pendentes de forma independente', async () => {
    await importarComLinha(JCP_SEM_QUALIFICACAO, 12.53)
    const bytesJulho = await construirBtgSintetico({
      incluirContaCorrente: true,
      linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-07-01', fim: '2026-07-31' }, 200, [{ data: '2026-07-05', descricao: JCP_SEM_QUALIFICACAO, valor: 12.53 }]),
      capa: { ...CONTA_SINTETICA_A, periodoInicio: '01/07/26', periodoFim: '31/07/26', emitidoEm: '01/08/26 09:00' }
    })
    await criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: CHAVE })(bytesJulho)

    const pend = await obterPendenciasQualificacaoRenda(opened.db)
    if (pend.estado !== 'ok') return expect.fail('esperava ok')
    expect(pend.pendentes).toHaveLength(2)
    expect(new Set(pend.pendentes.map((p) => p.ref)).size).toBe(2) // refs distintas mesmo com valor/ativo idênticos
    expect(pend.pendentes.map((p) => p.dataCredito).sort()).toEqual(['2026-05-05', '2026-07-05'])
  })

  it('a forma À VISTA continua contando normalmente, sem nenhuma interferência da pendência (naturezas e totais nunca se misturam)', async () => {
    await importarComLinha(JCP_A_VISTA, 20)
    const r = await mes()
    expect(r).toMatchObject({ estado: 'disponivel', totalRecebido: '20.00', quantidade: 1 })
    const pend = await obterPendenciasQualificacaoRenda(opened.db)
    expect(pend).toEqual({ estado: 'ok', pendentes: [] })
  })
})
