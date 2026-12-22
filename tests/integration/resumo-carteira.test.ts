import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { promoverItensElegiveis } from '../../app/application/promover-pendentes.js'
import { obterResumoCarteiraMensal, listarMesesPatrimonioDisponiveis } from '../../app/application/resumo-carteira.js'
import { importarTaxonomiaPatrimonial } from '../../app/persistence/repositorio-taxonomia-patrimonial.js'
import { importarMapeamentoAtivos } from '../../app/persistence/repositorio-mapeamento-ativo.js'
import { construirBtgSintetico, type LinhaFundoSintetica, type LinhaPosicaoSintetica } from '../unit/ingestion/btg/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { persistirCapacidade } from '../../app/persistence/repositorio-processamento.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'

/**
 * Fase 5 — Resumo da Carteira mensal: fatia vertical (application layer),
 * sintética. (confirmação do
 * usuário: "a planilha Ativos é um consolidado") — `patrimonioTotal` agora
 * pode ficar `disponivel: true` (base = fonte "Ativos", sem ambiguidade
 * temporal) além dos dois motivos de indisponibilidade (`consolidacao_
 * pendente`, `multiplos_snapshots_ativos_sem_data`). Cobertura contra o
 * corpus real fica em `tests/golden/resumo-carteira-real.test.ts`.
 */

const TAXONOMIA_SINTETICA = [
  { categoria: 'Renda Variável', subcategoria: 'Ações Brasil' },
  { categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' }
]

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-resumo-carteira-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
    }
  }
})

async function importarMapeamentoSintetico(entradas: ReadonlyArray<{ palavraChave: string; categoria: string; subcategoria: string }>) {
  await importarTaxonomiaPatrimonial(opened.db, TAXONOMIA_SINTETICA)
  await importarMapeamentoAtivos(opened.db, entradas, TAXONOMIA_SINTETICA)
}

async function confirmarPosicaoXp(dataPosicao: string, documentoFisicoId: string, nomeAtivo = 'Fundo Teste XP') {
  const payloadProposta = {
    dataPosicao,
    numeroConta: '11491417',
    titularObservado: 'Titular Teste',
    classeAtivo: 'Alternativos',
    nomeAtivo,
    valorPosicao: 1000,
    percentualAlocacao: 10,
    rentabilidadeLiquida: 0,
    rentabilidadeBruta: 0,
    valorAplicado: 900,
    valorLiquido: 1000
  }
  await persistirCapacidade(opened.db, documentoFisicoId, 'xp-posicao', 'posicao', [
    { tipo: 'posicao-xp-extraido', provenancia: {}, payload: payloadProposta, proposta: { tipo: 'posicao-xp', payload: payloadProposta } }
  ])
  const item = (await buscarItensPropostos(opened.db)).find((i) => i.tipo === 'posicao-xp' && i.payloadJson.includes(documentoFisicoId))
  const itemFallback = item ?? (await buscarItensPropostos(opened.db)).filter((i) => i.tipo === 'posicao-xp').at(-1)!
  return confirmarItem(opened.db, itemFallback.itemPropostoId)
}

describe('Resumo da Carteira mensal (Fase 5) — application layer', () => {
  it('patrimonioTotal nunca é outra coisa além de "consolidacao_pendente" — gate de dupla contagem aberto', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirReceita: false
    })
    await criarProcessadorComPersistencia(opened.db)(bytes)
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)

    const resumo = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    expect(resumo.patrimonioTotal).toEqual({ disponivel: false, motivo: 'consolidacao_pendente' })
  })

  it('BTG Ações/Renda Fixa nunca dependem do mês selecionado — mesma posição aparece em qualquer período pedido', async () => {
    const linhasPosicao: LinhaPosicaoSintetica[] = [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }]
    const bytes = await construirBtgSintetico({ linhasPosicao, incluirReceita: false })
    await criarProcessadorComPersistencia(opened.db)(bytes)
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)

    const resumoMarco = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const resumoDezembroAnoPassado = await obterResumoCarteiraMensal(opened.db, { ano: 2025, mes: 12 })

    const btgMarco = resumoMarco.fontes.find((f) => f.origem === 'BTG')!
    const btgDezembro = resumoDezembroAnoPassado.fontes.find((f) => f.origem === 'BTG')!
    expect(btgMarco.quantidadePosicoes).toBe(1)
    expect(btgDezembro.quantidadePosicoes).toBe(1)
    expect(btgMarco.totalDentroDaFonte).toBe(btgDezembro.totalDentroDaFonte)
  })

  it('XP (data-base real por posição) SÓ aparece no mês correto — ausência real no mês errado, nunca zero fabricado', async () => {
    await confirmarPosicaoXp('2026-03-31', 'doc-xp-marco')

    const resumoMarco = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const resumoFevereiro = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 2 })

    const xpMarco = resumoMarco.fontes.find((f) => f.origem === 'XP')!
    const xpFevereiro = resumoFevereiro.fontes.find((f) => f.origem === 'XP')!
    expect(xpMarco.temCobertura).toBe(true)
    expect(xpMarco.quantidadePosicoes).toBe(1)
    expect(xpFevereiro.temCobertura).toBe(false)
    expect(xpFevereiro.totalDentroDaFonte).toBeNull()
    expect(xpFevereiro.quantidadePosicoes).toBe(0)
  })

  it('fonte sem nenhuma posição confirmada: temCobertura=false, total=null — nunca R$0,00 fabricado', async () => {
    const resumo = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    for (const fonte of resumo.fontes) {
      expect(fonte.temCobertura).toBe(false)
      expect(fonte.totalDentroDaFonte).toBeNull()
      expect(fonte.quantidadePosicoes).toBe(0)
    }
    // Sempre as três origens conhecidas, mesmo todas vazias — nunca omite uma fonte por falta de dado.
    expect(resumo.fontes.map((f) => f.origem).sort()).toEqual(['Ativos', 'BTG', 'XP'])
  })

  it('"Sem classificação identificada" participa do total e do agregado da fonte — nunca escondido', async () => {
    // Sem importar taxonomia/mapeamento algum — toda posição fica sem correspondência da BDI. A
    // fixture padrão inclui "TESTA301 (vendido)", um código de opção B3 — classificado à parte pela
    // regra independente de Opções, então NÃO fica "sem classificação".
    const bytes = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytes)
    await promoverItensElegiveis(opened.db)

    const resumo = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const ativos = resumo.fontes.find((f) => f.origem === 'Ativos')!
    expect(ativos.temCobertura).toBe(true)
    // -2 = a posição de Opções e a ação TEST3 (D2 pós-: sem base, código B3 de ação recebe o par da taxonomia padrão); fundo e CRA de setor genérico seguem sem classe
    expect(ativos.quantidadeSemClassificacao).toBe(ativos.quantidadePosicoes - 2)
    const linhaSemClassificacao = ativos.composicaoPorCategoria.find((c) => c.categoria === null)
    const linhaOpcoes = ativos.composicaoPorCategoria.find((c) => c.categoria === 'Renda Variável' && c.subcategoria === 'Opções')
    const linhaAcoes = ativos.composicaoPorCategoria.find((c) => c.categoria === 'Renda Variável' && c.subcategoria === 'Ações Brasil')
    expect(linhaSemClassificacao).toBeDefined()
    expect(linhaOpcoes).toBeDefined()
    expect(linhaAcoes).toBeDefined()
    expect(linhaSemClassificacao!.quantidade + linhaOpcoes!.quantidade + linhaAcoes!.quantidade).toBe(ativos.quantidadePosicoes)
  })

  it('classificação automática aplicada reflete corretamente na composição por categoria da fonte', async () => {
    await importarMapeamentoSintetico([{ palavraChave: 'AAAA3', categoria: 'Renda Variável', subcategoria: 'Ações Brasil' }])
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirReceita: false
    })
    await criarProcessadorComPersistencia(opened.db)(bytes)
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)
    // `confirmarItem` (promoção pura) não aciona classificação automática — reavaliar explicitamente.
    const { confirmarItemEReavaliar } = await import('../../app/application/confirmar-item.js')
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItemEReavaliar(opened.db, { itemPropostoId: item.itemPropostoId })

    const resumo = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const btg = resumo.fontes.find((f) => f.origem === 'BTG')!
    expect(btg.quantidadeSemClassificacao).toBe(0)
    expect(btg.composicaoPorCategoria).toEqual([
      { categoria: 'Renda Variável', subcategoria: 'Ações Brasil', valor: '50.00', quantidade: 1, percentualDentroDaFonte: 100 }
    ])
  })

  it('BTG Fundos (data-base real) respeita o mês, mas nunca se mistura com BTG Ações/Renda Fixa (sem data) no cálculo de cobertura por período', async () => {
    const linhaFundo: LinhaFundoSintetica = {
      nomeAtivo: 'FUNDO TESTE - Classe CNPJ: 00.000.000/0001-00',
      dataReferencia: new Date(Date.UTC(2026, 2, 30)),
      saldoLiquidoAnterior: 1000,
      quantidadeCotas: 100,
      cotacaoAtual: 10.5,
      saldoBruto: 1050,
      provisaoIr: '-',
      provisaoIof: '-',
      saldoLiquido: 1050,
      variacaoNominal: 5
    }
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirReceita: false,
      incluirFundos: true,
      linhasFundos: [linhaFundo]
    })
    await criarProcessadorComPersistencia(opened.db)(bytes)
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)

    const resumoMarco = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const resumoJaneiro = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 1 })

    const btgMarco = resumoMarco.fontes.find((f) => f.origem === 'BTG')!
    const btgJaneiro = resumoJaneiro.fontes.find((f) => f.origem === 'BTG')!
    // Marco: Ações (sem data, sempre presente) + Fundos (data real de marco) = 2.
    expect(btgMarco.quantidadePosicoes).toBe(2)
    // Janeiro: só Ações (sem data, sempre presente) — Fundos não bate o mês.
    expect(btgJaneiro.quantidadePosicoes).toBe(1)
  })

  it('meses disponíveis: só reflete origens com data-base real por posição (XP/BTG Fundos), nunca fabrica mês sem evidência', async () => {
    expect(await listarMesesPatrimonioDisponiveis(opened.db)).toEqual([])

    await confirmarPosicaoXp('2026-03-31', 'doc-xp-marco-2')
    const meses = await listarMesesPatrimonioDisponiveis(opened.db)
    expect(meses).toEqual([{ ano: 2026, mes: 3 }])
  })

  it('determinístico: duas chamadas com o mesmo período produzem exatamente o mesmo resultado', async () => {
    await importarMapeamentoSintetico([{ palavraChave: 'AAAA3', categoria: 'Renda Variável', subcategoria: 'Ações Brasil' }])
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirReceita: false
    })
    await criarProcessadorComPersistencia(opened.db)(bytes)
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)

    const a = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const b = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    expect(a).toEqual(b)
  })

  it('patrimonioTotal.disponivel=true: um único snapshot "Ativos" (sem ambiguidade) vira a base do total, BTG Ações nunca somado de novo', async () => {
    const bytesAtivos = construirAtivosSintetico() // inclui "TEST3", total atual = R$ 32.029,84 (linha "3 ativos")
    await criarProcessadorComPersistencia(opened.db)(bytesAtivos)
    const bytesBtg = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'TEST3', acao: 'ACAO TESTE ON NM', qtde: 500, precoFechamento: 23, precoMedio: 25.21, saldoBruto: 11500 }],
      incluirReceita: false
    })
    await criarProcessadorComPersistencia(opened.db)(bytesBtg)
    await promoverItensElegiveis(opened.db)

    const resumo = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const ativos = resumo.fontes.find((f) => f.origem === 'Ativos')!
    expect(ativos.ambiguidadeTemporal).toBe(false)
    expect(resumo.patrimonioTotal).toEqual({ disponivel: true, total: ativos.totalDentroDaFonte, baseadoEm: 'Ativos', competenciaMensal: false, referencia: { tipo: 'sem-data' } }) // Sem mês resolvido nas posições Ativos → sem-data
    // BTG Ações (TEST3, R$11.500,00) NUNCA soma de novo em cima do total de Ativos — o total consolidado
    // é EXATAMENTE o total da fonte Ativos, nunca `ativos.total + btg.total`.
    const btg = resumo.fontes.find((f) => f.origem === 'BTG')!
    expect(btg.temCobertura).toBe(true)
    expect(Number(resumo.patrimonioTotal.disponivel && resumo.patrimonioTotal.total)).not.toBe(
      Number(ativos.totalDentroDaFonte) + Number(btg.totalDentroDaFonte)
    )
  })

  it('BTG Renda Fixa/Fundos e XP nunca entram no patrimonioTotal mesmo com Ativos disponível — relação com o consolidado não comprovada, seguem só em `fontes`', async () => {
    const bytesAtivos = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytesAtivos)
    await confirmarPosicaoXp('2026-03-31', 'doc-xp-residual')
    const linhaFundo: LinhaFundoSintetica = {
      nomeAtivo: 'FUNDO TESTE - Classe CNPJ: 00.000.000/0001-00',
      dataReferencia: new Date(Date.UTC(2026, 2, 30)),
      saldoLiquidoAnterior: 1000,
      quantidadeCotas: 100,
      cotacaoAtual: 10.5,
      saldoBruto: 1050,
      provisaoIr: '-',
      provisaoIof: '-',
      saldoLiquido: 1050,
      variacaoNominal: 5
    }
    const bytesBtg = await construirBtgSintetico({ linhasPosicao: [], incluirReceita: false, incluirFundos: true, linhasFundos: [linhaFundo] })
    await criarProcessadorComPersistencia(opened.db)(bytesBtg)
    await promoverItensElegiveis(opened.db)

    const resumo = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    expect(resumo.patrimonioTotal.disponivel).toBe(true)
    const ativos = resumo.fontes.find((f) => f.origem === 'Ativos')!
    expect(resumo.patrimonioTotal).toEqual({ disponivel: true, total: ativos.totalDentroDaFonte, baseadoEm: 'Ativos', competenciaMensal: false, referencia: { tipo: 'sem-data' } }) // Sem mês resolvido nas posições Ativos → sem-data
    const xp = resumo.fontes.find((f) => f.origem === 'XP')!
    const btg = resumo.fontes.find((f) => f.origem === 'BTG')!
    // Ambas continuam com cobertura própria visível — nunca escondidas — só não entram no total.
    expect(xp.temCobertura).toBe(true)
    expect(btg.temCobertura).toBe(true)
  })

  it('ambiguidade temporal: dois documentos "Ativos" distintos sem data-base coexistindo tornam o patrimonioTotal indisponível, nunca soma os dois snapshots como se fossem um só', async () => {
    await criarProcessadorComPersistencia(opened.db)(construirAtivosSintetico())
    await criarProcessadorComPersistencia(opened.db)(construirAtivosSintetico({ comColunasInes: true }))
    await promoverItensElegiveis(opened.db)

    const resumo = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const ativos = resumo.fontes.find((f) => f.origem === 'Ativos')!
    expect(ativos.temCobertura).toBe(true)
    expect(ativos.ambiguidadeTemporal).toBe(true)
    expect(resumo.patrimonioTotal).toEqual({ disponivel: false, motivo: 'multiplos_snapshots_ativos_sem_data' })
  })

  it('lista combinada de Patrimônio (consultarPosicoes, tela antiga) exclui BTG Ações quando Ativos está presente — nunca duplicado na composição/treemap', async () => {
    await criarProcessadorComPersistencia(opened.db)(construirAtivosSintetico())
    const bytesBtg = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'TEST3', acao: 'ACAO TESTE ON NM', qtde: 500, precoFechamento: 23, precoMedio: 25.21, saldoBruto: 11500 }],
      incluirReceita: false
    })
    await criarProcessadorComPersistencia(opened.db)(bytesBtg)
    await promoverItensElegiveis(opened.db)

    const { consultarPosicoes } = await import('../../app/application/consultas.js')
    const combinada = await consultarPosicoes(opened.db)
    // 4 posições de "Ativos" (fixture padrão) + 0 de BTG Ações (excluído) — nunca 5.
    expect(combinada.length).toBe(4)
    // "TEST3" aparece só UMA vez (a posição de Ativos) — a posição BTG Ações do mesmo código nunca
    // entra na lista combinada, então nunca há uma segunda linha "TEST3" vinda do BTG.
    expect(combinada.filter((p) => p.ativo === 'TEST3').length).toBe(1)
  })

  it('sem Ativos presente, BTG Ações continua na lista combinada normalmente — a exclusão só se aplica quando há evidência de duplicação', async () => {
    const bytesBtg = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirReceita: false
    })
    await criarProcessadorComPersistencia(opened.db)(bytesBtg)
    await promoverItensElegiveis(opened.db)

    const { consultarPosicoes } = await import('../../app/application/consultas.js')
    const combinada = await consultarPosicoes(opened.db)
    expect(combinada.some((p) => p.codigoAtivo === 'AAAA3')).toBe(true)
  })

  it('close/reopen: resumo permanece idêntico após fechar e reabrir o banco', async () => {
    const dbPath = path.join(tempDir, 'aureon.db')
    await importarMapeamentoSintetico([{ palavraChave: 'AAAA3', categoria: 'Renda Variável', subcategoria: 'Ações Brasil' }])
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirReceita: false
    })
    await criarProcessadorComPersistencia(opened.db)(bytes)
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)
    const antes = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })

    await closeDatabase(opened)
    opened = openDatabase(dbPath)
    const depois = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    expect(depois).toEqual(antes)
  })
})
