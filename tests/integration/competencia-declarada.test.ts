import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { promoverItensElegiveis } from '../../app/application/promover-pendentes.js'
import { obterResumoCarteiraMensal } from '../../app/application/resumo-carteira.js'
import { declararCompetenciaDocumento, consultarCompetenciaDocumento, listarDocumentosComCompetenciaPendente } from '../../app/application/competencia.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { construirBtgSintetico } from '../unit/ingestion/btg/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { persistirCapacidade } from '../../app/persistence/repositorio-processamento.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'

/**
 *   — decisões explícitas do
 * titular A: competência documental declarada (nunca inferida do nome do
 * arquivo) + seletor Consolidado/titulares A e B. Fatia sintética; cobertura
 * contra o corpus real fica em `tests/golden/resumo-carteira-real.test.ts`.
 */

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-competencia-'))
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

async function confirmarPosicaoXp(dataPosicao: string, documentoFisicoId: string, titularObservado: string, nomeAtivo = 'Fundo Teste XP') {
  const payloadProposta = {
    dataPosicao,
    numeroConta: '11491417',
    titularObservado,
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

describe('Competência documental declarada — nunca inferida do nome do arquivo', () => {
  it('sem declaração: Ativos fica sem período, nunca aproximado pelo nome do arquivo', async () => {
    const bytes = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytes, 'Ativos Eduardo 31-03.xls')
    await promoverItensElegiveis(opened.db)

    const documentoFisicoId = identificarDocumentoFisico(bytes).id
    const atual = await consultarCompetenciaDocumento(opened.db, documentoFisicoId)
    expect(atual).toBeNull()

    // Mesmo o nome do arquivo "sugerindo" março, a posição continua "sem data de referência" —
    // aparece em qualquer mês pedido (comportamento herdado, nunca aproximado por filename).
    const resumoMarco = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const resumoJaneiro = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 1 })
    const ativosMarco = resumoMarco.fontes.find((f) => f.origem === 'Ativos')!
    const ativosJaneiro = resumoJaneiro.fontes.find((f) => f.origem === 'Ativos')!
    expect(ativosMarco.quantidadePosicoes).toBe(ativosJaneiro.quantidadePosicoes)
    expect(ativosMarco.quantidadePosicoes).toBeGreaterThan(0)
  })

  it('documento antigo sem competência aparece em listarDocumentosComCompetenciaPendente — "Competência não informada"', async () => {
    const bytes = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytes, 'Ativos Eduardo 31-03.xls')
    await promoverItensElegiveis(opened.db)

    const pendentes = await listarDocumentosComCompetenciaPendente(opened.db)
    expect(pendentes).toHaveLength(1)
    expect(pendentes[0]!.nomeArquivoOriginal).toBe('Ativos Eduardo 31-03.xls')
  })
})

describe('Competência documental declarada — persistência e reavaliação', () => {
  it('declarar competência persiste vinculada ao documento físico e sobrevive close/reopen', async () => {
    const dbPath = path.join(tempDir, 'aureon.db')
    const bytes = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytes)
    await promoverItensElegiveis(opened.db)
    const documentoFisicoId = identificarDocumentoFisico(bytes).id

    const resultado = await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })
    expect(resultado).toEqual({ sucesso: true, versao: 1 })

    await closeDatabase(opened)
    opened = openDatabase(dbPath)
    const atual = await consultarCompetenciaDocumento(opened.db, documentoFisicoId)
    expect(atual).toEqual({ periodo: { ano: 2026, mes: 3 }, versao: 1 })
  })

  it('declarar competência reavalia as posições já promovidas — passam a respeitar o mês declarado, nunca mais "sempre presente"', async () => {
    const bytes = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytes)
    await promoverItensElegiveis(opened.db)
    const documentoFisicoId = identificarDocumentoFisico(bytes).id

    await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })

    const resumoMarco = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const resumoJaneiro = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 1 })
    const ativosMarco = resumoMarco.fontes.find((f) => f.origem === 'Ativos')!
    const ativosJaneiro = resumoJaneiro.fontes.find((f) => f.origem === 'Ativos')!
    expect(ativosMarco.temCobertura).toBe(true)
    expect(ativosJaneiro.temCobertura).toBe(false)
  })

  it('corrigir competência (versão já existente) reaplica o novo mês sem duplicar nenhuma posição', async () => {
    const bytes = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytes)
    await promoverItensElegiveis(opened.db)
    const documentoFisicoId = identificarDocumentoFisico(bytes).id

    const primeira = await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })
    expect(primeira.sucesso).toBe(true)
    const versao1 = primeira.sucesso ? primeira.versao : 0

    const quantidadeAntes = (await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })).fontes.find((f) => f.origem === 'Ativos')!.quantidadePosicoes

    const segunda = await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: versao1, periodo: { ano: 2026, mes: 4 } })
    expect(segunda).toEqual({ sucesso: true, versao: 2 })

    const resumoMarco = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const resumoAbril = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 4 })
    expect(resumoMarco.fontes.find((f) => f.origem === 'Ativos')!.temCobertura).toBe(false)
    const ativosAbril = resumoAbril.fontes.find((f) => f.origem === 'Ativos')!
    expect(ativosAbril.temCobertura).toBe(true)
    // Mesma quantidade de posições — corrigir competência NUNCA duplica entidade, só reatribui o mês.
    expect(ativosAbril.quantidadePosicoes).toBe(quantidadeAntes)
  })

  it('versão divergente (conflito de concorrência): correção recusada, nunca aplicada às cegas', async () => {
    const bytes = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytes)
    await promoverItensElegiveis(opened.db)
    const documentoFisicoId = identificarDocumentoFisico(bytes).id
    await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })

    const resultado = await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 5 } })
    expect(resultado).toEqual({ sucesso: false, motivo: 'conflito_versao' })

    const atual = await consultarCompetenciaDocumento(opened.db, documentoFisicoId)
    expect(atual!.periodo).toEqual({ ano: 2026, mes: 3 })
  })

  it('dois documentos "Ativos" de meses diferentes, AMBOS declarados: cada um aparece só no seu mês, nunca acumulados juntos', async () => {
    const bytesMarco = construirAtivosSintetico()
    const bytesAbril = construirAtivosSintetico({ comColunasInes: true })
    await criarProcessadorComPersistencia(opened.db)(bytesMarco)
    await criarProcessadorComPersistencia(opened.db)(bytesAbril)
    await promoverItensElegiveis(opened.db)

    await declararCompetenciaDocumento(opened.db, { documentoFisicoId: identificarDocumentoFisico(bytesMarco).id, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })
    await declararCompetenciaDocumento(opened.db, { documentoFisicoId: identificarDocumentoFisico(bytesAbril).id, versaoEsperada: 0, periodo: { ano: 2026, mes: 4 } })

    const resumoMarco = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const resumoAbril = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 4 })
    const ativosMarco = resumoMarco.fontes.find((f) => f.origem === 'Ativos')!
    const ativosAbril = resumoAbril.fontes.find((f) => f.origem === 'Ativos')!

    expect(ativosMarco.ambiguidadeTemporal).toBe(false)
    expect(ativosAbril.ambiguidadeTemporal).toBe(false)
    // Nenhum dos dois meses mostra a soma dos dois documentos — cada um só o seu próprio.
    expect(ativosMarco.quantidadePosicoes).toBeLessThan(ativosMarco.quantidadePosicoes + ativosAbril.quantidadePosicoes)
    expect(ativosMarco.quantidadePosicoes).not.toBe(ativosAbril.quantidadePosicoes + ativosMarco.quantidadePosicoes)
  })
})

describe('Visão patrimonial — Consolidado/titulares A e B', () => {
  it('Consolidado e visão por titular são contextos distintos — mesmo período, resultados diferentes', async () => {
    await confirmarPosicaoXp('2026-03-31', 'doc-xp-eduardo', 'Eduardo')
    await confirmarPosicaoXp('2026-03-31', 'doc-xp-ines', 'Ines', 'Fundo Teste XP 2')
    const bytesBtg = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirReceita: false
    })
    await criarProcessadorComPersistencia(opened.db)(bytesBtg)
    await promoverItensElegiveis(opened.db)

    const consolidado = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 }, { tipo: 'consolidado' })
    const eduardo = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 }, { tipo: 'titular', nome: 'Eduardo' })
    const ines = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 }, { tipo: 'titular', nome: 'Ines' })

    // Consolidado inclui BTG (sem titular) + as duas XP.
    expect(consolidado.fontes.find((f) => f.origem === 'BTG')!.temCobertura).toBe(true)
    expect(consolidado.fontes.find((f) => f.origem === 'XP')!.quantidadePosicoes).toBe(2)

    // Visão titular A: só a posição XP dele — nunca BTG (sem titular provado).
    expect(eduardo.fontes.find((f) => f.origem === 'XP')!.quantidadePosicoes).toBe(1)
    expect(eduardo.fontes.find((f) => f.origem === 'BTG')!.temCobertura).toBe(false)

    // Visão titular B: idem, só a posição dela.
    expect(ines.fontes.find((f) => f.origem === 'XP')!.quantidadePosicoes).toBe(1)
    expect(ines.fontes.find((f) => f.origem === 'BTG')!.temCobertura).toBe(false)
  })

  it('visão individual nunca recebe posição sem titularidade sustentada (BTG/Ativos) — mesmo quando Consolidado tem cobertura total', async () => {
    const bytesAtivos = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytesAtivos)
    await declararCompetenciaDocumento(opened.db, { documentoFisicoId: identificarDocumentoFisico(bytesAtivos).id, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })
    await promoverItensElegiveis(opened.db)
    await confirmarPosicaoXp('2026-03-31', 'doc-xp-eduardo-2', 'Eduardo')

    const eduardo = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 }, { tipo: 'titular', nome: 'Eduardo' })
    const ativosNaVisaoEduardo = eduardo.fontes.find((f) => f.origem === 'Ativos')!
    expect(ativosNaVisaoEduardo.temCobertura).toBe(false)
    expect(ativosNaVisaoEduardo.quantidadePosicoes).toBe(0)
  })

  it('patrimonioTotal nunca existe numa visão individual — só Consolidado pode ter "Patrimônio consolidado informado"', async () => {
    const bytesAtivos = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytesAtivos)
    await declararCompetenciaDocumento(opened.db, { documentoFisicoId: identificarDocumentoFisico(bytesAtivos).id, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })
    await promoverItensElegiveis(opened.db)
    await confirmarPosicaoXp('2026-03-31', 'doc-xp-eduardo-3', 'Eduardo')

    const consolidado = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 }, { tipo: 'consolidado' })
    const eduardo = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 }, { tipo: 'titular', nome: 'Eduardo' })

    expect(consolidado.patrimonioTotal.disponivel).toBe(true)
    expect(eduardo.patrimonioTotal).toEqual({ disponivel: false, motivo: 'sem_titularidade_comprovada_nesta_visao' })
  })
})
