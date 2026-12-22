import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import BetterSqlite3 from 'better-sqlite3'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarCacheLeituras, geracaoSqlite } from '../../app/main/cache-leituras.js'
import { CANAIS_EM_CACHE, resultadoCompleto } from '../../app/main/canais-leitura.js'
import { IPC_CHANNELS } from '../../app/application/ipc-contract.js'
import { resolverRegimeDeLeitura } from '../../app/application/regime-de-leitura.js'
import { listarMesesFinanceiroDisponiveis } from '../../app/application/financeiro-mensal.js'
import { avaliarIndeterminacaoC6 } from '../../app/application/regime-leitura-santander.js'
import { obterFinanceiroMensalSeguro, obterResumoHomeSeguro } from '../../app/application/leitura-segura.js'
import { consultarMovimentacoes } from '../../app/application/consultas.js'
import { obterDespesasPorDia, obterFluxoDoDinheiro } from '../../app/application/leituras-visuais-mensais.js'
import { obterNaturezasPagamento } from '../../app/application/natureza-pagamento.js'
import { obterCreditosFaturaAmbiguos } from '../../app/application/creditos-fatura-ambiguos.js'
import { listarMesesPatrimonioDisponiveis, obterResumoCarteiraMensal } from '../../app/application/resumo-carteira.js'
import { obterEvolucaoPatrimonial } from '../../app/application/evolucao-patrimonial.js'
import { obterAtivosSemClassificacao } from '../../app/application/ativos-sem-classificacao.js'
import { listarDocumentosComCompetenciaPendente } from '../../app/application/competencia.js'
import { listarDivergenciasAtivos, obterAtivosSemTitular } from '../../app/application/identificacao-automatica-ativos.js'
import { confirmarItemEReavaliar } from '../../app/application/confirmar-item.js'
import { obterResumoPendencias } from '../../app/application/avaliar-pendencias.js'
import { adiarPendencia, resumoPendenciasAdiadas } from '../../app/application/pendencias-adiadas.js'
import { obterPendenciasVigenciaSantander } from '../../app/application/vigencia-santander-pendencias.js'
import { obterPendenciasVigenciaBtg } from '../../app/application/vigencia-btg-pendencias.js'
import { obterPendenciasFaturasItau } from '../../app/application/faturas-itau-pendencias.js'
import { obterPendenciasFaturaC6 } from '../../app/application/fatura-c6-pendencias.js'
import { obterResumoEscopoFaturas } from '../../app/application/escopo-faturas.js'
import { obterRendasRecebidasMensal } from '../../app/application/rendas-recebidas.js'
import { obterPendenciasQualificacaoRenda } from '../../app/application/renda-pendente-qualificacao.js'
import { pendenciasRevisaoSantanderIpc } from '../../app/application/revisao-santander-ipc.js'
import { obterRevisaoFluxosConta } from '../../app/application/revisao-fluxos-conta.js'
import { obterRevisaoLote } from '../../app/application/revisao-lote-classificacao.js'
import { obterConciliacaoCartao } from '../../app/application/conciliacao-pagamento-fatura.js'
import { cartoesNovosSantanderIpc } from '../../app/application/cartao-novo-santander.js'
import { dispensarDocumentoRecusado, listarDocumentosRecusados, registrarDesfechoImportacao } from '../../app/application/documento-recusado.js'
import { obterExtratosSobrepostos } from '../../app/application/extratos-sobrepostos.js'
import { obterVersoesDocumento } from '../../app/application/versoes-documento.js'
import { listarDocumentosOrganizados } from '../../app/application/documentos-historico.js'
import { cadastrarMovimentacaoManualIpc } from '../../app/application/movimentacao-manual-ipc.js'
import { cadastrarReceitaManualIpc } from '../../app/application/receita-manual-ipc.js'
import { corrigirClassificacaoIpc } from '../../app/application/classificacao.js'
import { renomearCategoriaGestaoIpc } from '../../app/application/categorias-editaveis.js'
import { excluirDocumentoIpc, reverterExclusaoIpc } from '../../app/application/exclusao-documento.js'
import { obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { buscarItensPropostosNaoConfirmados } from '../../app/persistence/repositorio-decisao.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * Frescor do cache de leituras, com o SQLite real e as MESMAS funções de aplicação que os handlers IPC chamam. Depois de cada escrita real, toda
 * leitura em cache tem de ser igual à leitura direta. Também prova que reabrir/substituir o banco, bloquear o acesso e gravar por outra conexão invalidam.
 * 100% sintético.
 */
let pasta: string
let opened: OpenedDatabase
let conexao = 0
let bloqueado = false

beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-cache-frescor-'))
  opened = openDatabase(path.join(pasta, 'aureon.db'))
  conexao += 1
  bloqueado = false
})
/** O `destroy` do Kysely só fecha a conexão se alguma consulta passou por ele: fecha o SQLite também. */
async function fechar(): Promise<void> {
  await closeDatabase(opened)
  if (opened.sqlite.open) opened.sqlite.close()
}
afterEach(async () => {
  await fechar()
  rmSync(pasta, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

const criarCache = () => criarCacheLeituras({ geracao: () => geracaoSqlite(opened.sqlite, `${conexao}|${opened.path}|${bloqueado}`) })

const MES = { ano: 2026, mes: 3 }
type Leitura = { canal: string; argumentos: unknown[]; ler: () => Promise<unknown> }
function leituras(): Leitura[] {
  const db = opened.db
  const regime = () => resolverRegimeDeLeitura(db, { modoTeste: true, env: {} })
  const l = (nome: keyof typeof IPC_CHANNELS, ler: () => unknown, argumentos: unknown[] = []): Leitura => ({ canal: IPC_CHANNELS[nome] as string, argumentos, ler: async () => await ler() })
  return [
    l('financeiroResumoMensal', async () => obterFinanceiroMensalSeguro(db, MES, await regime()), [MES]),
    l('financeiroMesesDisponiveis', async () => ({ periodos: await listarMesesFinanceiroDisponiveis(db, await regime()), c6MesesIndeterminados: await avaliarIndeterminacaoC6(db) })),
    l('financeiroDespesasPorDia', async () => obterDespesasPorDia(db, MES, await regime()), [MES]),
    l('financeiroFluxoDoDinheiro', async () => obterFluxoDoDinheiro(db, MES, await regime()), [MES]),
    l('financeiroNaturezasPagamento', () => obterNaturezasPagamento(db)),
    l('financeiroCreditosFaturaAmbiguos', async () => obterCreditosFaturaAmbiguos(db, await regime())),
    l('homeResumo', async () => obterResumoHomeSeguro(db, await regime())),
    l('movimentacoesListar', async () => consultarMovimentacoes(db, undefined, await regime())),
    l('patrimonioMesesDisponiveis', () => listarMesesPatrimonioDisponiveis(db)),
    l('patrimonioResumoCarteiraMensal', () => obterResumoCarteiraMensal(db, MES), [MES]),
    l('patrimonioEvolucao', () => obterEvolucaoPatrimonial(db, { titular: null })),
    l('patrimonioListarAtivosSemClassificacao', () => obterAtivosSemClassificacao(db)),
    l('patrimonioDocumentosComCompetenciaPendente', () => listarDocumentosComCompetenciaPendente(db)),
    l('patrimonioAtivosDivergentes', () => listarDivergenciasAtivos(db)),
    l('patrimonioAtivosSemTitular', () => obterAtivosSemTitular(db)),
    l('pendenciasResumo', () => obterResumoPendencias(db)),
    l('pendenciasAdiadasResumo', async () => resumoPendenciasAdiadas(db, await regime())),
    l('vigenciaSantanderPendencias', async () => { const r = await regime(); return obterPendenciasVigenciaSantander(db, r.filtroVigenciaSantander === true, r.santanderIndeterminado === true) }),
    l('vigenciaBtgPendencias', () => obterPendenciasVigenciaBtg(db)),
    l('faturasItauPendencias', async () => { const r = await regime(); return obterPendenciasFaturasItau(db, r.filtroVigenciaItau === true, r.itauIndeterminado === true) }),
    l('faturaC6Pendencias', () => obterPendenciasFaturaC6(db)),
    l('faturasEscopoResumo', async () => obterResumoEscopoFaturas(db, (await regime()).filtroVigenciaItau === true)),
    l('rendasRecebidasMensal', () => obterRendasRecebidasMensal(db, MES), [MES]),
    l('rendasRecebidasPendenciasQualificacao', () => obterPendenciasQualificacaoRenda(db)),
    l('revisaoSantanderPendentes', () => pendenciasRevisaoSantanderIpc(db)),
    l('fluxosContaRevisao', () => obterRevisaoFluxosConta(db, {} as Parameters<typeof obterRevisaoFluxosConta>[1])),
    l('revisaoLoteObter', async () => obterRevisaoLote(db, await regime())),
    l('conciliacaoCartaoObter', async () => obterConciliacaoCartao(db, await regime())),
    l('cartoesNovosSantanderListar', () => cartoesNovosSantanderIpc(db)),
    l('documentosRecusados', () => listarDocumentosRecusados(db)),
    l('documentosExtratosSobrepostos', () => obterExtratosSobrepostos(db)),
    l('documentosVersoes', () => obterVersoesDocumento(db)),
    l('documentosListarOrganizados', () => listarDocumentosOrganizados(db))
  ]
}

/** Toda leitura em cache == leitura direta feita agora. Devolve quantas ficaram guardadas. */
async function conferir(cache: ReturnType<typeof criarCache>, momento: string): Promise<void> {
  for (const l of leituras()) {
    const pelaCache = await cache.ler({ canal: l.canal, argumentos: l.argumentos, ler: l.ler, aceitar: (r) => resultadoCompleto(l.canal, r) })
    const direta = await l.ler()
    expect(pelaCache, `${momento}: ${l.canal}`).toEqual(direta)
  }
}

let seq = 0
/** Importa e confirma um extrato Banco A sintético pelo mesmo caminho do aplicativo. */
async function importarSintetico(descricao: string, valor = '-42,10'): Promise<number> {
  seq += 1
  const dia = String((seq % 27) + 1).padStart(2, '0')
  const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, [`${dia}/03/2026`, descricao, 'Estabelecimento Teste', String(5000 + seq), valor, valor.startsWith('-') ? 'Saída' : 'Entrada'] as const])
  await criarProcessadorComPersistencia(opened.db)(bytes)
  const [item] = await buscarItensPropostosNaoConfirmados(opened.db)
  const r = await confirmarItemEReavaliar(opened.db, { itemPropostoId: item!.itemPropostoId })
  if (!r.confirmado) throw new Error('setup: item não confirmado')
  return (await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', item!.itemPropostoId).executeTakeFirstOrThrow()).id
}

/** Fatura C6 gravada direto nas tabelas (mesmo recurso de outros testes de integração): documento excluível, com um lançamento definitivo. */
function inserirFaturaC6(doc: string): void {
  const agora = '2026-03-01T00:00:00.000Z'
  opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run(doc, agora, `${doc}.pdf`)
  const proc = Number(opened.sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'c6-fatura', 'transacoes', 1, ?)").run(doc, agora).lastInsertRowid)
  const reg = Number(opened.sqlite.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'c6-fatura-corrente', 0, '{}', '{}', ?)").run(proc, agora).lastInsertRowid)
  const item = Number(opened.sqlite.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'lancamento-fatura-c6', '{}', ?)").run(reg, agora).lastInsertRowid)
  const payload = JSON.stringify({ data: '2026-03-02', descricao: 'COMPRA SINTETICA CARTAO', categoriaEmissor: null, parcela: {}, sinalValor: 'Positivo', internacional: false, valorDolares: 0 })
  opened.sqlite.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'transacao', 5000, ?, ?, 2026, 3)").run(item, payload, agora)
}

describe('frescor do cache de leituras', () => {
  it('a lista de leituras do teste cobre todos os canais em cache', () => {
    expect(new Set(leituras().map((l) => l.canal))).toEqual(new Set(CANAIS_EM_CACHE))
  })

  it('nenhuma leitura em cache grava no banco (fora a limpeza de adiamento já resolvido, que é idempotente)', async () => {
    await importarSintetico('COMPRA SINTETICA ALFA')
    await importarSintetico('CREDITO SINTETICO BETA', '100,00')
    for (const l of leituras()) await l.ler()
    for (const l of leituras()) {
      const antes = opened.sqlite.prepare('SELECT total_changes()').pluck().get()
      await l.ler()
      expect(opened.sqlite.prepare('SELECT total_changes()').pluck().get(), l.canal).toBe(antes)
    }
  })

  it('depois de cada escrita real, toda leitura em cache é igual à leitura direta', async () => {
    const cache = criarCache()
    await conferir(cache, 'banco vazio')

    const id = await importarSintetico('COMPRA SINTETICA GAMA')
    await conferir(cache, 'importação e confirmação')
    expect(cache.tamanho()).toBeGreaterThan(20) // a comparação acima não é vazia: há leituras realmente guardadas

    const atual = await obterClassificacao(opened.db, id)
    const correcao = await corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: id, versaoEsperada: atual.versao, categoria: { acao: 'definir', valor: 'Lazer' }, subcategoria: { acao: 'definir', valor: 'Viagens' } })
    expect(correcao).toMatchObject({ sucesso: true, alterado: true })
    await conferir(cache, 'classificação manual')

    const aplicadaEm = async () => (await consultarMovimentacoes(opened.db, undefined, await resolverRegimeDeLeitura(opened.db, { modoTeste: true, env: {} }))).find((m) => m.id === id)?.categoria
    expect(await aplicadaEm()).toBe('Lazer')
    const renomeada = await renomearCategoriaGestaoIpc(opened.db, { dominio: 'despesas', de: { categoria: 'Lazer', subcategoria: 'Viagens' }, para: { categoria: 'Lazer Sintético', subcategoria: 'Viagens' } } as unknown as Parameters<typeof renomearCategoriaGestaoIpc>[1])
    expect(renomeada).toMatchObject({ ok: true })
    await conferir(cache, 'renomear categoria')

    await cadastrarMovimentacaoManualIpc(opened.db, { chave: 'mm-frescor-1', descricao: 'Movimento manual sintético', valor: '10,00', sentido: 'saida', data: '2026-03-05' } as Parameters<typeof cadastrarMovimentacaoManualIpc>[1])
    await conferir(cache, 'movimentação manual')

    await cadastrarReceitaManualIpc(opened.db, { chave: 'rm-frescor-1', descricao: 'Receita manual sintética', valor: '20,00', data: '2026-03-06', categoria: 'Receitas', subcategoria: 'Outras' } as Parameters<typeof cadastrarReceitaManualIpc>[1])
    await conferir(cache, 'receita manual')

    await adiarPendencia(opened.db, 'lote', 'grupo-inexistente')
    await conferir(cache, 'adiamento (a leitura limpa o que não existe)')

    // só faturas podem ser excluídas pelo produto
    inserirFaturaC6('doc-c6-frescor')
    await conferir(cache, 'fatura gravada')
    const doc = { id: 'doc-c6-frescor' }
    const exec = await excluirDocumentoIpc(opened.db, { documentoFisicoId: doc.id, modo: 'reimportar', confirmar: true, chaveSolicitacao: 'ex-frescor-1' } as unknown as Parameters<typeof excluirDocumentoIpc>[1])
    expect(exec.resultado).toMatchObject({ resultado: 'excluida' })
    await conferir(cache, 'exclusão de documento')

    if (exec.resultado.resultado === 'excluida') await reverterExclusaoIpc(opened.db, exec.resultado.exclusaoId)
    await conferir(cache, 'reversão da exclusão')
  })

  it('decisão de fatura C6 e outras gravações diretas na tabela invalidam (a geração vem do próprio SQLite)', async () => {
    const cache = criarCache()
    await importarSintetico('COMPRA SINTETICA DELTA')
    await conferir(cache, 'antes')
    opened.sqlite.prepare("UPDATE entidade_definitiva SET valor_principal_centavos = -999 WHERE tipo = 'transacao'").run()
    await conferir(cache, 'UPDATE direto')
    opened.sqlite.prepare("DELETE FROM classificacao_financeira").run()
    await conferir(cache, 'DELETE sem filtro')
  })

  it('escrita por OUTRA conexão no mesmo arquivo (data_version) invalida', async () => {
    const cache = criarCache()
    await importarSintetico('COMPRA SINTETICA EPSILON')
    await conferir(cache, 'antes')
    const outra = new BetterSqlite3(opened.path)
    outra.prepare("UPDATE entidade_definitiva SET valor_principal_centavos = -123456 WHERE tipo = 'transacao'").run()
    outra.close()
    await conferir(cache, 'escrita externa')
  })

  it('fechar e SUBSTITUIR o banco (restauração) ou trocar de perfil: nada do banco anterior é devolvido', async () => {
    const cache = criarCache()
    await importarSintetico('COMPRA SINTETICA ZETA')
    const ler = () => cache.ler({ canal: IPC_CHANNELS.movimentacoesListar as string, argumentos: [], ler: async () => await consultarMovimentacoes(opened.db, undefined, await resolverRegimeDeLeitura(opened.db, { modoTeste: true, env: {} })) })
    expect((await ler() as unknown[]).length).toBe(1)
    await fechar()
    await expect(ler()).rejects.toThrow() // fechado no meio da troca: nem o guardado é servido
    rmSync(opened.path, { force: true })
    opened = openDatabase(opened.path) // mesmo caminho, outro conteúdo (como depois de restaurar um backup ou começar um perfil novo)
    conexao += 1
    expect((await ler() as unknown[]).length).toBe(0)
  })

  // Mesma instância de cache, mesmo processo, TODOS os canais — nada do banco anterior sobrevive a uma restauração ou a uma troca de perfil.
  it('trocar o banco com o cache cheio (perfil novo e depois restauração): todos os canais passam a refletir o banco atual na hora', async () => {
    const cache = criarCache()
    await importarSintetico('COMPRA SINTETICA ETA')
    await importarSintetico('CREDITO SINTETICO TETA', '100,00')
    await conferir(cache, 'perfil com dados')
    expect(cache.tamanho()).toBeGreaterThan(20)
    const movimentos = async () => (await consultarMovimentacoes(opened.db, undefined, await resolverRegimeDeLeitura(opened.db, { modoTeste: true, env: {} }))).length

    const copia = path.join(pasta, 'copia-como-backup.db')
    await fechar()
    copyFileSync(opened.path, copia)
    rmSync(opened.path, { force: true })
    opened = openDatabase(opened.path) // perfil novo e vazio no mesmo caminho
    conexao += 1
    await conferir(cache, 'troca de perfil')
    expect(await movimentos()).toBe(0)

    await fechar()
    copyFileSync(copia, opened.path) // restauração
    opened = openDatabase(opened.path)
    conexao += 1
    await conferir(cache, 'restauração')
    expect(await movimentos()).toBe(2)
  })

  it('resolver pendência de documento recusado (importar ou dispensar) aparece na leitura seguinte', async () => {
    const cache = criarCache()
    const recusa = { reconhecido: false as const, mensagem: 'recusa sintetica' }
    await registrarDesfechoImportacao(opened.db, { documentoFisicoId: 'a'.repeat(64), nomeArquivo: 'a.pdf', resultado: recusa })
    await registrarDesfechoImportacao(opened.db, { documentoFisicoId: 'b'.repeat(64), nomeArquivo: 'b.pdf', resultado: recusa })
    await conferir(cache, 'duas recusas')
    const abertas = () => cache.ler({ canal: IPC_CHANNELS.documentosRecusados as string, argumentos: [], ler: () => listarDocumentosRecusados(opened.db) })
    const duas = await abertas()
    expect(duas).toHaveLength(2)
    await dispensarDocumentoRecusado(opened.db, duas[0]!.id)
    await conferir(cache, 'aviso dispensado')
    expect(await abertas()).toHaveLength(1)
    await registrarDesfechoImportacao(opened.db, { documentoFisicoId: duas[1]!.nomeArquivo === 'a.pdf' ? 'a'.repeat(64) : 'b'.repeat(64), resultado: { reconhecido: true, modelo: 'capacidade-unica', origem: 'cartao', formato: 'sintetico', movimentacoesPreparadas: 1, reaproveitado: false } })
    await conferir(cache, 'recusa resolvida ao importar')
    expect(await abertas()).toHaveLength(0)
  })

  it('bloqueio do acesso (PIN) muda a geração: o guardado antes não é devolvido depois', async () => {
    const cache = criarCache()
    let vez = 0
    const ler = () => cache.ler({ canal: 'x', argumentos: [], ler: async () => ++vez })
    expect(await ler()).toBe(1)
    expect(await ler()).toBe(1)
    bloqueado = true
    expect(await ler()).toBe(2)
    bloqueado = false
    expect(await ler()).toBe(3)
  })
})
