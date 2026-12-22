import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { obterResumoPendencias } from '../../app/application/avaliar-pendencias.js'
import { obterResumoHome } from '../../app/application/home.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { aplicarDecisao, buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { construirBtgSintetico } from '../unit/ingestion/btg/fixtures.js'
import { construirBancoASintetico, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'
import { construirFaturaC6Sintetica, LINHA_UNICA, LINHA_SEM_CATEGORIA, type LinhaFaturaSintetica } from '../unit/ingestion/c6-fatura/fixtures.js'

let tempDir: string
let opened: OpenedDatabase
let localAppDataAnterior: string | undefined

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-home-'))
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
  if (localAppDataAnterior === undefined) delete process.env['LOCALAPPDATA']
  else process.env['LOCALAPPDATA'] = localAppDataAnterior
  localAppDataAnterior = undefined
})

/**
 * Fatura C6 real sempre chega cifrada (mesmo mecanismo de
 * `tests/integration/processar-documento.test.ts`) — reproduzido aqui só
 * para exercitar o contrato canônico de fluxo financeiro através do pipeline real,
 * nunca um atalho que insira `entidade_definitiva` direto no banco.
 */
async function confirmarFaturaC6Protegida(linhas: LinhaFaturaSintetica[]): Promise<void> {
  if (localAppDataAnterior === undefined) localAppDataAnterior = process.env['LOCALAPPDATA']
  process.env['LOCALAPPDATA'] = path.join(tempDir, 'AppData')
  const dirSecrets = path.join(tempDir, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dirSecrets, { recursive: true })
  const senhaTeste = 'senha-teste-home-fatura-000'
  const protegidoDpapi = Dpapi.protectData(Buffer.from(senhaTeste, 'utf16le'), null, 'CurrentUser')
  writeFileSync(path.join(dirSecrets, 'c6-fatura-master.dpapi'), Buffer.from(protegidoDpapi).toString('hex'), 'utf-8')

  const bytesDesprotegidos = await construirFaturaC6Sintetica({ linhas })
  const bytesProtegidos = new Uint8Array(officeCrypto.encrypt(Buffer.from(bytesDesprotegidos), { password: senhaTeste }))

  const processar = criarProcessadorComPersistencia(opened.db)
  await processar(bytesProtegidos)
  for (const item of await buscarItensPropostos(opened.db)) {
    await confirmarItem(opened.db, item.itemPropostoId)
  }
}

describe('read-model da Home — só entidade definitiva confirmada + Pendências', () => {
  it('Home vazia: banco sem nenhum documento processado', async () => {
    const resumo = await obterResumoHome(opened.db)
    expect(resumo).toEqual({
      documentosProcessados: 0,
      movimentacoesConfirmadas: 0,
      entradasObservadas: 0,
      entradasValor: '0.00',
      salarioIdentificado: { quantidade: 0, valor: '0.00', demaisEntradasQuantidade: 0, demaisEntradasValor: '0.00' },
      saidasObservadas: 0,
      saidasValor: '0.00',
      movimentacoesComFinalidade: 0,
      movimentacoesSemFinalidade: 0,
      entradasSemFinalidade: { quantidade: 0, valor: '0.00' },
      saidasSemFinalidade: { quantidade: 0, valor: '0.00' },
      distribuicaoCategorias: [],
      distribuicaoOutrasMovimentacoes: [],
      // Correção pré-demo (item 4): sem nenhuma movimentação confirmada, não há "0 entradas e 0
      // saídas observadas" — ausência de dado nunca vira insight de zero financeiro.
      insights: [],
      posicoesConfirmadas: 0,
      receitasConfirmadas: 0,
      pendencias: 0,
      integridadePromocao: { estado: 'completa' }, // nada importado, nada pendente de promoção
      // Nenhum extrato Santander e nenhum documento sem escopo: nada a confirmar.
      vigenciaSantander: {
        estado: 'sem-extrato-santander',
        extratos: 0,
        vigentes: 0,
        naoVigentes: 0,
        emConflito: 0,
        naoAvaliados: 0,
        decisoesForaDaVigencia: 0,
        correcoesNaoReconhecidas: 0,
        filtroAtivo: false,
        totaisIncluemDocumentosNaoVigentes: false,
        totaisSantanderIndeterminados: false,
        totaisNaoConfirmados: false
      },
      competenciaC6Indeterminada: false,
      itauIndeterminado: false,
      periodo: null,
      pagamentosCartaoSemVinculoComprovado: { quantidade: 0, total: null }
    })
  })

  it('entidade apenas proposta (nunca confirmada) não entra na contagem da Home', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)

    const resumo = await obterResumoHome(opened.db)
    expect(resumo.movimentacoesConfirmadas).toBe(0)
    // Documento já foi processado com sucesso mesmo sem nenhuma entidade confirmada ainda.
    expect(resumo.documentosProcessados).toBe(1)
  })

  it('Transacao confirmada entra só na contagem de movimentações, nunca em posições/receitas — e conta como saída sem finalidade (sem Categoria/Tipo Econômico)', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const itemId = (await buscarItensPropostos(opened.db))[0]!.itemPropostoId
    await confirmarItem(opened.db, itemId)

    const resumo = await obterResumoHome(opened.db)
    expect(resumo.movimentacoesConfirmadas).toBe(1)
    expect(resumo.posicoesConfirmadas).toBe(0)
    expect(resumo.receitasConfirmadas).toBe(0)
    expect(resumo.entradasObservadas + resumo.saidasObservadas).toBe(1)
    expect(resumo.movimentacoesComFinalidade).toBe(0)
    expect(resumo.movimentacoesSemFinalidade).toBe(1)
  })

  it('entradas/saídas em R$ somam TODAS as movimentações (mesmo sem Categoria); distribuição/insights só entre categorizadas', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    for (const item of await buscarItensPropostos(opened.db)) {
      await confirmarItem(opened.db, item.itemPropostoId)
    }

    // LINHA_MOVIMENTO_1 = -50,00 (Saída), LINHA_MOVIMENTO_2 = 1.200,00 (Entrada) — nenhuma categorizada ainda.
    const semCategoria = await obterResumoHome(opened.db)
    expect(semCategoria.entradasObservadas).toBe(1)
    expect(semCategoria.entradasValor).toBe('1200.00')
    expect(semCategoria.saidasObservadas).toBe(1)
    expect(semCategoria.saidasValor).toBe('50.00')
    expect(semCategoria.distribuicaoCategorias).toEqual([])
    expect(semCategoria.insights).not.toContainEqual(expect.objectContaining({ tipo: 'categoriaMaiorValor' }))
    expect(semCategoria.insights).toContainEqual({ tipo: 'semFinalidade', quantidade: 2 })

    const alvo = (await listarTransacoesConfirmadas(opened.db)).find((t) => t.valor === '-50.00')!
    await corrigirClassificacao(opened.db, alvo.id, alvo.versao, {
      categoria: { acao: 'definir', valor: 'Transporte' },
      subcategoria: { acao: 'definir', valor: 'Combustível' }
    })

    const comCategoria = await obterResumoHome(opened.db)
    // Entradas/saídas continuam somando TODAS — categorizar uma não muda o total observado.
    expect(comCategoria.entradasValor).toBe('1200.00')
    expect(comCategoria.saidasValor).toBe('50.00')
    expect(comCategoria.movimentacoesComFinalidade).toBe(1)
    expect(comCategoria.movimentacoesSemFinalidade).toBe(1)
    expect(comCategoria.distribuicaoCategorias).toEqual([{ categoria: 'Transporte', quantidade: 1, valor: '50.00' }])
    expect(comCategoria.insights).toContainEqual({ tipo: 'categoriaMaiorValor', categoria: 'Transporte', valor: '50.00' })
    expect(comCategoria.insights).toContainEqual({ tipo: 'concentracaoCategoria', categoria: 'Transporte', percentual: 100 })
    expect(comCategoria.insights).toContainEqual({ tipo: 'percentualFinalidade', percentual: 50 })
  })

  it('Dashboard V2 (UX/UI): período combina o range real de TODOS os documentos, nunca inventa quando não há evidência', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    for (const item of await buscarItensPropostos(opened.db)) {
      await confirmarItem(opened.db, item.itemPropostoId)
    }

    // LINHA_MOVIMENTO_1 = 02/03/2026, LINHA_MOVIMENTO_2 = 03/03/2026 — ambas março/2026.
    const resumo = await obterResumoHome(opened.db)
    expect(resumo.periodo).toEqual({ inicio: { ano: 2026, mes: 3 }, fim: { ano: 2026, mes: 3 } })
  })

  it('Dashboard V2 (UX/UI): período é null quando nenhuma entidade confirmada tem evidência de data (só Posição BTG)', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'A', qtde: 1, precoFechamento: 1, precoMedio: 1, saldoBruto: 1 }],
      linhasTransito: []
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const resumo = await obterResumoHome(opened.db)
    expect(resumo.periodo).toBeNull()
  })

  it('correção pós-demo: Entrada com Categoria nunca entra em "distribuição de despesas" (caso real: PIX recebido herdando Categoria "Pagamento de Cartões" do histórico)', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_2]) // Entrada 1.200,00
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    for (const item of await buscarItensPropostos(opened.db)) {
      await confirmarItem(opened.db, item.itemPropostoId)
    }

    const entrada = (await listarTransacoesConfirmadas(opened.db)).find((t) => t.valor === '1200.00')!
    await corrigirClassificacao(opened.db, entrada.id, entrada.versao, {
      categoria: { acao: 'definir', valor: 'Pagamento de Cartões' },
      subcategoria: { acao: 'definir', valor: 'Pagamento de Cartões' }
    })

    const resumo = await obterResumoHome(opened.db)
    // Categoria fica visível na Transacao (finalidade identificada), mas Entrada nunca entra na
    // distribuição de despesas por categoria — só Saída representa despesa/consumo.
    expect(resumo.movimentacoesComFinalidade).toBe(1)
    expect(resumo.distribuicaoCategorias).toEqual([])
    expect(resumo.distribuicaoOutrasMovimentacoes).toEqual([])
    expect(resumo.insights).not.toContainEqual(expect.objectContaining({ tipo: 'categoriaMaiorValor' }))
  })

  it('correção pós-demo: Saída com Categoria + Tipo Econômico (PagamentoFatura) vai para "outras movimentações", nunca para "despesas por categoria" (evita dupla contagem)', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1]) // Saída 50,00
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    for (const item of await buscarItensPropostos(opened.db)) {
      await confirmarItem(opened.db, item.itemPropostoId)
    }

    const saida = (await listarTransacoesConfirmadas(opened.db)).find((t) => t.valor === '-50.00')!
    await corrigirClassificacao(opened.db, saida.id, saida.versao, {
      categoria: { acao: 'definir', valor: 'Pagamento de Cartões' },
      subcategoria: { acao: 'definir', valor: 'Pagamento de Cartões' },
      tipoEconomico: { acao: 'definir', valor: 'PagamentoFatura' }
    })

    const resumo = await obterResumoHome(opened.db)
    expect(resumo.distribuicaoCategorias).toEqual([])
    expect(resumo.distribuicaoOutrasMovimentacoes).toEqual([{ tipoEconomico: 'PagamentoFatura', quantidade: 1, valor: '50.00' }])
    expect(resumo.insights).not.toContainEqual(expect.objectContaining({ tipo: 'categoriaMaiorValor', categoria: 'Pagamento de Cartões' }))
    // Contrato canônico de fluxo financeiro: PagamentoFatura nunca soma
    // em Saídas — é a mesma saída de caixa já representada pelas compras individuais da fatura.
    expect(resumo.saidasValor).toBe('0.00')
    expect(resumo.entradasObservadas + resumo.saidasObservadas).toBe(0)
  })

  it('contrato canônico de fluxo financeiro: TransferenciaInterna nunca soma; Estorno recebido é Entrada', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1, LINHA_MOVIMENTO_2])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    for (const item of await buscarItensPropostos(opened.db)) {
      await confirmarItem(opened.db, item.itemPropostoId)
    }

    const transacoes = await listarTransacoesConfirmadas(opened.db)
    const saida = transacoes.find((t) => t.valor === '-50.00')!
    const entrada = transacoes.find((t) => t.valor === '1200.00')!
    await corrigirClassificacao(opened.db, saida.id, saida.versao, { tipoEconomico: { acao: 'definir', valor: 'TransferenciaInterna' } })
    await corrigirClassificacao(opened.db, entrada.id, entrada.versao, { tipoEconomico: { acao: 'definir', valor: 'Estorno' } })

    const resumo = await obterResumoHome(opened.db)
    expect(resumo.movimentacoesConfirmadas).toBe(2)
    expect(resumo.entradasObservadas).toBe(1)
    expect(resumo.saidasObservadas).toBe(0)
    expect(resumo.entradasValor).toBe('1200.00')
    expect(resumo.saidasValor).toBe('0.00')
    expect(resumo.distribuicaoOutrasMovimentacoes).toEqual([{ tipoEconomico: 'TransferenciaInterna', quantidade: 1, valor: '50.00' }])
  })

  it('contrato canônico de fluxo financeiro: compra de fatura C6 (valor positivo) conta como Saída, nunca como Entrada', async () => {
    await confirmarFaturaC6Protegida([LINHA_UNICA]) // valorReais: 50 (positivo) — compra confirmada por evidência real

    const resumo = await obterResumoHome(opened.db)
    expect(resumo.movimentacoesConfirmadas).toBe(1)
    expect(resumo.entradasObservadas).toBe(0)
    expect(resumo.saidasObservadas).toBe(1)
    expect(resumo.saidasValor).toBe('50.00')
    expect(resumo.entradasValor).toBe('0.00')
  })

  it('contrato canônico de fluxo financeiro: crédito/estorno de fatura C6 (valor negativo, sem Tipo Econômico) fica ambíguo — nunca soma em Entradas nem Saídas', async () => {
    await confirmarFaturaC6Protegida([LINHA_SEM_CATEGORIA]) // valorReais: -200 (negativo, sem contrato para saber se é pagamento/estorno/outro)

    const resumo = await obterResumoHome(opened.db)
    expect(resumo.movimentacoesConfirmadas).toBe(1)
    // Nunca forçado a Entrada nem a Saída — "sem contrato" não é R$0,00 silencioso, é ausência real do total.
    expect(resumo.entradasObservadas + resumo.saidasObservadas).toBe(0)
    expect(resumo.entradasValor).toBe('0.00')
    expect(resumo.saidasValor).toBe('0.00')
  })

  it('contrato canônico de fluxo financeiro: sem dupla contagem conta × cartão — pagamento da fatura no extrato exclui, compra na fatura conta uma vez só', async () => {
    const bytesExtrato = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1]) // Saída 50,00
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytesExtrato)
    for (const item of await buscarItensPropostos(opened.db)) {
      await confirmarItem(opened.db, item.itemPropostoId)
    }
    const pagamentoFatura = (await listarTransacoesConfirmadas(opened.db)).find((t) => t.valor === '-50.00')!
    await corrigirClassificacao(opened.db, pagamentoFatura.id, pagamentoFatura.versao, {
      tipoEconomico: { acao: 'definir', valor: 'PagamentoFatura' }
    })

    await confirmarFaturaC6Protegida([LINHA_UNICA]) // compra real de 50,00 já individualizada na fatura

    const resumo = await obterResumoHome(opened.db)
    expect(resumo.movimentacoesConfirmadas).toBe(2)
    // Só a compra da fatura conta como Saída — o pagamento da fatura no extrato (mesma saída de
    // caixa) está excluído, nunca dobrando o valor.
    expect(resumo.saidasObservadas).toBe(1)
    expect(resumo.saidasValor).toBe('50.00')
    expect(resumo.entradasObservadas).toBe(0)
  })

  it('Posição e Receita permanecem semanticamente separadas na Home; provento sem data ("a receber") não é pendência', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'A', qtde: 1, precoFechamento: 1, precoMedio: 1, saldoBruto: 1 }],
      linhasTransito: [{ data: 'N/D', descricao: 'DIVIDENDOS - A', valor: 5 }]
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)

    const antes = await obterResumoHome(opened.db)
    expect(antes.posicoesConfirmadas).toBe(0)
    expect(antes.receitasConfirmadas).toBe(0)
    expect(antes.pendencias).toBe(0) // receita sem data é "a receber": não é decisão humana

    const resumoPendencias = await obterResumoPendencias(opened.db)
    const posicaoId = resumoPendencias.itensProntos[0]!.itemPropostoId
    const receitaId = (await buscarItensPropostos(opened.db)).find((i) => i.tipo === 'receita-btg')!.itemPropostoId

    await confirmarItem(opened.db, posicaoId)
    const depoisPosicao = await obterResumoHome(opened.db)
    expect(depoisPosicao.posicoesConfirmadas).toBe(1)
    expect(depoisPosicao.receitasConfirmadas).toBe(0) // ainda separada, nunca somada/fundida
    expect(depoisPosicao.pendencias).toBe(0)

    // data informada por uma pessoa antes da regra "a receber" (decisão legada): continua valendo e permite confirmar
    await aplicarDecisao(opened.db, { tipo: 'btg-receita-data-liquidacao-ausente', chaveSemantica: null, itensPropostoIds: [receitaId], resposta: { dataLiquidacao: '2026-03-10' } })
    await confirmarItem(opened.db, receitaId)
    const depoisReceita = await obterResumoHome(opened.db)
    expect(depoisReceita.posicoesConfirmadas).toBe(1)
    expect(depoisReceita.receitasConfirmadas).toBe(1)
    expect(depoisReceita.pendencias).toBe(0)
  })

  it('close/reopen: resumo da Home continua coerente após reabrir o banco', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1])
    const dbPath = path.join(tempDir, 'closereopen.db')
    await closeDatabase(opened)
    opened = openDatabase(dbPath)

    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const itemId = (await buscarItensPropostos(opened.db))[0]!.itemPropostoId
    await confirmarItem(opened.db, itemId)
    await closeDatabase(opened)

    opened = openDatabase(dbPath)
    const resumo = await obterResumoHome(opened.db)
    expect(resumo.movimentacoesConfirmadas).toBe(1)
  })

  it('reimportação do mesmo documento não duplica a contagem da Home', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const itemId = (await buscarItensPropostos(opened.db))[0]!.itemPropostoId
    await confirmarItem(opened.db, itemId)
    await processar(bytes) // reimportação

    const resumo = await obterResumoHome(opened.db)
    expect(resumo.movimentacoesConfirmadas).toBe(1)
  })
})
