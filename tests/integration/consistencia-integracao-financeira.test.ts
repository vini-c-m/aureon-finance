import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { obterResumoHome } from '../../app/application/home.js'
import { obterRendasRecebidasMensal } from '../../app/application/rendas-recebidas.js'
import { obterEvolucaoPatrimonial } from '../../app/application/evolucao-patrimonial.js'
import { obterResumoCarteiraMensal } from '../../app/application/resumo-carteira.js'
import { obterRendasAnuais } from '../../app/application/rendas-anuais.js'
import { cadastrarReceitaManualIpc, decidirCoincidenciaIpc } from '../../app/application/receita-manual-ipc.js'
import type { FinanceiroMensalIpc, ReceitaManualIpc, ResultadoReceitaManualIpc } from '../../app/application/ipc-contract.js'
import { numerosFinanceiros, numerosHome } from './numeros-financeiro.js'
import { CONTA_SINTETICA_A, construirBtgSintetico, linhasExtratoContaCorrente, type MovimentoExtratoSintetico } from '../unit/ingestion/btg/fixtures.js'
import { construirOperacoesFinalizadasSintetico } from '../unit/ingestion/operacoes-finalizadas/fixtures.js'

/**
 * integração financeira entre Patrimônio e Finanças Pessoais: a MESMA renda aparece com o MESMO valor em Financeiro
 * (Receitas identificadas), Meus Proventos (mês) e Rendimentos por ano; nenhuma é contada duas vezes; Entradas/Saídas/Resultado/Home não
 * mudam; Resultado Realizado (inclusive negativo) nunca entra em Receitas; e o comparativo receitas × despesas distingue completo,
 * parcial e indisponível sem calcular diferença. 100% sintético, banco descartável.
 */
const CHAVE = new Uint8Array(32).fill(7)
const DIV = 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'
const JCP = 'JUROS S/ CAPITAL - À VISTA s/ EMPRESA TESTE ON      NM - TEST3'
const FII = 'RENDIMENTOS - À VISTA s/ FII TESTE    CI - TSTF11'
const MAIO = { ano: 2026, mes: 5 }

let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-consistencia-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (opened.sqlite.open) opened.sqlite.close()
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      // Windows pode manter o handle por instantes; pasta descartável.
    }
  }
})

const br = (i: string) => `${i.slice(8, 10)}/${i.slice(5, 7)}/${i.slice(2, 4)}`
async function importarBtg(movimentos: MovimentoExtratoSintetico[], fim = '2026-05-31') {
  const bytes = await construirBtgSintetico({
    incluirPosicao: false,
    incluirReceita: false,
    incluirFundos: false,
    incluirContaCorrente: true,
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-05-01', fim }, 100, movimentos),
    capa: { ...CONTA_SINTETICA_A, periodoInicio: br('2026-05-01'), periodoFim: br(fim), emitidoEm: '01/06/26 09:00' }
  })
  await criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })(bytes)
}
const MOVS: MovimentoExtratoSintetico[] = [
  { data: '2026-05-05', descricao: DIV, valor: 10.1 },
  { data: '2026-05-10', descricao: JCP, valor: 20.2 },
  { data: '2026-05-12', descricao: FII, valor: 0.05 },
  { data: '2026-05-20', descricao: 'TAXA REMUNERAÇÃO - BTC TEST3', valor: 4 } // aluguel: fora de tudo
]
const grupo = (f: FinanceiroMensalIpc, g: string) => f.receitasIdentificadas.grupos.find((x) => x.grupo === g)
let n = 0
const nova = () => `cons-${String(++n).padStart(4, '0')}-${Math.random().toString(16).slice(2, 10)}`
const ok = (r: ResultadoReceitaManualIpc): ReceitaManualIpc => {
  if (!r.ok) throw new Error(`esperava ok, veio ${r.motivo}`)
  return r.receita
}

describe('ausência de documentos: tudo indisponível, nada vira zero', () => {
  it('Financeiro, comparativo e rendimentos por ano sem nenhum documento', async () => {
    const f = await obterFinanceiroMensal(opened.db, MAIO)
    expect(f.comparacaoReceitasDespesas).toMatchObject({
      receitas: { completude: 'indisponivel', total: null },
      despesas: { completude: 'indisponivel', total: null },
      diferenca: null
    })
    expect(f.comparacaoReceitasDespesas!.motivosSemDiferenca.map((m) => m.codigo)).toEqual(
      expect.arrayContaining(['receitas-nao-completas', 'despesas-nao-completas', 'definicao-de-despesas-pendente'])
    )
    const anual = await obterRendasAnuais(opened.db, null)
    expect(anual.tipos.every((t) => t.total === null)).toBe(true)
    expect(anual.proventos).toEqual({ estado: 'ausente' })
  })
})

describe('a mesma renda, o mesmo valor, em todas as telas — e contada uma vez', () => {
  it('Receitas identificadas = Meus Proventos (mês) = Rendimentos por ano (mês); aluguel fora de todos', async () => {
    await importarBtg(MOVS)
    const f = await obterFinanceiroMensal(opened.db, MAIO)
    const mensal = await obterRendasRecebidasMensal(opened.db, MAIO)
    const anual = await obterRendasAnuais(opened.db, 2026)
    if (mensal.estado !== 'disponivel' || anual.proventos.estado !== 'disponivel') return expect.fail('esperava disponivel')

    expect(grupo(f, 'Dividendos')!.total).toBe('30.30')
    expect(grupo(f, 'RendimentosFii')!.total).toBe('0.05')
    expect(f.receitasIdentificadas.totalParcial).toBe('30.35')
    expect(mensal.totalRecebido).toBe('30.35')
    expect(mensal.porGrupo.map((g) => [g.grupo, g.total])).toEqual([['Dividendos', '30.30'], ['RendimentosFii', '0.05']])
    const maio = anual.proventos.meses[4]!
    expect(maio.total).toBe('30.35')
    expect(maio.porGrupo.map((g) => [g.grupo, g.total])).toEqual([['Dividendos', '30.30'], ['RendimentosFii', '0.05']])
    expect(anual.tipos.find((t) => t.tipo === 'Dividendos')!.total).toBe('30.30')
    expect(anual.tipos.find((t) => t.tipo === 'RendimentosFii')!.total).toBe('0.05')
    // O comparativo reaproveita o MESMO total, não recalcula
    expect(f.comparacaoReceitasDespesas!.receitas.total).toBe(f.receitasIdentificadas.totalParcial)
    // Aluguel (4,00) e seus descontos não aparecem em nenhuma leitura
    expect(JSON.stringify([f.receitasIdentificadas, mensal, anual.proventos])).not.toMatch(/"4\.00"|BTC/)
  })

  it('proventos não alteram Entradas, Saídas, Resultado observado nem a Home (estão fora dos lançamentos)', async () => {
    // `documentosProcessados` conta o arquivo importado (legitimamente muda); todo o resto da Home deve permanecer idêntico.
    const home = async () => ({ ...numerosHome(await obterResumoHome(opened.db)), documentosProcessados: 0 })
    const antes = { fin: numerosFinanceiros(await obterFinanceiroMensal(opened.db, MAIO)), home: await home() }
    await importarBtg(MOVS)
    const f = await obterFinanceiroMensal(opened.db, MAIO)
    expect(numerosFinanceiros(f)).toEqual(antes.fin)
    expect(await home()).toEqual(antes.home)
    expect(f.comparacaoReceitasDespesas!.relacaoComEntradas.find((r) => r.item.startsWith('Dividendos'))!.relacao).toBe('fora-das-entradas')
  })

  it('receita manual coincidente com o provento: pendente não soma, vinculada não soma (conta uma vez), distinta soma; Meus Proventos nunca a inclui', async () => {
    await importarBtg([{ data: '2026-05-05', descricao: DIV, valor: 10.1 }])
    const r = ok(await cadastrarReceitaManualIpc(opened.db, { chave: nova(), descricao: 'Dividendo lançado à mão', valor: '10,10', data: '2026-05-05', categoria: 'Receitas', subcategoria: null }))
    const total = async () => (await obterFinanceiroMensal(opened.db, MAIO)).receitasIdentificadas.totalParcial
    expect(await total()).toBe('10.10') // pendente: só o documento
    const vinculada = ok(await decidirCoincidenciaIpc(opened.db, { chave: r.chave, candidato: r.coincidencia!.candidatos[0]!.token, decisao: 'vincular', solicitacao: nova() }))
    expect(vinculada.coincidencia!.estado).toBe('vinculado-documental')
    expect(await total()).toBe('10.10') // vinculada: o fato documental já conta, uma vez
    ok(await decidirCoincidenciaIpc(opened.db, { chave: r.chave, candidato: r.coincidencia!.candidatos[0]!.token, decisao: 'distinto', solicitacao: nova() }))
    expect(await total()).toBe('20.20') // distinta: dois fatos
    const mensal = await obterRendasRecebidasMensal(opened.db, MAIO)
    if (mensal.estado !== 'disponivel') return expect.fail('esperava disponivel')
    expect(mensal.totalRecebido).toBe('10.10') // proventos recebidos nunca contêm a receita manual
  })
})

describe('cobertura incompleta: parcial é parcial, nunca completo', () => {
  it('extrato cobrindo só metade do mês: grupo com cobertura parcial, receitas "parcial", ano incompleto — e os totais continuam iguais entre telas', async () => {
    await importarBtg([{ data: '2026-05-05', descricao: DIV, valor: 10.1 }], '2026-05-15')
    const f = await obterFinanceiroMensal(opened.db, MAIO)
    expect(grupo(f, 'Dividendos')).toMatchObject({ situacao: 'cobertura-parcial', total: '10.10' })
    expect(f.comparacaoReceitasDespesas!.receitas.completude).toBe('parcial')
    expect(f.comparacaoReceitasDespesas!.receitas.ressalvas.map((x) => x.codigo)).toEqual(expect.arrayContaining(['grupo-Dividendos-cobertura-parcial', 'tipos-de-receita-nao-contemplados']))
    expect(grupo(f, 'RendimentosFii')).toMatchObject({ situacao: 'ausencia-nao-confirmada', total: null }) // sem crédito + cobertura parcial: não é zero
    const anual = await obterRendasAnuais(opened.db, 2026)
    if (anual.proventos.estado !== 'disponivel') return expect.fail('esperava disponivel')
    expect(anual.proventos.anoCompleto).toBe(false)
    expect(anual.proventos.meses[4]!.total).toBe('10.10')
    expect(anual.tipos.find((t) => t.tipo === 'Dividendos')).toMatchObject({ estado: 'parcial', total: '10.10' })
  })

  it('o comparativo NUNCA calcula diferença: mesmo com receitas e despesas "com valor"', async () => {
    await importarBtg(MOVS)
    const c = (await obterFinanceiroMensal(opened.db, MAIO)).comparacaoReceitasDespesas!
    expect(c.receitas.completude).toBe('parcial')
    expect(c.diferenca).toBeNull()
    expect(JSON.stringify(c)).not.toMatch(/saldo|sobrou|d[eé]ficit|super[aá]vit/i)
  })
})

describe('resultado realizado (inclusive negativo) não entra em Receitas nem nos proventos', () => {
  it('importar Operações Finalizadas não altera nenhuma Receita identificada e fica separado nos rendimentos do ano', async () => {
    await importarBtg(MOVS)
    const antes = (await obterFinanceiroMensal(opened.db, MAIO)).receitasIdentificadas
    const antesAnual = await obterRendasAnuais(opened.db, 2026)
    await criarProcessadorComPromocaoAutomatica(opened.db)(construirOperacoesFinalizadasSintetico())

    expect((await obterFinanceiroMensal(opened.db, MAIO)).receitasIdentificadas).toEqual(antes)
    const em2021 = await obterFinanceiroMensal(opened.db, { ano: 2021, mes: 7 })
    expect(em2021.receitasIdentificadas.totalParcial).toBeNull() // o resultado de julho/2021 não vira receita
    expect(em2021.comparacaoReceitasDespesas!.receitas.completude).toBe('indisponivel')

    const anual2021 = await obterRendasAnuais(opened.db, 2021)
    if (!anual2021.resultadoRealizado.vigente) return expect.fail('esperava vigente')
    expect(Number(anual2021.resultadoRealizado.perdasRealizadas)).toBeGreaterThan(0) // há prejuízo na fonte, exibido como tal
    expect(anual2021.tipos.every((t) => t.total === null)).toBe(true)
    // proventos de 2026 idênticos antes e depois
    const depoisAnual = await obterRendasAnuais(opened.db, 2026)
    expect(depoisAnual.proventos).toEqual(antesAnual.proventos)
    expect(depoisAnual.tipos).toEqual(antesAnual.tipos)
  })
})

describe('Patrimônio: Evolução × Resumo da Carteira usam os mesmos saldos', () => {
  it('o ponto da evolução de uma fonte datada é igual ao total da fonte no Resumo da Carteira do mesmo mês', async () => {
    const bytes = await construirBtgSintetico({
      incluirPosicao: false,
      incluirReceita: false,
      incluirFundos: true,
      linhasFundos: [
        {
          nomeAtivo: 'FUNDO ALFA - Classe CNPJ: 11.111.111/0001-11',
          dataReferencia: new Date(Date.UTC(2026, 2, 31)),
          saldoLiquidoAnterior: 1000,
          quantidadeCotas: 100,
          cotacaoAtual: 10,
          saldoBruto: 1016.5,
          provisaoIr: 5,
          provisaoIof: '-',
          saldoLiquido: 1011.5,
          variacaoNominal: 11.5
        }
      ],
      capa: { ...CONTA_SINTETICA_A, periodoInicio: '01/03/26', periodoFim: '31/03/26', emitidoEm: '02/04/26 08:30' }
    })
    await criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })(bytes)
    const evolucao = await obterEvolucaoPatrimonial(opened.db)
    const resumo = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const ponto = evolucao.series.find((s) => s.fonte === 'BTG')!.pontos[0]!
    const fonte = resumo.fontes.find((f) => f.origem === 'BTG')!
    expect(ponto.total).toBe(fonte.totalDentroDaFonte)
    expect(ponto.quantidadePosicoes).toBe(fonte.quantidadePosicoes)
    expect(ponto.total).toBe('1016.50')
  })
})
