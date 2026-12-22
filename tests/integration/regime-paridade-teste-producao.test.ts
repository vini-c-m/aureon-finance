import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { resolverRegimeDeLeitura, type EntradaRegimeDeLeitura } from '../../app/application/regime-de-leitura.js'
import { obterFinanceiroMensal, listarMesesFinanceiroDisponiveis } from '../../app/application/financeiro-mensal.js'
import { consultarGrupoVigenciaSantander, aplicarEscolhaVigenciaSantander } from '../../app/persistence/repositorio-decisao-vigencia-santander.js'

/**
 * Paridade entre regime de TESTE e regime de PRODUÇÃO. Regra única em `regime-gate.ts`: produção = gates ligados
 * teste sem override = igual à produção; override explícito (qualquer valor definido que não seja `ativo`) desliga.
 * Cenário Santander 100% sintético (`tests/fixtures/santander-sintetico`): original + reexportação com bytes diferentes
 * (equivalente) + divergente, com decisão humana escolhendo o original.
 */
const FIX = path.resolve(process.cwd(), 'tests/fixtures/santander-sintetico')
const bytes = (nome: string) => new Uint8Array(readFileSync(path.join(FIX, nome)))
const CHAVE = new Uint8Array(32).fill(7)
const NOMES = {
  filtroSantander: 'AUREON_FILTRO_VIGENCIA_SANTANDER',
  filtroItau: 'AUREON_FILTRO_VIGENCIA_ITAU',
  competenciaItau: 'AUREON_COMPETENCIA_ITAU_POR_VENCIMENTO'
}

let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-paridade-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (opened.sqlite.open) opened.sqlite.close()
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const PRODUCAO: EntradaRegimeDeLeitura = { modoTeste: false, env: {} }
const TESTE_SEM_OVERRIDE: EntradaRegimeDeLeitura = { modoTeste: true, env: {} }
const TESTE_DESLIGADO_EXPLICITO: EntradaRegimeDeLeitura = {
  modoTeste: true,
  env: { [NOMES.filtroSantander]: '', [NOMES.filtroItau]: '', [NOMES.competenciaItau]: '' }
}
const TUDO_LIGADO = { filtroVigenciaSantander: true, filtroVigenciaItau: true, atribuirCompetenciaItau: true }
const TUDO_DESLIGADO = { filtroVigenciaSantander: false, santanderIndeterminado: false, filtroVigenciaItau: false, itauIndeterminado: false, atribuirCompetenciaItau: false }

describe('Resolvedor de regime: teste sem override ≡ produção', () => {
  it('banco vazio: produção e teste sem override resolvem o MESMO regime (todos os gates ligados)', async () => {
    const producao = await resolverRegimeDeLeitura(opened.db, PRODUCAO)
    const teste = await resolverRegimeDeLeitura(opened.db, TESTE_SEM_OVERRIDE)
    expect(teste).toEqual(producao)
    expect(producao).toMatchObject(TUDO_LIGADO)
  })

  it('variáveis de ambiente nunca alteram a produção', async () => {
    expect(await resolverRegimeDeLeitura(opened.db, { modoTeste: false, env: TESTE_DESLIGADO_EXPLICITO.env })).toEqual(
      await resolverRegimeDeLeitura(opened.db, PRODUCAO)
    )
  })

  it('override explícito vazio ou "desligado" desliga cada gate; "ativo" liga', async () => {
    for (const valor of ['', 'desligado']) {
      const env = { [NOMES.filtroSantander]: valor, [NOMES.filtroItau]: valor, [NOMES.competenciaItau]: valor }
      expect(await resolverRegimeDeLeitura(opened.db, { modoTeste: true, env })).toEqual(TUDO_DESLIGADO)
    }
    const ativo = { [NOMES.filtroSantander]: 'ativo', [NOMES.filtroItau]: 'ativo', [NOMES.competenciaItau]: 'ativo' }
    expect(await resolverRegimeDeLeitura(opened.db, { modoTeste: true, env: ativo })).toMatchObject(TUDO_LIGADO)
  })

  it('gates independentes; desligar o Itaú desliga a competência Itaú (gate composto)', async () => {
    const soSantanderOff = await resolverRegimeDeLeitura(opened.db, { modoTeste: true, env: { [NOMES.filtroSantander]: '' } })
    expect(soSantanderOff).toMatchObject({ filtroVigenciaSantander: false, filtroVigenciaItau: true, atribuirCompetenciaItau: true })
    const soItauOff = await resolverRegimeDeLeitura(opened.db, { modoTeste: true, env: { [NOMES.filtroItau]: '' } })
    expect(soItauOff).toMatchObject({ filtroVigenciaSantander: true, filtroVigenciaItau: false, atribuirCompetenciaItau: false })
    const soCompetenciaOff = await resolverRegimeDeLeitura(opened.db, { modoTeste: true, env: { [NOMES.competenciaItau]: '' } })
    expect(soCompetenciaOff).toMatchObject({ filtroVigenciaSantander: true, filtroVigenciaItau: true, atribuirCompetenciaItau: false })
  })
})

describe('Santander (original + equivalente + divergente + decisão pelo original): teste sem override ≡ produção', () => {
  it('totais idênticos entre teste sem override e produção; override explícito devolve o regime sem filtro', async () => {
    const proc = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
    for (const nome of ['original.pdf', 'equivalente.pdf', 'divergente.pdf']) await proc(bytes(nome))
    const originalId = identificarDocumentoFisico(bytes('original.pdf')).id
    const meses = await listarMesesFinanceiroDisponiveis(opened.db)
    expect(meses.length).toBeGreaterThan(0)
    const periodo = meses[0]!
    const conta = opened.sqlite.prepare('SELECT conta_id c FROM extrato_santander_escopo LIMIT 1').get() as { c: string }
    const referencia = { contaId: conta.c, ano: periodo.ano, mes: periodo.mes }
    const grupo = await consultarGrupoVigenciaSantander(opened.db, referencia)
    await aplicarEscolhaVigenciaSantander(opened.db, { referencia, impressaoEsperada: grupo.impressao, documentoEscolhidoId: originalId, correcoesReconhecidas: {} })

    const ler = async (entrada: EntradaRegimeDeLeitura) => {
      const regime = await resolverRegimeDeLeitura(opened.db, entrada)
      const f = await obterFinanceiroMensal(opened.db, periodo, regime)
      return { filtroSantander: regime.filtroVigenciaSantander, entradas: f.fluxo.entradasValor, saidas: f.fluxo.saidasValor, resultado: f.fluxo.resultadoValor }
    }
    const producao = await ler(PRODUCAO)
    const teste = await ler(TESTE_SEM_OVERRIDE)
    const desligado = await ler(TESTE_DESLIGADO_EXPLICITO)
    expect(teste).toEqual(producao)
    // Só o original vale (200 de entradas, 40 de saídas); equivalente e divergente não somam.
    expect(producao).toEqual({ filtroSantander: true, entradas: '200.00', saidas: '40.00', resultado: '160.00' })
    // Desligamento explícito (regime informativo): soma os três extratos (200 + 200 + 275 de entradas) — prova que o override segue funcionando.
    expect(desligado).toEqual({ filtroSantander: false, entradas: '675.00', saidas: '120.00', resultado: '555.00' })
  })
})
