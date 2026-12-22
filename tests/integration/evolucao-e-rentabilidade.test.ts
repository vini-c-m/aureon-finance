import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterMinhaRentabilidade } from '../../app/application/minha-rentabilidade.js'
import { obterResumoCarteiraMensal } from '../../app/application/resumo-carteira.js'
import { obterEvolucaoPatrimonial } from '../../app/application/evolucao-patrimonial.js'
import { listarPosicoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { CONTA_SINTETICA_A, CONTA_SINTETICA_B, construirBtgSintetico, type RetornoFundoSintetico } from '../unit/ingestion/btg/fixtures.js'

/**
 * Evolução do patrimônio e Minha Rentabilidade: documento sintético → pipeline → leitura. Cobre cálculo provado, indisponibilidade
 * (fluxo, divergência do publicado), histórico incompleto (mês faltante) e ausência de dado ≠ zero.
 */
const CHAVE = new Uint8Array(32).fill(5)
let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-evolucao-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

interface MesDoc {
  mes: number
  anterior: number
  liquido: number
  publicado: number
  movimentacoes?: RetornoFundoSintetico['movimentacoes']
}
const ULTIMO_DIA = [31, 28, 31, 30]

function documento(m: MesDoc) {
  const dd = ULTIMO_DIA[m.mes - 1]!
  const mm = String(m.mes).padStart(2, '0')
  return construirBtgSintetico({
    incluirFundos: true,
    linhasFundos: [
      {
        nomeAtivo: 'FUNDO ALFA - Classe CNPJ: 11.111.111/0001-11',
        dataReferencia: new Date(Date.UTC(2026, m.mes - 1, dd)),
        saldoLiquidoAnterior: m.anterior,
        quantidadeCotas: 100,
        cotacaoAtual: 10,
        saldoBruto: m.liquido + 5,
        provisaoIr: 5,
        provisaoIof: '-',
        saldoLiquido: m.liquido,
        variacaoNominal: m.liquido - m.anterior
      }
    ],
    retornosFundos: [
      { fundo: 'FUNDO ALFA', benchmark: 'CDI', mes: [m.publicado, 1.0], ano: [4.5, 4.0], dozeMeses: [15, 14], ...(m.movimentacoes ? { movimentacoes: m.movimentacoes } : {}) }
    ],
    capa: { ...CONTA_SINTETICA_A, titular: 'TITULAR SINTETICO UM', periodoInicio: `01/${mm}/26`, periodoFim: `${dd}/${mm}/26`, emitidoEm: `02/${mm}/26 08:30` }
  })
}

async function importar(...meses: MesDoc[]) {
  const processar = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
  for (const m of meses) await processar(await documento(m))
}

describe('Minha Rentabilidade — integração', () => {
  it('sem documento → ausente (nunca 0%)', async () => {
    expect(await obterMinhaRentabilidade(opened.db)).toEqual({ estado: 'ausente' })
  })

  it('mês sem fluxo que confere com o publicado → calculada; escopo e fora do escopo declarados; nada interno vaza', async () => {
    await importar({ mes: 1, anterior: 1000, liquido: 1010, publicado: 1.0, movimentacoes: { aplicacoes: 0, resgates: 0 } })
    const r = await obterMinhaRentabilidade(opened.db)
    if (r.estado !== 'disponivel') return expect.fail('esperava disponivel')
    expect(r.escopo).toBe('fundos-btg')
    expect(r.foraDoEscopo).toEqual(expect.arrayContaining(['XP', 'Ativos']))
    const m = r.contas[0]!.meses[0]!
    expect(m).toMatchObject({ competencia: '2026-01', estado: 'calculada', saldoInicial: '1000.00', saldoFinal: '1010.00', ganho: '10.00' })
    expect(m.percentual).toBeCloseTo(1, 8)
    expect(m.acumuladoNoAno).toMatchObject({ meses: 1, inicioEmJaneiro: true })
    expect(JSON.stringify(r)).not.toMatch(/contaId|documentoFisicoId|TITULAR SINTETICO|HMAC/i)
  })

  it('resgate no mês → indisponível com a razão; divergência do publicado → indisponível; nada vira valor', async () => {
    await importar(
      { mes: 1, anterior: 1000, liquido: 810, publicado: 1.0, movimentacoes: { aplicacoes: '-', resgates: 200 } },
      { mes: 2, anterior: 810, liquido: 900, publicado: 1.0, movimentacoes: { aplicacoes: 0, resgates: 0 } }
    )
    const r = await obterMinhaRentabilidade(opened.db)
    if (r.estado !== 'disponivel') return expect.fail('esperava disponivel')
    const [jan, fev] = r.contas[0]!.meses
    expect(jan).toMatchObject({ estado: 'indisponivel', percentual: null, ganho: null })
    expect(jan!.motivos[0]).toMatchObject({ motivo: 'fluxo-no-mes' })
    expect(fev).toMatchObject({ estado: 'indisponivel', percentual: null })
    expect(fev!.motivos[0]).toMatchObject({ motivo: 'nao-confere-com-publicado' })
  })

  it('histórico incompleto: mês faltante interrompe o acumulado e é declarado', async () => {
    await importar(
      { mes: 1, anterior: 1000, liquido: 1010, publicado: 1.0, movimentacoes: { aplicacoes: 0, resgates: 0 } },
      { mes: 3, anterior: 1010, liquido: 1030.2, publicado: 2.0, movimentacoes: { aplicacoes: 0, resgates: 0 } }
    )
    const r = await obterMinhaRentabilidade(opened.db)
    if (r.estado !== 'disponivel') return expect.fail('esperava disponivel')
    const marco = r.contas[0]!.meses.find((m) => m.competencia === '2026-03')!
    expect(marco.estado).toBe('calculada')
    expect(marco.acumuladoNoAno).toMatchObject({ desde: '2026-03', meses: 1, inicioEmJaneiro: false })
  })
})

describe('Evolução do patrimônio — integração', () => {
  it('sem posição → nenhuma série e nenhum período (nunca zero)', async () => {
    expect(await obterEvolucaoPatrimonial(opened.db)).toEqual({ series: [], resumoAnual: [], semCompetencia: [] })
  })

  it('posição com data comprovada pelo documento entra no mês; mês faltante é lacuna e a variação não atravessa', async () => {
    await importar(
      { mes: 1, anterior: 1000, liquido: 1010, publicado: 1.0 },
      { mes: 2, anterior: 1010, liquido: 1111, publicado: 10.0 },
      { mes: 4, anterior: 1111, liquido: 1200, publicado: 8.0 }
    )
    const e = await obterEvolucaoPatrimonial(opened.db)
    const btg = e.series.find((s) => s.fonte === 'BTG')!
    // Além do fundo (1.015/1.116/1.205), as posições de Ações e Renda Fixa do mesmo documento (R$ 1.050,00 no sintético) agora são DATADAS pelo período
    // mensal fechado da Capa e entram no mês do documento — antes ficavam fora da série por não terem data.
    expect(btg.pontos.map((p) => [p.mes, p.total])).toEqual([
      [1, '2065.00'],
      [2, '2166.00'],
      [4, '2255.00']
    ])
    expect(btg.pontos[1]!.variacao).toMatchObject({ valor: '101.00' })
    expect(btg.pontos[1]!.variacao!.percentual).toBeCloseTo((101 / 2065) * 100, 8)
    expect(btg.pontos[2]).toMatchObject({ variacao: null, semVariacao: { motivo: 'mes-anterior-ausente' } })
    expect(e.series.some((s) => s.fonte === 'Ativos' || s.fonte === 'XP')).toBe(false)
    expect(JSON.stringify(e)).not.toMatch(/documentoFisicoId|contaId/i)
    // Resumo anual: ano sem dezembro não ganha encerramento nem crescimento; só a cobertura (3 de 12 meses) e o último mês como referência parcial.
    const ano = e.resumoAnual.find((f) => f.fonte === 'BTG')!.anos[0]!
    expect(ano).toMatchObject({ encerramento: 'sem-dezembro', patrimonioEncerramento: null, crescimento: null, mesesComPosicao: 3, ultimoMesComPosicao: 4 })
    expect(ano.semCrescimento?.motivo).toBe('encerramento-indisponivel')
  })
})

describe('Evolução do patrimônio — BTG: emissões divergentes da mesma conta, fundo e data-base (P1 da auditoria)', () => {
  function docMarco(opcoes: { liquido: number; emitidoEm: string; conta?: typeof CONTA_SINTETICA_A }) {
    return construirBtgSintetico({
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
          saldoBruto: opcoes.liquido + 5, // 1.010 → R$ 1.015 | 1.011 → R$ 1.016
          provisaoIr: 5,
          provisaoIof: '-',
          saldoLiquido: opcoes.liquido,
          variacaoNominal: opcoes.liquido - 1000
        }
      ],
      retornosFundos: [{ fundo: 'FUNDO ALFA', benchmark: 'CDI', mes: [1.0, 1.0], ano: [4.5, 4.0], dozeMeses: [15, 14] }],
      capa: { ...(opcoes.conta ?? CONTA_SINTETICA_A), titular: 'TITULAR SINTETICO UM', periodoInicio: '01/03/26', periodoFim: '31/03/26', emitidoEm: opcoes.emitidoEm }
    })
  }
  const procurar = (e: Awaited<ReturnType<typeof obterEvolucaoPatrimonial>>) => e.series.find((s) => s.fonte === 'BTG')!.pontos

  it('R$ 1.015 e R$ 1.016 da mesma conta: o mês é ambíguo e R$ 2.031 não aparece em lugar nenhum', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
    await processar(await docMarco({ liquido: 1010, emitidoEm: '02/04/26 08:30' }))
    await processar(await docMarco({ liquido: 1011, emitidoEm: '03/04/26 09:45' }))
    const e = await obterEvolucaoPatrimonial(opened.db)
    const pontos = procurar(e)
    expect(pontos).toHaveLength(1)
    expect(pontos[0]).toMatchObject({ mes: 3, estado: 'ambiguo', total: null, documentos: 2, quantidadePosicoes: 2, variacao: null })
    expect(pontos[0]!.composicaoPorCategoria).toEqual([])
    expect(JSON.stringify(e)).not.toMatch(/2031/)
    // cada posição continua existindo e visível na lista de Patrimônio (nada foi apagado nem mesclado)
    expect((await listarPosicoesConfirmadas(opened.db)).map((p) => p.saldoBruto).sort()).toEqual(['1015.00', '1016.00'])
  })

  it('o mesmo documento reapresentado (bytes idênticos) não gera sobreposição: um ponto válido de R$ 1.015', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
    const bytes = await docMarco({ liquido: 1010, emitidoEm: '02/04/26 08:30' })
    await processar(bytes)
    await processar(bytes)
    expect(procurar(await obterEvolucaoPatrimonial(opened.db))[0]).toMatchObject({ estado: 'ok', total: '1015.00', documentos: 1 })
  })

  it('contas DIFERENTES (documentos que provam contas distintas) com o mesmo fundo e data-base são carteiras distintas: somam R$ 2.031 como dois documentos', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
    await processar(await docMarco({ liquido: 1010, emitidoEm: '02/04/26 08:30', conta: CONTA_SINTETICA_A }))
    await processar(await docMarco({ liquido: 1011, emitidoEm: '02/04/26 08:30', conta: CONTA_SINTETICA_B }))
    expect(procurar(await obterEvolucaoPatrimonial(opened.db))[0]).toMatchObject({ estado: 'ok', total: '2031.00', documentos: 2 })
  })

  it('sem chave de identidade da conta (conta desconhecida), a sobreposição também é ambígua — nunca presume contas distintas', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db)
    await processar(await docMarco({ liquido: 1010, emitidoEm: '02/04/26 08:30' }))
    await processar(await docMarco({ liquido: 1011, emitidoEm: '03/04/26 09:45' }))
    const pontos = procurar(await obterEvolucaoPatrimonial(opened.db))
    expect(pontos[0]).toMatchObject({ estado: 'ambiguo', total: null })
  })

  it('a variação do mês seguinte não usa um mês ambíguo como base', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
    await processar(await docMarco({ liquido: 1010, emitidoEm: '02/04/26 08:30' }))
    await processar(await docMarco({ liquido: 1011, emitidoEm: '03/04/26 09:45' }))
    await importar({ mes: 4, anterior: 1010, liquido: 1100, publicado: 8.91 })
    const pontos = procurar(await obterEvolucaoPatrimonial(opened.db))
    expect(pontos.map((p) => [p.mes, p.estado])).toEqual([[3, 'ambiguo'], [4, 'ok']])
    expect(pontos[1]).toMatchObject({ variacao: null, semVariacao: { motivo: 'ambiguo' } })
  })
})

describe('Resumo da Carteira × Evolução Patrimonial — mesma regra de sobreposição BTG (P1 final da auditoria)', () => {
  function docMarco(opcoes: { liquido: number; emitidoEm: string; conta?: typeof CONTA_SINTETICA_A }) {
    return construirBtgSintetico({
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
          saldoBruto: opcoes.liquido + 5, // 1.010 → R$ 1.015 | 1.011 → R$ 1.016
          provisaoIr: 5,
          provisaoIof: '-',
          saldoLiquido: opcoes.liquido,
          variacaoNominal: opcoes.liquido - 1000
        }
      ],
      retornosFundos: [{ fundo: 'FUNDO ALFA', benchmark: 'CDI', mes: [1.0, 1.0], ano: [4.5, 4.0], dozeMeses: [15, 14] }],
      capa: { ...(opcoes.conta ?? CONTA_SINTETICA_A), titular: 'TITULAR SINTETICO UM', periodoInicio: '01/03/26', periodoFim: '31/03/26', emitidoEm: opcoes.emitidoEm }
    })
  }
  const MARCO = { ano: 2026, mes: 3 }
  const ambos = async () => {
    const resumo = await obterResumoCarteiraMensal(opened.db, MARCO)
    const evolucao = await obterEvolucaoPatrimonial(opened.db)
    return { fonte: resumo.fontes.find((f) => f.origem === 'BTG')!, ponto: evolucao.series.find((s) => s.fonte === 'BTG')!.pontos[0]!, resumo, evolucao }
  }

  it('mesma conta e emissões divergentes (R$ 1.015 e R$ 1.016): as DUAS telas ficam ambíguas — sem subtotal, sem composição, sem R$ 2.031 — e nenhuma emissão é escolhida', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
    await processar(await docMarco({ liquido: 1010, emitidoEm: '02/04/26 08:30' }))
    await processar(await docMarco({ liquido: 1011, emitidoEm: '03/04/26 09:45' }))
    const { fonte, ponto, resumo, evolucao } = await ambos()
    expect(fonte).toMatchObject({ temCobertura: true, totalDentroDaFonte: null, sobreposicaoDocumental: true, quantidadePosicoes: 2, composicaoPorCategoria: [], composicaoPorAtivo: [] })
    expect(ponto).toMatchObject({ estado: 'ambiguo', total: null })
    expect(JSON.stringify([resumo, evolucao])).not.toMatch(/2031/)
    expect(JSON.stringify(resumo)).not.toMatch(/1015|1016/) // nenhuma emissão escolhida (nenhum dos dois valores vira total)
    // os fatos persistidos ficam intactos
    expect((await listarPosicoesConfirmadas(opened.db)).map((p) => p.saldoBruto).sort()).toEqual(['1015.00', '1016.00'])
    // o patrimônio informado (fonte Ativos) não é afetado
    expect(resumo.patrimonioTotal.disponivel).toBe(false)
  })

  it('contas comprovadamente DIFERENTES: as duas telas somam R$ 2.031 e concordam; composição presente', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
    await processar(await docMarco({ liquido: 1010, emitidoEm: '02/04/26 08:30', conta: CONTA_SINTETICA_A }))
    await processar(await docMarco({ liquido: 1011, emitidoEm: '02/04/26 08:30', conta: CONTA_SINTETICA_B }))
    const { fonte, ponto } = await ambos()
    expect(fonte).toMatchObject({ totalDentroDaFonte: '2031.00', sobreposicaoDocumental: false, quantidadePosicoes: 2 })
    expect(ponto).toMatchObject({ estado: 'ok', total: '2031.00' })
    expect(fonte.totalDentroDaFonte).toBe(ponto.total)
    expect(fonte.composicaoPorCategoria.length).toBeGreaterThan(0)
  })

  it('conta desconhecida (sem chave de identidade): comportamento conservador nas duas telas', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db)
    await processar(await docMarco({ liquido: 1010, emitidoEm: '02/04/26 08:30' }))
    await processar(await docMarco({ liquido: 1011, emitidoEm: '03/04/26 09:45' }))
    const { fonte, ponto } = await ambos()
    expect(fonte).toMatchObject({ totalDentroDaFonte: null, sobreposicaoDocumental: true })
    expect(ponto).toMatchObject({ estado: 'ambiguo', total: null })
  })

  it('reapresentação IDÊNTICA do mesmo arquivo: um só documento, total válido de R$ 1.015 nas duas telas', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
    const bytes = await docMarco({ liquido: 1010, emitidoEm: '02/04/26 08:30' })
    await processar(bytes)
    await processar(bytes)
    const { fonte, ponto } = await ambos()
    expect(fonte).toMatchObject({ totalDentroDaFonte: '1015.00', sobreposicaoDocumental: false, quantidadePosicoes: 1 })
    expect(ponto).toMatchObject({ estado: 'ok', total: '1015.00' })
    expect(fonte.composicaoPorCategoria.reduce((s, c) => s + c.percentualDentroDaFonte, 0)).toBeCloseTo(100, 8)
  })

  it('consistência: em todos os cenários Resumo e Evolução concordam sobre ter ou não um total válido', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
    await processar(await docMarco({ liquido: 1010, emitidoEm: '02/04/26 08:30' }))
    let { fonte, ponto } = await ambos()
    expect([fonte.totalDentroDaFonte, ponto.total]).toEqual(['1015.00', '1015.00'])
    await processar(await docMarco({ liquido: 1011, emitidoEm: '03/04/26 09:45' })) // chega a emissão divergente
    ;({ fonte, ponto } = await ambos())
    expect([fonte.totalDentroDaFonte, ponto.total]).toEqual([null, null])
    expect(fonte.sobreposicaoDocumental).toBe(true)
    expect(ponto.estado).toBe('ambiguo')
  })
})
