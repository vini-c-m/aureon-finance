import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { promoverItensElegiveis } from '../../app/application/promover-pendentes.js'
import { obterResumoCarteiraMensal } from '../../app/application/resumo-carteira.js'
import { declararCompetenciaDocumento, consultarCompetenciaDocumento } from '../../app/application/competencia.js'
import * as repositorioCompetencia from '../../app/persistence/repositorio-competencia.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { construirBtgSintetico } from '../unit/ingestion/btg/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'

/**
 * Auditoria pós-Fase-5 — correção do P0
 * (atomicidade declaração+histórico+reavaliação) e do P1 (elegibilidade de
 * tipo). Testa especificamente as propriedades que a auditoria pediu:
 * rollback real de transação real, concorrência real quando a
 * infraestrutura permite, elegibilidade na escrita E na leitura de
 * fallback, precedência temporal, correção Mar→Abr sem residual, e
 * idempotência com autorreparo de drift legado.
 */

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-competencia-atomicidade-'))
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

/**
 * Gatilho SQLite REAL que aborta especificamente o `UPDATE` de
 * `entidade_definitiva.periodo_*` feito por `reavaliarPeriodoDocumento` —
 * nunca um mock JavaScript. `vi.spyOn` no módulo NÃO intercepta a chamada
 * interna que `declararCompetencia` faz a `reavaliarPeriodoDocumento`
 * (mesmo arquivo, referência direta, não passa pelo objeto de exports) —
 * confirmado empiricamente antes de escrever este teste. Um gatilho real no
 * banco força uma falha SQL genuína exatamente no último passo da
 * transação real, provando rollback de verdade: os `INSERT`s de
 * `competencia_declarada`/`competencia_declarada_historico`, executados
 * poucos statements antes DENTRO da mesma transação, precisam reverter
 * quando o gatilho aborta o `UPDATE` seguinte.
 */
const MES_QUE_ATIVA_FALHA = 6
function instalarGatilhoFalhaReavaliacao(sqlite: OpenedDatabase['sqlite']): void {
  sqlite.exec(`
    CREATE TRIGGER falha_simulada_reavaliacao
    BEFORE UPDATE OF periodo_mes ON entidade_definitiva
    WHEN NEW.periodo_mes = ${MES_QUE_ATIVA_FALHA}
    BEGIN
      SELECT RAISE(ABORT, 'falha simulada na reavaliacao (gatilho de teste)');
    END;
  `)
}

describe('Atomicidade real: falha na reavaliação reverte a transação INTEIRA (declaração real, historico real, rollback real)', () => {
  it('falha SQL real DEPOIS da escrita real de competencia_declarada/historico, DENTRO da mesma transação: nada fica commitado', async () => {
    const bytes = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytes)
    await promoverItensElegiveis(opened.db)
    const documentoFisicoId = identificarDocumentoFisico(bytes).id

    // Confirma o estado ANTES da tentativa: nenhuma competência declarada, nenhum histórico.
    expect(await consultarCompetenciaDocumento(opened.db, documentoFisicoId)).toBeNull()
    const historicoAntes = await opened.db
      .selectFrom('competencia_declarada_historico')
      .select('id')
      .where('documento_fisico_id', '=', documentoFisicoId)
      .execute()
    expect(historicoAntes).toHaveLength(0)
    const resumoAntes = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const ativosAntes = resumoAntes.fontes.find((f) => f.origem === 'Ativos')!
    expect(ativosAntes.temCobertura).toBe(true) // já promovido, sem competência — "sempre presente"

    instalarGatilhoFalhaReavaliacao(opened.sqlite)
    await expect(
      repositorioCompetencia.declararCompetencia(opened.db, documentoFisicoId, 0, { ano: 2026, mes: MES_QUE_ATIVA_FALHA })
    ).rejects.toThrow(/falha simulada na reavaliacao/)

    // Depois da falha: competencia_declarada permanece no valor anterior (nunca declarada).
    expect(await consultarCompetenciaDocumento(opened.db, documentoFisicoId)).toBeNull()
    // Histórico novo NÃO existe.
    const historicoDepois = await opened.db
      .selectFrom('competencia_declarada_historico')
      .select('id')
      .where('documento_fisico_id', '=', documentoFisicoId)
      .execute()
    expect(historicoDepois).toHaveLength(0)
    // entidade_definitiva permanece no período anterior (sem competência — "sempre presente").
    const resumoDepois = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const resumoJaneiro = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 1 })
    const ativosDepois = resumoDepois.fontes.find((f) => f.origem === 'Ativos')!
    const ativosJaneiro = resumoJaneiro.fontes.find((f) => f.origem === 'Ativos')!
    expect(ativosDepois.quantidadePosicoes).toBe(ativosJaneiro.quantidadePosicoes) // ainda "sempre presente"
    expect(ativosDepois.quantidadePosicoes).toBe(ativosAntes.quantidadePosicoes)
  })

  it('correção (versão já existente) com falha SQL real na reavaliação: competência permanece no valor ANTERIOR, nunca no novo', async () => {
    const bytes = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytes)
    await promoverItensElegiveis(opened.db)
    const documentoFisicoId = identificarDocumentoFisico(bytes).id

    const primeira = await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })
    expect(primeira).toEqual({ sucesso: true, versao: 1 })

    instalarGatilhoFalhaReavaliacao(opened.sqlite)
    await expect(
      repositorioCompetencia.declararCompetencia(opened.db, documentoFisicoId, 1, { ano: 2026, mes: MES_QUE_ATIVA_FALHA })
    ).rejects.toThrow(/falha simulada na reavaliacao/)

    // Competência permanece EXATAMENTE no valor anterior (Março, versão 1) — nunca o mês-gatilho, nunca uma versão nova.
    const atual = await consultarCompetenciaDocumento(opened.db, documentoFisicoId)
    expect(atual).toEqual({ periodo: { ano: 2026, mes: 3 }, versao: 1 })
    const historico = await opened.db
      .selectFrom('competencia_declarada_historico')
      .select(['ano_novo', 'mes_novo'])
      .where('documento_fisico_id', '=', documentoFisicoId)
      .execute()
    expect(historico).toHaveLength(1) // só a declaração original — a tentativa de correção nunca gerou linha.
    expect(historico[0]).toEqual({ ano_novo: 2026, mes_novo: 3 })
    // entidade_definitiva continua refletindo Março, nunca o mês-gatilho.
    const resumoMarco = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const resumoGatilho = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: MES_QUE_ATIVA_FALHA })
    expect(resumoMarco.fontes.find((f) => f.origem === 'Ativos')!.temCobertura).toBe(true)
    expect(resumoGatilho.fontes.find((f) => f.origem === 'Ativos')!.temCobertura).toBe(false)
  })
})

describe('Concorrência — lost update entre duas correções do MESMO documento', () => {
  it('duas chamadas disparadas concorrentemente (Promise.all): no máximo uma altera o valor; competencia_declarada e entidade_definitiva terminam CONSISTENTES entre si', async () => {
    const bytes = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytes)
    await promoverItensElegiveis(opened.db)
    const documentoFisicoId = identificarDocumentoFisico(bytes).id

    // Ambas competem pela MESMA versaoEsperada=0 — só uma pode vencer (concorrência otimista).
    // better-sqlite3 é síncrono e este processo é single-thread: `Promise.all` aqui não produz
    // interleaving de I/O real (não há duas conexões nem duas threads), mas CADA chamada faz duas
    // leituras+escritas via `await` — se a atomicidade não fosse real (P0 original), seria POSSÍVEL
    // uma das duas commitar competencia_declarada e a outra "vencer" na reavaliação por último,
    // produzindo o par inconsistente que a auditoria pediu para nunca acontecer. Com a transação
    // única, cada chamada a `db.transaction().execute()` serializa contra a outra no nível do
    // SQLite (mesma conexão, mesma fila) — testamos aqui exatamente essa propriedade observável,
    // documentando a limitação real da infraestrutura (processo único, sem duas conexões reais).
    const [a, b] = await Promise.all([
      declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } }),
      declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 4 } })
    ])

    const resultados = [a, b]
    const sucessos = resultados.filter((r) => r.sucesso)
    const conflitos = resultados.filter((r) => !r.sucesso)
    // Exatamente uma vence, a outra recebe conflito — nunca as duas aplicadas, nunca as duas perdidas.
    expect(sucessos).toHaveLength(1)
    expect(conflitos).toHaveLength(1)
    expect(conflitos[0]).toEqual({ sucesso: false, motivo: 'conflito_versao' })

    const vencedora = sucessos[0]! as { sucesso: true; versao: number }
    const atual = await consultarCompetenciaDocumento(opened.db, documentoFisicoId)
    expect(atual!.versao).toBe(vencedora.versao)

    // A propriedade central pedida pela auditoria: entidade_definitiva reflete EXATAMENTE o mesmo
    // mês que competencia_declarada — nunca "declarada=Abril, entidade=Março" ou o inverso.
    const resumoDoValorAtual = await obterResumoCarteiraMensal(opened.db, atual!.periodo)
    expect(resumoDoValorAtual.fontes.find((f) => f.origem === 'Ativos')!.temCobertura).toBe(true)
    const mesPerdedor = atual!.periodo.mes === 3 ? 4 : 3
    const resumoDoValorPerdedor = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: mesPerdedor })
    expect(resumoDoValorPerdedor.fontes.find((f) => f.origem === 'Ativos')!.temCobertura).toBe(false)

    // Histórico corresponde exatamente ao que foi commitado — uma linha, para o valor vencedor.
    const historico = await opened.db
      .selectFrom('competencia_declarada_historico')
      .select(['ano_novo', 'mes_novo'])
      .where('documento_fisico_id', '=', documentoFisicoId)
      .execute()
    expect(historico).toHaveLength(1)
    expect(historico[0]).toEqual({ ano_novo: atual!.periodo.ano, mes_novo: atual!.periodo.mes })
  })
})

describe('Elegibilidade: só documentos com capacidade sem competência interna podem receber declaração', () => {
  it('documento elegível (Ativos): declaração aceita', async () => {
    const bytes = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytes)
    const documentoFisicoId = identificarDocumentoFisico(bytes).id
    const resultado = await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })
    expect(resultado).toEqual({ sucesso: true, versao: 1 })
  })

  it('documento elegível (BTG Ações/Renda Fixa): declaração aceita', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirReceita: false
    })
    await criarProcessadorComPersistencia(opened.db)(bytes)
    const documentoFisicoId = identificarDocumentoFisico(bytes).id
    const resultado = await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })
    expect(resultado).toEqual({ sucesso: true, versao: 1 })
  })

  it('documento SOMENTE XP: declaração rejeitada — "documento_nao_elegivel"', async () => {
    const payloadProposta = {
      dataPosicao: '2026-03-31',
      numeroConta: '11491417',
      titularObservado: 'Eduardo',
      classeAtivo: 'Alternativos',
      nomeAtivo: 'Fundo Teste XP',
      valorPosicao: 1000,
      percentualAlocacao: 10,
      rentabilidadeLiquida: 0,
      rentabilidadeBruta: 0,
      valorAplicado: 900,
      valorLiquido: 1000
    }
    const { persistirCapacidade } = await import('../../app/persistence/repositorio-processamento.js')
    const documentoFisicoId = 'doc-xp-nao-elegivel'
    await persistirCapacidade(opened.db, documentoFisicoId, 'xp-posicao', 'posicao', [
      { tipo: 'posicao-xp-extraido', provenancia: {}, payload: payloadProposta, proposta: { tipo: 'posicao-xp', payload: payloadProposta } }
    ])

    const resultado = await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })
    expect(resultado).toEqual({ sucesso: false, motivo: 'documento_nao_elegivel' })
    expect(await consultarCompetenciaDocumento(opened.db, documentoFisicoId)).toBeNull()
  })

  it('documento SOMENTE Banco A (extrato): declaração rejeitada — "documento_nao_elegivel", nenhuma linha de histórico criada', async () => {
    const { construirBancoASintetico, LINHA_SALDO_ANTERIOR } = await import('../unit/ingestion/banco-a/fixtures.js')
    const linha = ['02/03/2026', 'PIX ENVIADO TERCEIRO', '', '1', '-100,00', 'Saída'] as const
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, linha])
    await criarProcessadorComPersistencia(opened.db)(bytes)
    const documentoFisicoId = identificarDocumentoFisico(bytes).id

    const resultado = await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })
    expect(resultado).toEqual({ sucesso: false, motivo: 'documento_nao_elegivel' })
    const historico = await opened.db.selectFrom('competencia_declarada_historico').select('id').where('documento_fisico_id', '=', documentoFisicoId).execute()
    expect(historico).toHaveLength(0)
  })

  it('fallback de leitura (promoção) nunca usa competência declarada para item de tipo não elegível, mesmo que o documento físico tenha uma linha em competencia_declarada por algum outro meio', async () => {
    // Insere uma linha de competencia_declarada diretamente (bypassando a validação de elegibilidade
    // da escrita, para provar que a LEITURA também é protegida — defesa em profundidade, nunca só a
    // escrita).
    const documentoFisicoId = 'doc-xp-bypass'
    await opened.db
      .insertInto('documento_fisico')
      .values({ id: documentoFisicoId, criado_em: new Date().toISOString(), nome_arquivo_original: null })
      .execute()
    await opened.db
      .insertInto('competencia_declarada')
      .values({ documento_fisico_id: documentoFisicoId, ano: 2026, mes: 3, versao: 1, atualizado_em: new Date().toISOString() })
      .execute()

    const payloadProposta = {
      dataPosicao: '2026-05-31',
      numeroConta: '11491417',
      titularObservado: 'Eduardo',
      classeAtivo: 'Alternativos',
      nomeAtivo: 'Fundo Teste XP Bypass',
      valorPosicao: 1000,
      percentualAlocacao: 10,
      rentabilidadeLiquida: 0,
      rentabilidadeBruta: 0,
      valorAplicado: 900,
      valorLiquido: 1000
    }
    const { persistirCapacidade } = await import('../../app/persistence/repositorio-processamento.js')
    await persistirCapacidade(opened.db, documentoFisicoId, 'xp-posicao', 'posicao', [
      { tipo: 'posicao-xp-extraido', provenancia: {}, payload: payloadProposta, proposta: { tipo: 'posicao-xp', payload: payloadProposta } }
    ])
    await promoverItensElegiveis(opened.db)

    // Se o fallback ignorasse a elegibilidade, a posição XP (dataPosicao real = Maio) apareceria em
    // Março (a competência "vazada"). Ela precisa continuar SÓ em Maio — a data interna real da XP
    // nunca é sobrescrita por uma competência declarada de outro mecanismo.
    const resumoMarco = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const resumoMaio = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 5 })
    expect(resumoMarco.fontes.find((f) => f.origem === 'XP')!.temCobertura).toBe(false)
    expect(resumoMaio.fontes.find((f) => f.origem === 'XP')!.temCobertura).toBe(true)
  })
})

describe('Precedência temporal — evidência interna > competência declarada > NULL', () => {
  it('BTG Fundos (data-base real) NUNCA é sobrescrito por competência declarada para o resto do mesmo documento BTG', async () => {
    const linhaFundo = {
      nomeAtivo: 'FUNDO TESTE - Classe CNPJ: 00.000.000/0001-00',
      dataReferencia: new Date(Date.UTC(2026, 2, 30)),
      saldoLiquidoAnterior: 1000,
      quantidadeCotas: 100,
      cotacaoAtual: 10.5,
      saldoBruto: 1050,
      provisaoIr: '-' as const,
      provisaoIof: '-' as const,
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
    await promoverItensElegiveis(opened.db)
    const documentoFisicoId = identificarDocumentoFisico(bytes).id

    // Declara competência de Janeiro para o documento inteiro — Fundos tem data-base real de Março.
    await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 1 } })

    const resumoJaneiro = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 1 })
    const resumoMarco = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    // Ações (sem competência interna, agora declarada Janeiro): só em Janeiro — deixa de ser "sempre
    // presente" assim que ganha um período declarado, mesmo comportamento de qualquer posição datada.
    expect(resumoJaneiro.fontes.find((f) => f.origem === 'BTG')!.quantidadePosicoes).toBe(1) // só Ações
    // Fundos (data-base real de Março) é a prova da precedência: pertence ao mesmo documento físico
    // que acabou de receber competência declarada de Janeiro, mas seu período NUNCA muda — continua
    // só em Março, nunca "puxado" para a competência declarada do resto do documento.
    expect(resumoMarco.fontes.find((f) => f.origem === 'BTG')!.quantidadePosicoes).toBe(1) // só Fundos
    expect(resumoJaneiro.fontes.find((f) => f.origem === 'BTG')!.composicaoPorAtivo.some((a) => a.ativo.includes('FUNDO'))).toBe(false)
    expect(resumoMarco.fontes.find((f) => f.origem === 'BTG')!.composicaoPorAtivo.some((a) => a.ativo.includes('FUNDO'))).toBe(true)
  })
})

describe('Correção Mar→Abr — atomicidade completa, sem residual', () => {
  it('Mar→Abr resulta atomicamente em competencia_declarada=Abr, entidade_definitiva=Abr, e ZERO residual em Março', async () => {
    const bytes = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytes)
    await promoverItensElegiveis(opened.db)
    const documentoFisicoId = identificarDocumentoFisico(bytes).id

    await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })
    const correcao = await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 1, periodo: { ano: 2026, mes: 4 } })
    expect(correcao).toEqual({ sucesso: true, versao: 2 })

    expect(await consultarCompetenciaDocumento(opened.db, documentoFisicoId)).toEqual({ periodo: { ano: 2026, mes: 4 }, versao: 2 })
    const resumoMarco = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const resumoAbril = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 4 })
    expect(resumoMarco.fontes.find((f) => f.origem === 'Ativos')!.quantidadePosicoes).toBe(0) // zero residual
    expect(resumoAbril.fontes.find((f) => f.origem === 'Ativos')!.quantidadePosicoes).toBeGreaterThan(0)
  })
})

describe('Idempotência — repetir o mesmo valor', () => {
  it('repetir Abril quando já é Abril: sem histórico novo, sem incremento de versão, entidade permanece sincronizada', async () => {
    const bytes = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytes)
    await promoverItensElegiveis(opened.db)
    const documentoFisicoId = identificarDocumentoFisico(bytes).id

    await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 4 } })
    const repeticao = await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 1, periodo: { ano: 2026, mes: 4 } })
    expect(repeticao).toEqual({ sucesso: true, versao: 1 }) // versão NUNCA incrementa em repetição

    const historico = await opened.db.selectFrom('competencia_declarada_historico').select('id').where('documento_fisico_id', '=', documentoFisicoId).execute()
    expect(historico).toHaveLength(1) // só a declaração original — repetir nunca gera segunda linha

    const resumoAbril = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 4 })
    expect(resumoAbril.fontes.find((f) => f.origem === 'Ativos')!.temCobertura).toBe(true)
  })

  it('autorreparo: reavaliação roda mesmo em declaração idempotente (repara drift legado, decisão explícita da auditoria)', async () => {
    const bytes = construirAtivosSintetico()
    await criarProcessadorComPersistencia(opened.db)(bytes)
    await promoverItensElegiveis(opened.db)
    const documentoFisicoId = identificarDocumentoFisico(bytes).id

    // Simula EXATAMENTE o estado que o bug pré-correção podia produzir: `competencia_declarada` já
    // diz Abril (versão 1) — como se a declaração tivesse sido feita e commitada — mas
    // `entidade_definitiva` ficou presa em Março (como se a reavaliação daquela declaração tivesse
    // falhado silenciosamente, sem o fix de atomicidade). Escrita direta por SQL, nunca passando por
    // `declararCompetencia`, para reproduzir o estado inconsistente sem depender do próprio mecanismo
    // que está sendo testado.
    const agora = new Date().toISOString()
    await opened.db
      .insertInto('competencia_declarada')
      .values({ documento_fisico_id: documentoFisicoId, ano: 2026, mes: 4, versao: 1, atualizado_em: agora })
      .execute()
    await opened.db
      .updateTable('entidade_definitiva')
      .set({ periodo_ano: 2026, periodo_mes: 3 })
      .where('id', 'in', (eb) =>
        eb
          .selectFrom('entidade_definitiva as ed2')
          .innerJoin('item_proposto as ip', 'ip.id', 'ed2.item_proposto_id')
          .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
          .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
          .select('ed2.id')
          .where('dp.documento_fisico_id', '=', documentoFisicoId)
      )
      .execute()

    // Drift confirmado: entidade aparece em Março (valor antigo/stale), não em Abril (valor
    // oficialmente declarado) — exatamente o par inconsistente que a auditoria pediu para nunca
    // acontecer, agora reproduzido deliberadamente para provar o autorreparo.
    const resumoMarcoComDrift = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const resumoAbrilComDrift = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 4 })
    expect(resumoMarcoComDrift.fontes.find((f) => f.origem === 'Ativos')!.temCobertura).toBe(true) // stale
    expect(resumoAbrilComDrift.fontes.find((f) => f.origem === 'Ativos')!.temCobertura).toBe(false) // deveria ser true

    // Repetir a MESMA declaração já vigente (Abril, versão 1 → idempotente do ponto de vista do
    // valor) ainda assim reavalia — decisão explícita da auditoria (item E) — e repara o drift.
    const repeticao = await repositorioCompetencia.declararCompetencia(opened.db, documentoFisicoId, 1, { ano: 2026, mes: 4 })
    expect(repeticao).toEqual({ sucesso: true, versao: 1, alterado: false })

    const resumoMarcoReparado = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    const resumoAbrilReparado = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 4 })
    expect(resumoMarcoReparado.fontes.find((f) => f.origem === 'Ativos')!.temCobertura).toBe(false)
    expect(resumoAbrilReparado.fontes.find((f) => f.origem === 'Ativos')!.temCobertura).toBe(true)
  })
})
