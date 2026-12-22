import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { obterResumoCarteiraMensal, listarMesesPatrimonioDisponiveis } from '../../app/application/resumo-carteira.js'
import { declararCompetenciaDocumento } from '../../app/application/competencia.js'
import { consultarPosicoes } from '../../app/application/consultas.js'
import { construirXpPosicaoSintetico } from '../unit/ingestion/xp-posicao/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { construirBtgSintetico } from '../unit/ingestion/btg/fixtures.js'

/**
 * Auditoria independente (acha): "Home soma snapshots de meses diferentes e apresenta o
 * resultado como patrimônio atual/identificado" e "parcial de um titular rotulado como consolidado".
 * Regressão direta na BASE PATRIMONIAL (`obterResumoCarteiraMensal`/`listarMesesPatrimonioDisponiveis`,
 * `app/application/resumo-carteira.ts`) — a mesma que `Home.tsx` passou a usar (nunca mais
 * `patrimonio.listarPosicoes()` sem período) e que `ResumoCarteira.tsx`/`Patrimonio.tsx` já usavam. Banco
 * descartável, % sintéticos, valores conhecidos e controlados desde a origem — reconciliação
 * feita contra o PRÓPRIO valor com que o documento foi construído, nunca contra um número lido da tela.
 */
const CHAVE = new Uint8Array(32).fill(7)

let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-patrimonio-home-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (e) {
    console.warn(`[teste] não foi possível limpar ${tempDir}: ${(e as Error).message}`)
  }
})

describe('A base patrimonial NUNCA soma snapshots XP de meses diferentes', () => {
  it('três meses de XP com valores DISTINTOS e conhecidos: o mês mais recente mostra só o SEU valor, nunca a soma dos três', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })

    const jan = await construirXpPosicaoSintetico({
      dataPosicaoBr: '31/01/2026',
      linhasFundo: [{ nomeAtivo: 'Fundo A', valorPosicao: 'R$ 1.000,00', percentualAlocacao: '100%', rentabilidadeLiquida: '0%', rentabilidadeBruta: '0%', valorAplicado: 'R$ 1.000,00', valorLiquido: 'R$ 1.000,00' }]
    })
    const fev = await construirXpPosicaoSintetico({
      dataPosicaoBr: '28/02/2026',
      linhasFundo: [{ nomeAtivo: 'Fundo A', valorPosicao: 'R$ 2.000,00', percentualAlocacao: '100%', rentabilidadeLiquida: '0%', rentabilidadeBruta: '0%', valorAplicado: 'R$ 2.000,00', valorLiquido: 'R$ 2.000,00' }]
    })
    const mar = await construirXpPosicaoSintetico({
      dataPosicaoBr: '31/03/2026',
      linhasFundo: [{ nomeAtivo: 'Fundo A', valorPosicao: 'R$ 3.000,00', percentualAlocacao: '100%', rentabilidadeLiquida: '0%', rentabilidadeBruta: '0%', valorAplicado: 'R$ 3.000,00', valorLiquido: 'R$ 3.000,00' }]
    })

    for (const bytes of [jan, fev, mar]) {
      const r = await processar(bytes)
      expect(r.reconhecido).toBe(true)
    }

    const meses = await listarMesesPatrimonioDisponiveis(opened.db)
    expect(meses).toEqual([{ ano: 2026, mes: 1 }, { ano: 2026, mes: 2 }, { ano: 2026, mes: 3 }])

    // Mês mais recente (março): só o valor de março, nunca 1000+2000+3000 = 6000.
    const resumoMarco = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const xpMarco = resumoMarco.fontes.find((f) => f.origem === 'XP')!
    expect(xpMarco.temCobertura).toBe(true)
    expect(xpMarco.totalDentroDaFonte).toBe('3000.00')
    expect(xpMarco.quantidadePosicoes).toBe(1)

    // Janeiro isoladamente: só o valor de janeiro.
    const resumoJan = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 1 })
    const xpJan = resumoJan.fontes.find((f) => f.origem === 'XP')!
    expect(xpJan.totalDentroDaFonte).toBe('1000.00')

    // Fevereiro isoladamente: só o valor de fevereiro.
    const resumoFev = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 2 })
    const xpFev = resumoFev.fontes.find((f) => f.origem === 'XP')!
    expect(xpFev.totalDentroDaFonte).toBe('2000.00')

    // Um mês SEM nenhum documento (abril): XP sem cobertura, nunca herdando o valor de março.
    const resumoAbr = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 4 })
    const xpAbr = resumoAbr.fontes.find((f) => f.origem === 'XP')!
    expect(xpAbr.temCobertura).toBe(false)
  })
})

describe('Cobertura parcial nunca é apresentada como consolidado completo', () => {
  it('só o documento "Ativos" de um titular confirmado: o total reconcilia exatamente com ESSE documento, nunca inclui um segundo titular que nunca foi importado', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
    // Fixture com o TOTAL conhecido de antemão (R$ 208,00 — soma das duas linhas de "titular B": R$ 317,12 + -R$135,68 +...
    // na prática o parser lê "Total atual" de cada linha: -R$183,00 + R$391,00 = R$208,00, reconciliado abaixo
    // diretamente com os MESMOS bytes construídos, nunca um número assumido).
    const bytesAtivos = construirAtivosSintetico({ comColunasInes: true })
    const resultado = await processar(bytesAtivos)
    expect(resultado.reconhecido).toBe(true)

    // Declara competência de abril/2026 para este único documento (mecanismo real — nunca inferida do nome do arquivo).
    const documentoFisicoId = identificarDocumentoFisico(bytesAtivos).id
    const declaracao = await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 4 } })
    expect(declaracao.sucesso).toBe(true)

    const resumo = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 4 })
    const fonteAtivos = resumo.fontes.find((f) => f.origem === 'Ativos')!
    expect(fonteAtivos.temCobertura).toBe(true)
    expect(fonteAtivos.quantidadePosicoes).toBe(2) // as duas posições reais do fixture "titular B"

    // Reconciliação DIRETA: o total da fonte bate exatamente com a soma das "Total atual" das duas linhas
    // reais do fixture (R$ -183,00 + R$ 391,00 = R$ 208,00) — nunca um valor maior que sugira um segundo
    // titular (ex.: titular A) ter sido incluído sem nunca ter sido importado.
    expect(fonteAtivos.totalDentroDaFonte).toBe('208.00')

    // O total consolidado (quando disponível) É exatamente este valor — nunca inflado por uma pessoa que
    // não foi importada.
    expect(resumo.patrimonioTotal).toEqual({ disponivel: true, total: '208.00', baseadoEm: 'Ativos', competenciaMensal: false, referencia: { tipo: 'mes-do-documento', periodo: { ano: 2026, mes: 4 }, origem: 'declarada-por-voce', titulares: [] } }) // O mês foi DECLARADO por esta pessoa (acima) e o documento não tem titular conhecido → lista vazia (a tela mantém "cobertura por titular não verificável")
  })
})

/**
 * Achado de auditoria — topo do Patrimônio (674 posições históricas apresentadas como se fossem "as
 * posições" do mês): `Patrimonio.tsx` chama `consultarPosicoes` (SEM período — a mesma consulta usada por
 * `patrimonio:listarPosicoes`) e filtra no usuário pelo período mais recente + `aindaSemPeriodoResolvido`.
 * Este teste prova, com múltiplos documentos reais processados (BTG sem data + XP de DOIS meses distintos),
 * que esse conjunto filtrado NUNCA diverge da base "aprovada" que a Home já usa
 * (`obterResumoCarteiraMensal`/`listarMesesPatrimonioDisponiveis`): a contagem por fonte bate exatamente, o
 * snapshot XP antigo nunca é somado junto do mais recente, e o BTG (sem data por natureza) nunca some do
 * conjunto, em nenhum mês.
 */
describe('achado de auditoria — topo do Patrimônio nunca diverge da base usada pela Home (múltiplos documentos, fontes sobrepostas)', () => {
  it('BTG (sem data) + XP de dois meses distintos: o conjunto filtrado pelo usuário bate exatamente com a contagem por fonte da Home, em cada mês', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })

    const btg = await construirBtgSintetico()
    const xpJan = await construirXpPosicaoSintetico({
      dataPosicaoBr: '31/01/2026',
      linhasFundo: [{ nomeAtivo: 'Fundo Jan', valorPosicao: 'R$ 1.500,00', percentualAlocacao: '100%', rentabilidadeLiquida: '0%', rentabilidadeBruta: '0%', valorAplicado: 'R$ 1.500,00', valorLiquido: 'R$ 1.500,00' }]
    })
    const xpMar = await construirXpPosicaoSintetico({
      dataPosicaoBr: '31/03/2026',
      linhasFundo: [{ nomeAtivo: 'Fundo Mar', valorPosicao: 'R$ 2.500,00', percentualAlocacao: '100%', rentabilidadeLiquida: '0%', rentabilidadeBruta: '0%', valorAplicado: 'R$ 2.500,00', valorLiquido: 'R$ 2.500,00' }]
    })

    for (const bytes of [btg, xpJan, xpMar]) {
      const r = await processar(bytes)
      expect(r.reconhecido).toBe(true)
    }

    const meses = await listarMesesPatrimonioDisponiveis(opened.db)
    expect(meses).toEqual([{ ano: 2026, mes: 1 }, { ano: 2026, mes: 3 }])
    const ultimoPeriodo = meses[meses.length - 1]!

    // Réplica EXATA do filtro client-side de `Patrimonio.tsx` (posicoesDoPeriodo): nunca uma segunda regra.
    const todasAsPosicoes = await consultarPosicoes(opened.db)
    const posicoesDoTopo = todasAsPosicoes.filter(
      (p) => p.aindaSemPeriodoResolvido || (p.periodoAno === ultimoPeriodo.ano && p.periodoMes === ultimoPeriodo.mes)
    )

    // Nunca acumula os dois snapshots XP: só o de março aparece junto do BTG.
    expect(posicoesDoTopo).toHaveLength(2)
    expect(posicoesDoTopo.some((p) => p.ativo === 'Fundo Jan')).toBe(false)
    expect(posicoesDoTopo.some((p) => p.ativo === 'Fundo Mar')).toBe(true)
    expect(posicoesDoTopo.filter((p) => p.aindaSemPeriodoResolvido)).toHaveLength(1) // só o BTG

    // Paridade com a base da Home: mesma contagem por fonte que `obterResumoCarteiraMensal` reporta para março.
    const resumoMar = await obterResumoCarteiraMensal(opened.db, ultimoPeriodo)
    const btgMar = resumoMar.fontes.find((f) => f.origem === 'BTG')!
    const xpMarFonte = resumoMar.fontes.find((f) => f.origem === 'XP')!
    expect(btgMar.quantidadePosicoes).toBe(posicoesDoTopo.filter((p) => p.aindaSemPeriodoResolvido).length)
    expect(xpMarFonte.quantidadePosicoes).toBe(posicoesDoTopo.filter((p) => !p.aindaSemPeriodoResolvido).length)

    // Em janeiro (mês mais antigo, não o "mais recente"): a Home mostra a posição XP de janeiro isolada; o
    // topo do Patrimônio (que só olha o mês MAIS RECENTE) nunca reproduz esse mês antigo — nenhuma divergência
    // de fonte errada, só um recorte de período diferente por desenho (mesma base, outro filtro de mês).
    const resumoJan = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 1 })
    const xpJanFonte = resumoJan.fontes.find((f) => f.origem === 'XP')!
    expect(xpJanFonte.quantidadePosicoes).toBe(1)
    expect(xpJanFonte.totalDentroDaFonte).toBe('1500.00')
  })

  /**
   * Pedido explícito de verificação: múltiplos snapshots BTG/Ativos SEM data de referência por natureza,
   * cada um com COMPETÊNCIA DECLARADA para um mês diferente. Uma vez declarada
   * `periodoAno`/`periodoMes` deixam de ser `null` e a posição passa a se comportar como qualquer posição
   * datada (`aindaSemPeriodoResolvido` vira `false`) — ela NUNCA continua elegível "pela ausência de data"
   * depois disso; usa-se o MESMO contrato aprovado, nunca uma regra nova inventada aqui.
   */
  it('duas posições BTG (Ações) SEM data, com competência declarada em meses DIFERENTES: nunca acumuladas juntas no topo, mesma contagem por fonte que a Home', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })

    const btgJan = await construirBtgSintetico({ linhasPosicao: [{ codigo: 'AAAA3', acao: 'EMPRESA A ON', qtde: 100, precoFechamento: 10, precoMedio: 9, saldoBruto: 1000 }] })
    const btgMar = await construirBtgSintetico({ linhasPosicao: [{ codigo: 'BBBB3', acao: 'EMPRESA B ON', qtde: 50, precoFechamento: 20, precoMedio: 18, saldoBruto: 1000 }] })

    for (const bytes of [btgJan, btgMar]) {
      const r = await processar(bytes)
      expect(r.reconhecido).toBe(true)
    }

    const docJan = identificarDocumentoFisico(btgJan).id
    const docMar = identificarDocumentoFisico(btgMar).id
    const dJan = await declararCompetenciaDocumento(opened.db, { documentoFisicoId: docJan, versaoEsperada: 0, periodo: { ano: 2026, mes: 1 } })
    expect(dJan.sucesso).toBe(true)
    const dMar = await declararCompetenciaDocumento(opened.db, { documentoFisicoId: docMar, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })
    expect(dMar.sucesso).toBe(true)

    const meses = await listarMesesPatrimonioDisponiveis(opened.db)
    expect(meses).toEqual([{ ano: 2026, mes: 1 }, { ano: 2026, mes: 3 }])
    const ultimoPeriodo = meses[meses.length - 1]!

    const todasAsPosicoes = await consultarPosicoes(opened.db)
    // Competência declarada: nenhuma das duas continua "sem período" — nunca mais elegível pela ausência de data.
    expect(todasAsPosicoes.every((p) => !p.aindaSemPeriodoResolvido)).toBe(true)
    const posicoesDoTopo = todasAsPosicoes.filter(
      (p) => p.aindaSemPeriodoResolvido || (p.periodoAno === ultimoPeriodo.ano && p.periodoMes === ultimoPeriodo.mes)
    )

    // Nunca acumula os dois snapshots BTG: só o de março aparece no topo.
    expect(posicoesDoTopo).toHaveLength(1)
    expect(posicoesDoTopo[0]!.codigoAtivo).toBe('BBBB3')

    // Paridade com a Home: `obterResumoCarteiraMensal(março)` mostra exatamente a mesma contagem/total.
    const resumoMar = await obterResumoCarteiraMensal(opened.db, ultimoPeriodo)
    const btgMarFonte = resumoMar.fontes.find((f) => f.origem === 'BTG')!
    expect(btgMarFonte.quantidadePosicoes).toBe(1)
    expect(btgMarFonte.totalDentroDaFonte).toBe('1000.00')

    // Em janeiro, a Home mostra a posição de janeiro isolada (nunca somada com março).
    const resumoJanBtg = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 1 })
    const btgJanFonte = resumoJanBtg.fontes.find((f) => f.origem === 'BTG')!
    expect(btgJanFonte.quantidadePosicoes).toBe(1)
    expect(btgJanFonte.totalDentroDaFonte).toBe('1000.00')
  })

  /**
   * Fontes sobrepostas: BTG (Ações) de um mês ANTIGO + "Ativos" (consolidado) de um mês mais recente — o
   * contrato aprovado já exclui BTG Ações da lista combinada sempre que
   * "Ativos" está presente (evidência: BTG Ações provadamente subsumido por Ativos), independente do mês —
   * essa exclusão é uma regra de EVIDÊNCIA DE DUPLICAÇÃO, não de período, e continua valendo como já era antes
   * desta correção (não é reescrita aqui). O que este teste prova é que, respeitada essa exclusão já
   * aprovada, o topo do Patrimônio nunca soma os dois nem diverge da Home para o mês mais recente.
   */
  it('BTG (mês antigo) + Ativos (mês mais recente): topo nunca soma as duas fontes, e bate com a Home para o mês mais recente', async () => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })

    const btgJan = await construirBtgSintetico({ linhasPosicao: [{ codigo: 'CCCC3', acao: 'EMPRESA C ON', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }] })
    const ativosMar = construirAtivosSintetico({ comColunasInes: true })

    for (const bytes of [btgJan, ativosMar]) {
      const r = await processar(bytes)
      expect(r.reconhecido).toBe(true)
    }

    const docBtgJan = identificarDocumentoFisico(btgJan).id
    const docAtivosMar = identificarDocumentoFisico(ativosMar).id
    expect((await declararCompetenciaDocumento(opened.db, { documentoFisicoId: docBtgJan, versaoEsperada: 0, periodo: { ano: 2026, mes: 1 } })).sucesso).toBe(true)
    expect((await declararCompetenciaDocumento(opened.db, { documentoFisicoId: docAtivosMar, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })).sucesso).toBe(true)

    const meses = await listarMesesPatrimonioDisponiveis(opened.db)
    const ultimoPeriodo = meses[meses.length - 1]!
    expect(ultimoPeriodo).toEqual({ ano: 2026, mes: 3 })

    const todasAsPosicoes = await consultarPosicoes(opened.db)
    // A exclusão aprovada já removeu BTG Ações da lista combinada — nunca aparece, nem em janeiro.
    expect(todasAsPosicoes.some((p) => p.codigoAtivo === 'CCCC3')).toBe(false)
    const posicoesDoTopo = todasAsPosicoes.filter(
      (p) => p.aindaSemPeriodoResolvido || (p.periodoAno === ultimoPeriodo.ano && p.periodoMes === ultimoPeriodo.mes)
    )
    // Só a posição de Ativos (março) — nunca a soma de BTG+Ativos, nunca o BTG de um mês diferente.
    expect(posicoesDoTopo.every((p) => p.codigoAtivo !== 'CCCC3')).toBe(true)

    // Paridade com a Home: para março, BTG fica de fora (seu próprio período é janeiro, não março) e Ativos
    // aparece — nem soma, nem confusão de mês.
    const resumoMar = await obterResumoCarteiraMensal(opened.db, ultimoPeriodo)
    const btgMarFonte = resumoMar.fontes.find((f) => f.origem === 'BTG')!
    const ativosMarFonte = resumoMar.fontes.find((f) => f.origem === 'Ativos')!
    expect(btgMarFonte.quantidadePosicoes).toBe(0) // BTG é de janeiro, não de março — nunca aparece aqui
    expect(ativosMarFonte.temCobertura).toBe(true)
    expect(ativosMarFonte.quantidadePosicoes).toBe(posicoesDoTopo.length)
  })
})
