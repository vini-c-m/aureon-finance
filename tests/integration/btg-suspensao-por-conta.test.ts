import { test, expect, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { openDatabase, closeDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { substituirReferenciaEmCopia, provarContinuidadeBtgEmCopia } from '../../app/application/continuidade-btg-em-copia.js'
import { listarEscoposExtratoConta, listarRendasRecebidasVigentes, listarFluxosContaVigentes, listarCoberturaVigente, listarCoberturaEmConflito, listarConflitosVigenciaBtg, decidirConflitoVigenciaBtg } from '../../app/persistence/repositorio-vigencia-extrato-conta.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { obterRendasAnuais } from '../../app/application/rendas-anuais.js'
import { obterRendasRecebidasMensal, listarPeriodosRendasRecebidas } from '../../app/application/rendas-recebidas.js'
import { obterReceitasIdentificadasDoMes, type ContextoReceitasMes } from '../../app/application/receitas-identificadas.js'
import { listarCandidatasDeFluxos, recalcularCandidatasDeFluxos } from '../../app/application/correspondencias-fluxo.js'
import { sincronizarCandidatas } from '../../app/persistence/repositorio-correspondencia-fluxo.js'
import { decidirFluxo, resolverFluxosDoEscopo } from '../../app/application/decisoes-fluxo.js'
import { obterRevisaoFluxosConta } from '../../app/application/revisao-fluxos-conta.js'
import { obterPendenciasVigenciaBtg } from '../../app/application/vigencia-btg-pendencias.js'
import { listarAluguelAcoesVigentes } from '../../app/persistence/repositorio-aluguel-acoes.js'
import { listarPendenciasQualificacaoRenda } from '../../app/persistence/repositorio-renda-pendente-qualificacao.js'
import { listarRetornoInformado } from '../../app/persistence/repositorio-retorno-fundos.js'
import { obterAluguelAcoesAnual } from '../../app/application/aluguel-acoes.js'
import { obterMinhaRentabilidade } from '../../app/application/minha-rentabilidade.js'
import { obterRetornoInformado } from '../../app/application/retorno-informado.js'
import { obterPendenciasQualificacaoRenda } from '../../app/application/renda-pendente-qualificacao.js'
import { cadastrarReceitaManual, decidirCoincidencia, obterReceitaManual } from '../../app/application/receita-manual.js'
import { construirBtgSintetico, linhasExtratoContaCorrente, CONTA_SINTETICA_A, CONTA_SINTETICA_B } from '../unit/ingestion/btg/fixtures.js'

const C = { ...CONTA_SINTETICA_A, conta: 'CT-SINT-990011225' }
const mes = { ano: 2026, mes: 5 }
const ctx: ContextoReceitasMes = {
  salario: { quantidade: 0, centavos: 0 }, temTransacoesNoMes: false, movimentacoesNosTotais: 0, integridadeCompleta: true,
  vigencia: { estado: 'sem-extrato-santander', filtroAtivo: false, totaisSantanderIndeterminados: false, extratos: 0, emConflito: 0, naoVigentes: 0, naoAvaliados: 0, vigentes: 0, decisoesForaDaVigencia: 0, correcoesNaoReconhecidas: 0, totaisIncluemDocumentosNaoVigentes: false }
}

async function documento(conta: typeof CONTA_SINTETICA_A, renda: number, parcial = false, fluxo = 0) {
  const inicio = parcial ? '2026-05-15' : '2026-05-01', fim = parcial ? '2026-06-15' : '2026-05-31'
  return construirBtgSintetico({ incluirReceita: false, incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio, fim }, 10000, [
      { data: inicio, descricao: 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3', valor: renda },
      ...(fluxo ? [{ data: inicio, descricao: fluxo < 0 ? 'ENVIO TRANSFERÊNCIA - CONTRAPARTE FICTICIA' : 'RECEBIMENTO TRANSFERÊNCIA - CONTRAPARTE FICTICIA', valor: fluxo }] : [])
    ]),
    capa: { ...conta, titular: 'Pessoa ficticia', periodoInicio: parcial ? '15/05/26' : '01/05/26', periodoFim: parcial ? '15/06/26' : '31/05/26', emitidoEm: parcial ? '16/06/26 09:00' : '01/06/26 09:00' }
  })
}

async function ambiente() {
  const destino = path.join(mkdtempSync(path.join(tmpdir(), 'aureon-p1-contas-')), 'teste.db')
  vi.stubEnv('AUREON_TEST_MODE', 'true'); vi.stubEnv('AUREON_RECUPERACAO_HISTORICA', 'copia'); vi.stubEnv('AUREON_DISPOSABLE_DB_PATH', destino)
  const banco = openDatabase(destino), antiga = randomBytes(32), nova = randomBytes(32)
  const processar = (bytes: Uint8Array) => criarProcessadorComPersistencia(banco.db, { chaveIdentidadeConta: nova })(bytes)
  const a = await documento(CONTA_SINTETICA_A, 10, false, -100), b = await documento(CONTA_SINTETICA_B, 20, false, 100), c = await documento(C, 30)
  for (const bytes of [a, b]) await criarProcessadorComPersistencia(banco.db, { chaveIdentidadeConta: antiga })(bytes)
  await substituirReferenciaEmCopia(banco, nova, 'perda-confirmada')
  await provarContinuidadeBtgEmCopia(banco, a, nova)
  await provarContinuidadeBtgEmCopia(banco, b, nova)
  await processar(c)
  const contaA = (await listarFluxosContaVigentes(banco.db)).find(f => f.sentido === 'saida')!.contaId
  return { banco, antiga, nova, processar, contaA, fechar: async () => { antiga.fill(0); nova.fill(0); await closeDatabase(banco); vi.unstubAllEnvs() } }
}
async function resolver(b: Awaited<ReturnType<typeof ambiente>>) {
  const c = (await listarConflitosVigenciaBtg(b.banco.db))[0]!
  await decidirConflitoVigenciaBtg(b.banco.db, { documentoFisicoId: c.documentoFisicoId, versaoEsperada: c.versao,
    vigentesEsperados: c.sobrepostos.map(v => ({ documentoFisicoId: v.documentoFisicoId, versao: v.versao })), decisao: 'descartar' })
}
const soma = (r: { valorCentavos: number }[]) => r.reduce((s, r) => s + r.valorCentavos, 0)

test('repositório: A suspensa não contamina B independente nem C; resolver restaura exatamente o histórico', async () => {
  const a = await ambiente()
  try {
    const antes = await listarRendasRecebidasVigentes(a.banco.db)
    expect(soma(antes)).toBe(6000)
    await a.processar(await documento(CONTA_SINTETICA_A, 99, true))
    const depois = await listarRendasRecebidasVigentes(a.banco.db)
    expect(depois.map(r => r.valorCentavos).sort((x,y) => x-y)).toEqual([2000, 3000])
    expect(soma(depois)).toBe(5000)
    expect(depois.contasSuspensas).toContain(a.contaA)
    expect(depois.contasSuspensas).toHaveLength(2)
    for (const ler of [listarFluxosContaVigentes, listarCoberturaVigente, listarCoberturaEmConflito]) {
      const leitura = await ler(a.banco.db)
      expect(leitura.contasSuspensas).toEqual(depois.contasSuspensas)
      expect(leitura.every(l => !depois.contasSuspensas.includes(l.contaId))).toBe(true)
    }
    expect((await listarPeriodosRendasRecebidas(a.banco.db)).coberturaBtg).toEqual({ estado: 'parcial', contasSuspensas: ['Conta BTG 1'] })
    for (const ler of [listarAluguelAcoesVigentes, listarPendenciasQualificacaoRenda, listarRetornoInformado]) {
      expect((await ler(a.banco.db)).contasSuspensas).toEqual(depois.contasSuspensas)
    }
    for (const ler of [obterMinhaRentabilidade, obterRetornoInformado, obterPendenciasQualificacaoRenda]) {
      expect((await ler(a.banco.db)).coberturaBtg).toEqual({ estado: 'parcial', contasSuspensas: ['Conta BTG 1'] })
    }
    expect(await obterAluguelAcoesAnual(a.banco.db, 2026)).toMatchObject({ estado: 'indisponivel', coberturaBtg: { estado: 'parcial' } })
    await resolver(a)
    expect(await listarRendasRecebidasVigentes(a.banco.db)).toEqual(antes)
    expect((await listarEscoposExtratoConta(a.banco.db)).filter(e => e.estado === 'vigente')).toHaveLength(3)
  } finally { await a.fechar() }
})

test.each(['financeiro-mensal', 'rendas-anuais', 'receitas-identificadas'] as const)('%s: totais exatos antes/durante/depois e estado parcial explícito', async consumidor => {
  const a = await ambiente()
  try {
    const ler = async () => consumidor === 'financeiro-mensal' ? obterFinanceiroMensal(a.banco.db, mes)
      : consumidor === 'rendas-anuais' ? obterRendasAnuais(a.banco.db, 2026) : obterReceitasIdentificadasDoMes(a.banco.db, mes, ctx)
    const valor = (r: Awaited<ReturnType<typeof ler>>) => 'proventos' in r ? r.proventos.estado === 'disponivel' ? r.proventos.total : null
      : 'receitasIdentificadas' in r ? r.receitasIdentificadas.grupos.find(g => g.grupo === 'Dividendos')!.total : r.grupos.find(g => g.grupo === 'Dividendos')!.total
    const antes = await ler()
    expect(valor(antes)).toBe('60.00'); expect(antes.coberturaBtg).toBeUndefined()
    await a.processar(await documento(CONTA_SINTETICA_A, 99, true))
    const durante = await ler()
    expect(valor(durante)).toBe('50.00')
    expect(durante.coberturaBtg).toEqual({ estado: 'parcial', contasSuspensas: ['Conta BTG 1'] })
    if ('proventos' in durante && durante.proventos.estado === 'disponivel') {
      expect(durante.proventos.anoCompleto).toBe(false)
      expect(durante.tipos.find(t => t.tipo === 'Dividendos')!.estado).toBe('parcial')
      expect(durante.tipos.find(t => t.tipo === 'RendimentosFii')!.total).toBeNull()
      expect(durante.proventos.meses.find(m => m.mes === 5)!.porGrupo.find(g => g.grupo === 'RendimentosFii')!.total).toBeNull()
    }
    if ('grupos' in durante) expect(durante.grupos.find(g => g.grupo === 'Dividendos')!.situacao).toBe('cobertura-parcial')
    await resolver(a)
    const restaurado = await ler()
    expect(valor(restaurado)).toBe('60.00')
    if ('receitasIdentificadas' in restaurado && 'receitasIdentificadas' in antes) {
      // O novo documento permanece auditável e pode aumentar a contagem de itens ainda não promovidos.
      expect(restaurado.receitasIdentificadas).toEqual(antes.receitasIdentificadas)
      expect(restaurado.fluxo).toEqual(antes.fluxo)
      expect(restaurado.coberturaBtg).toBeUndefined()
    } else expect(restaurado).toEqual(antes)
  } finally { await a.fechar() }
})

test('duas contas novas simultaneamente indeterminadas: omissões distintas, histórico válido preservado', async () => {
  const destino = path.join(mkdtempSync(path.join(tmpdir(), 'aureon-p1-indeterminadas-')), 'teste.db')
  vi.stubEnv('AUREON_TEST_MODE', 'true'); vi.stubEnv('AUREON_RECUPERACAO_HISTORICA', 'copia'); vi.stubEnv('AUREON_DISPOSABLE_DB_PATH', destino)
  const banco = openDatabase(destino), antiga = randomBytes(32), nova = randomBytes(32)
  try {
    await criarProcessadorComPersistencia(banco.db, { chaveIdentidadeConta: antiga })(await documento(CONTA_SINTETICA_A, 10))
    await substituirReferenciaEmCopia(banco, nova, 'perda-confirmada')
    for (const conta of [CONTA_SINTETICA_B, C]) await criarProcessadorComPersistencia(banco.db, { chaveIdentidadeConta: nova })(await documento(conta, 20))
    const leitura = await listarRendasRecebidasVigentes(banco.db)
    const ids = (await listarEscoposExtratoConta(banco.db)).filter(e => e.estado === 'conflito').map(e => e.contaId).sort()
    expect(leitura.contasSuspensas).toEqual(ids); expect(new Set(ids).size).toBe(2)
    expect(soma(leitura)).toBe(1000)
    expect((await obterPendenciasVigenciaBtg(banco.db))).toMatchObject({ estado: 'ok', conflitos: [{ conta: 'Conta BTG 1' }, { conta: 'Conta BTG 2' }] })
    expect((await obterRendasRecebidasMensal(banco.db, mes)).coberturaBtg?.contasSuspensas).toEqual(['Conta BTG 1', 'Conta BTG 2'])
  } finally { antiga.fill(0); nova.fill(0); await closeDatabase(banco); vi.unstubAllEnvs() }
})

test('correspondências: normal → suspensão → resolução preserva bytes persistidos, decisões e efeito; não vigente é distinto', async () => {
  const a = await ambiente()
  try {
    await recalcularCandidatasDeFluxos(a.banco.db)
    const candidata = (await listarCandidatasDeFluxos(a.banco.db))[0]!
    expect(candidata.estadoEvidencia).toBe('vigente')
    const fluxos = await listarFluxosContaVigentes(a.banco.db)
    const escopo = [...new Set(fluxos.map(f => f.contaId))]
    await decidirFluxo(a.banco.db, { fluxoReferencia: candidata.referenciaBtg, escopoContas: escopo, natureza: 'transferencia-entre-titulares', chaveSolicitacao: 'p1-preservacao-decisao' })
    const fotografia = async () => JSON.stringify(await Promise.all([
      a.banco.db.selectFrom('fluxo_correspondencia_candidata').selectAll().orderBy('id').execute(),
      a.banco.db.selectFrom('fluxo_decisao').selectAll().orderBy('fluxo_referencia').execute(),
      a.banco.db.selectFrom('fluxo_decisao_historico').selectAll().orderBy('id').execute()
    ]))
    const antes = await fotografia(), resolvidosAntes = await resolverFluxosDoEscopo(a.banco.db, escopo)
    await a.processar(await documento(CONTA_SINTETICA_A, 99, true))
    expect((await recalcularCandidatasDeFluxos(a.banco.db)).desativadas).toBe(0)
    expect((await sincronizarCandidatas(a.banco.db, [])).desativadas).toBe(0)
    expect(await fotografia()).toBe(antes)
    expect((await listarCandidatasDeFluxos(a.banco.db))[0]).toMatchObject({ ...candidata, estadoEvidencia: 'temporariamente-suspenso' })
    expect((await obterRevisaoFluxosConta(a.banco.db)).coberturaBtg?.estado).toBe('parcial')
    await expect(decidirFluxo(a.banco.db, { fluxoReferencia: candidata.referenciaContraparte, escopoContas: escopo, natureza: 'aporte-externo', chaveSolicitacao: 'p1-nao-reclassificar' })).rejects.toMatchObject({ codigo: 'temporariamente-suspenso' })
    await resolver(a)
    await recalcularCandidatasDeFluxos(a.banco.db)
    expect(await fotografia()).toBe(antes)
    expect(await listarCandidatasDeFluxos(a.banco.db)).toEqual([candidata])
    expect(await resolverFluxosDoEscopo(a.banco.db, escopo)).toEqual(resolvidosAntes)
    await a.processar(await documento(CONTA_SINTETICA_A, 10, false, -200))
    // Emissão empatada gera conflito comum, sem adotar nem apagar; o descarte mantém a prova anterior.
    await resolver(a)
    await sincronizarCandidatas(a.banco.db, [])
    expect((await listarCandidatasDeFluxos(a.banco.db))[0]).toMatchObject({ ativa: false, estadoEvidencia: 'nao-vigente' })
  } finally { await a.fechar() }
})

test('consumidor indireto: vínculo de receita manual é suspenso, nunca invalidado por busca BTG parcial', async () => {
  const a = await ambiente()
  try {
    const { receita } = await cadastrarReceitaManual(a.banco.db, { chaveSolicitacao: 'p1-receita-manual', descricao: 'Receita ficticia', valorCentavos: 1000, dataRecebimento: '2026-05-01', categoria: 'Receitas' })
    const candidato = receita.coincidencia!.candidatos[0]!
    const decisao = await decidirCoincidencia(a.banco.db, { receitaId: receita.id, candidatoRef: candidato.ref, decisao: 'vincular', chaveSolicitacao: 'p1-vinculo-manual' })
    expect(decisao.receita.coincidencia!.estado).toBe('vinculado-documental')
    const fotografia = async () => JSON.stringify(await Promise.all([
      a.banco.db.selectFrom('receita_manual_decisao').selectAll().orderBy('id').execute(),
      a.banco.db.selectFrom('receita_manual_decisao_historico').selectAll().orderBy('id').execute()
    ]))
    const antes = await fotografia()
    await a.processar(await documento(CONTA_SINTETICA_A, 99, true))
    const suspensa = (await obterReceitaManual(a.banco.db, receita.id))!
    expect(suspensa.coincidencia!.estado).toBe('verificacao-indisponivel')
    expect(suspensa.coincidencia!.fontes.btg).toBe('temporariamente-suspensa')
    expect(suspensa.elegivelParaSomaFutura).toBe(false)
    expect(await fotografia()).toBe(antes)
    await resolver(a)
    expect((await obterReceitaManual(a.banco.db, receita.id))!.coincidencia!.estado).toBe('vinculado-documental')
    expect(await fotografia()).toBe(antes)
  } finally { await a.fechar() }
})
