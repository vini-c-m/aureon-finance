import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { confirmarItemEReavaliar } from '../../app/application/confirmar-item.js'
import { aplicarClassificacaoPorRegra } from '../../app/application/classificar-por-regra.js'
import { corrigirClassificacaoIpc } from '../../app/application/classificacao.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { listarSobreposicoesAbertas, resolverSobreposicao } from '../../app/persistence/repositorio-sobreposicao-extrato.js'
import { obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { instalarVersaoBase } from '../../app/persistence/repositorio-base-conhecimento.js'
import { obterNaturezaTransferenciaPropria, substituirPresuncoes, substituirTransferenciasEntreTitularesIdentificadas } from '../../app/persistence/repositorio-prova-transferencia.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { hashConteudoBase, montarBaseConhecimento } from '../../app/domain/base-conhecimento.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * (a) contrapartes de PIX/TED aprovadas por uma pessoa classificam por NOME EXATO e pelo sentido; (b) transferência entre contas do mesmo titular PRESUMIDA
 * (sem a outra perna) é neutralizada, distinta da COMPROVADA, sem duplicar valores e sem tocar decisão manual. Banco descartável, Banco A 100% sintético, nomes inventados.
 */
let tempDir: string
let opened: OpenedDatabase
let seq = 0

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-g1-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (e) {
      console.warn('[teste] não foi possível limpar ' + tempDir + ': ' + (e as Error).message)
    }
  }
})

const um = <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => opened.sqlite.prepare(sql).get(...p) as T
const linha = (descricao: string, detalhe: string, valor: string, dia: string, entrada = false) => [`${dia}/03/2026`, descricao, detalhe, String(900 + ++seq), valor, entrada ? 'Entrada' : 'Saída'] as const
const cf = (id: number) => um<{ categoria: string | null; subcategoria: string | null; tipo_economico: string | null; origem: string | null }>('SELECT * FROM classificacao_financeira WHERE entidade_definitiva_id = ?', id)
const definir = (valor: string) => ({ acao: 'definir' as const, valor })

async function instalarPacote(aprovadas: NonNullable<Parameters<typeof montarBaseConhecimento>[0]['despesas']['contrapartesAprovadas']>) {
  await importarTaxonomia(opened.db, [{ categoria: 'Grupo', subcategoria: 'Estacionamento' }, { categoria: 'Transferências Familiares', subcategoria: 'Exemplo' }])
  const { conteudo, resumo } = montarBaseConhecimento({
    despesas: {
      planoDeContas: [{ categoria: 'Grupo', subcategoria: 'Estacionamento' }, { categoria: 'Transferências Familiares', subcategoria: 'Exemplo' }],
      tabRegras: [], historico: [], regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [], contrapartesAprovadas: aprovadas
    },
    patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
  })
  await instalarVersaoBase(opened.db, { versao: 1, hashConteudo: hashConteudoBase(conteudo), conteudo, resumo })
}

/** Importa pelo caminho de PRODUÇÃO (classifica na promoção) e devolve os ids das transações na ordem das linhas. */
async function importar(linhas: ReadonlyArray<ReadonlyArray<string>>): Promise<number[]> {
  const antes = (um<{ m: number }>('SELECT COALESCE(MAX(id),0) m FROM entidade_definitiva').m)
  await criarProcessadorComPromocaoAutomatica(opened.db)(await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ...linhas]))
  return (opened.sqlite.prepare("SELECT id FROM entidade_definitiva WHERE tipo = 'transacao' AND id > ? ORDER BY id").all(antes) as Array<{ id: number }>).map((r) => r.id)
}

describe('G1 (a) — contrapartes aprovadas na classificação real', () => {
  it('classifica pelo nome exato e pelo sentido; nome parecido, sentido contrário e decisão manual ficam intactos', async () => {
    await instalarPacote([
      { nomes: ['fulano exemplo da silva'], sentido: 'saida', categoria: 'Grupo', subcategoria: 'Estacionamento' },
      { nomes: ['familiar exemplo de tal'], categoria: 'Transferências Familiares', subcategoria: 'Exemplo' }
    ])
    const ids = await importar([
      linha('PIX ENVIADO', 'FULANO EXEMPLO DA SILVA', '-10,00', '02'), // 0 aprovado (saída)
      linha('PIX ENVIADO', 'FULANO EXEMPLO DA SILVA NETO', '-11,00', '03'), // 1 nome que apenas começa igual: não casa
      linha('PIX RECEBIDO', 'FULANO EXEMPLO DA SILVA', '12,00', '04', true), // 2 regra só de saída: entrada fica pendente
      linha('PIX ENVIADO', 'FAMILIAR EXEMPLO DE TAL', '-13,00', '05'), // 3 aprovado nos dois sentidos (saída)
      linha('PIX RECEBIDO', 'FAMILIAR EXEMPLO DE TAL', '14,00', '06', true), // 4 aprovado nos dois sentidos (entrada)
      linha('PIX ENVIADO', 'OUTRA PESSOA QUALQUER', '-15,00', '07') // 5 ninguém aprovou
    ])
    expect(cf(ids[0]!)).toMatchObject({ categoria: 'Grupo', subcategoria: 'Estacionamento', origem: 'regra' })
    expect(cf(ids[1]!)?.categoria ?? null).toBeNull()
    expect(cf(ids[2]!)?.categoria ?? null).toBeNull()
    expect(cf(ids[3]!)).toMatchObject({ categoria: 'Transferências Familiares', subcategoria: 'Exemplo' })
    expect(cf(ids[4]!)).toMatchObject({ categoria: 'Transferências Familiares', subcategoria: 'Exemplo' }) // entrada de família: sentido bancário, sem presumir receita
    expect(cf(ids[5]!)?.categoria ?? null).toBeNull()

    // decisão manual explícita nunca é sobrescrita pela contraparte aprovada
    const atual = await obterClassificacao(opened.db, ids[0]!)
    await corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: ids[0]!, versaoEsperada: atual.versao, categoria: definir('Transferências Familiares'), subcategoria: definir('Exemplo') } as Parameters<typeof corrigirClassificacaoIpc>[1])
    expect((await aplicarClassificacaoPorRegra(opened.db, ids[0]!, { usarAprendidas: true, limparSemSuporte: true })).tipo).toBe('nao_aplicado')
    expect(cf(ids[0]!)).toMatchObject({ categoria: 'Transferências Familiares', origem: 'manual' })
  })

  it('o valor original e a descrição do lançamento não mudam; reimportar o mesmo documento não duplica', async () => {
    await instalarPacote([{ nomes: ['fulano exemplo da silva'], sentido: 'saida', categoria: 'Grupo', subcategoria: 'Estacionamento' }])
    const doc = [linha('PIX ENVIADO', 'FULANO EXEMPLO DA SILVA', '-10,00', '02')]
    const [id] = await importar(doc)
    const antes = um<{ valor: number }>('SELECT valor_principal_centavos valor FROM entidade_definitiva WHERE id = ?', id).valor
    await importar(doc)
    expect(antes).toBe(-1000)
    expect(um<{ n: number }>("SELECT COUNT(*) n FROM entidade_definitiva WHERE tipo = 'transacao'").n).toBe(1)
  })
})

async function importarSemClassificar(linhas: ReadonlyArray<ReadonlyArray<string>>): Promise<number[]> {
  const ids: number[] = []
  for (const l of linhas) {
    await criarProcessadorComPersistencia(opened.db)(await construirBancoASintetico([LINHA_SALDO_ANTERIOR, l]))
    // As duas pontas são contas diferentes no mesmo dia: desde D1 a segunda aguarda a pessoa confirmar que é outra conta.
    for (const p of await listarSobreposicoesAbertas(opened.db)) await resolverSobreposicao(opened.db, p.id, 'incluir', new Date().toISOString())
    const itens = await buscarItensPropostos(opened.db)
    const itemPropostoId = itens[itens.length - 1]!.itemPropostoId
    const r = await confirmarItemEReavaliar(opened.db, { itemPropostoId })
    if (!r.confirmado) throw new Error('setup: item não confirmado')
    ids.push((await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemPropostoId).executeTakeFirstOrThrow()).id)
  }
  return ids
}
const TITULAR = 'c'.repeat(64)
const reaplicar = (id: number) => aplicarClassificacaoPorRegra(opened.db, id, { usarAprendidas: true, limparSemSuporte: true })

describe('G1 (b) — transferência PRESUMIDA entre contas do mesmo titular', () => {
  it('presumida: neutraliza (TransferenciaInterna, sem categoria), fica fora de entradas/saídas e é distinguida da comprovada; o lançamento original é preservado', async () => {
    const [saida, entrada] = await importarSemClassificar([linha('PIX ENVIADO', 'TITULAR EXEMPLO', '-100,00', '02'), linha('PIX RECEBIDO', 'TITULAR EXEMPLO', '100,00', '02', true)])
    await substituirPresuncoes(opened.db, [{ entidadeId: saida!, titularContaId: TITULAR }])
    await reaplicar(saida!)
    expect(cf(saida!)).toMatchObject({ categoria: null, tipo_economico: 'TransferenciaInterna', origem: 'regra' })
    expect(await obterNaturezaTransferenciaPropria(opened.db, saida!)).toBe('presumida')
    const movimentos = await listarTransacoesConfirmadas(opened.db)
    const s = movimentos.find((m) => m.id === saida)!
    expect(s.transferenciaPropria).toBe('presumida')
    expect(s.fluxoFinanceiro.tipo).toBe('excluido') // não é despesa
    expect(s.valor).toContain('100.00') // valor original preservado
    expect(movimentos.find((m) => m.id === entrada)!.transferenciaPropria).toBeNull() // a outra ponta ainda não foi identificada

    // se a entrada correspondente é importada/identificada depois, as DUAS pontas ficam neutralizadas: nada é contado duas vezes
    await substituirPresuncoes(opened.db, [{ entidadeId: saida!, titularContaId: TITULAR }, { entidadeId: entrada!, titularContaId: TITULAR }])
    await reaplicar(entrada!)
    const depois = await listarTransacoesConfirmadas(opened.db)
    expect(depois.filter((m) => m.fluxoFinanceiro.tipo === 'entrada' || m.fluxoFinanceiro.tipo === 'saida')).toHaveLength(0)
  })

  it('comprovada substitui presumida: continua neutralizada, agora comprovada, sem reclassificação indevida', async () => {
    const [id] = await importarSemClassificar([linha('PIX ENVIADO', 'TITULAR EXEMPLO', '-50,00', '03')])
    await substituirPresuncoes(opened.db, [{ entidadeId: id!, titularContaId: TITULAR }])
    await reaplicar(id!)
    expect(await obterNaturezaTransferenciaPropria(opened.db, id!)).toBe('presumida')
    opened.sqlite.prepare("INSERT INTO transferencia_propria_prova (entidade_definitiva_id, prova, titular_conta_id, par_referencia, calculada_em) VALUES (?, 'btg', ?, 'par', '2026-03-03T00:00:00Z')").run(id, TITULAR)
    await substituirPresuncoes(opened.db, []) // a presunção sai quando há prova
    await reaplicar(id!)
    expect(await obterNaturezaTransferenciaPropria(opened.db, id!)).toBe('comprovada')
    expect(cf(id!)).toMatchObject({ categoria: null, tipo_economico: 'TransferenciaInterna' })
    expect((await listarTransacoesConfirmadas(opened.db)).find((m) => m.id === id)!.transferenciaPropria).toBe('comprovada')
  })

  it('decisão manual explícita (inclusive "isto não é transferência") nunca é sobrescrita pela presunção', async () => {
    const [id] = await importarSemClassificar([linha('PIX ENVIADO', 'TITULAR EXEMPLO', '-70,00', '04')])
    const atual = await obterClassificacao(opened.db, id!)
    await corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: id!, versaoEsperada: atual.versao, categoria: definir('Grupo'), subcategoria: definir('Estacionamento') } as Parameters<typeof corrigirClassificacaoIpc>[1])
    await substituirPresuncoes(opened.db, [{ entidadeId: id!, titularContaId: TITULAR }])
    expect(await reaplicar(id!)).toMatchObject({ tipo: 'nao_aplicado', motivo: 'classificacao_manual_existente' })
    expect(cf(id!)).toMatchObject({ categoria: 'Grupo', origem: 'manual', tipo_economico: null })
  })

  it('classificação vinda só de regra aprendida cede à presunção (a identidade do titular prevalece sobre o aprendizado)', async () => {
    const [ensino] = await importarSemClassificar([linha('PADARIA PAO QUENTE', ' ', '-9,00', '05')])
    const a = await obterClassificacao(opened.db, ensino!)
    await corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: ensino!, versaoEsperada: a.versao, categoria: definir('Alimentação'), subcategoria: definir('Mercado') } as Parameters<typeof corrigirClassificacaoIpc>[1])
    const [alvo] = await importarSemClassificar([linha('PADARIA PAO QUENTE', ' ', '-9,50', '06')])
    expect(cf(alvo!)).toMatchObject({ categoria: 'Alimentação', origem: 'manual' }) // aprendida
    await substituirPresuncoes(opened.db, [{ entidadeId: alvo!, titularContaId: TITULAR }])
    await reaplicar(alvo!)
    expect(cf(alvo!)).toMatchObject({ categoria: null, tipo_economico: 'TransferenciaInterna' })
  })

  it('desfazer a presunção (a identidade deixou de sustentar) devolve o lançamento a pendente — sem inventar categoria', async () => {
    const [id] = await importarSemClassificar([linha('PIX ENVIADO', 'TITULAR EXEMPLO', '-30,00', '07')])
    await substituirPresuncoes(opened.db, [{ entidadeId: id!, titularContaId: TITULAR }])
    await reaplicar(id!)
    expect(cf(id!).tipo_economico).toBe('TransferenciaInterna')
    await substituirPresuncoes(opened.db, [])
    await reaplicar(id!)
    expect(cf(id!)?.tipo_economico ?? null).toBeNull()
    expect(cf(id!)?.categoria ?? null).toBeNull()
  })
})

const OUTRO_TITULAR = 'd'.repeat(64)

describe('Transferência entre contas de titulares distintos, identificada pela contraparte', () => {
  it('identificada: a categoria que a regra da família dava sai, vira transferência entre contas (fora de Entradas e Saídas); valor e documento preservados; terceiros não mudam', async () => {
    await instalarPacote([{ nomes: ['familiar exemplo de tal'], categoria: 'Transferências Familiares', subcategoria: 'Exemplo' }])
    const ids = await importar([
      linha('PIX ENVIADO', 'FAMILIAR EXEMPLO DE TAL', '-600,00', '02'),
      linha('TED RECEBIDA', 'FAMILIAR EXEMPLO DE TAL', '15,05', '20', true),
      linha('PIX ENVIADO', 'OUTRA PESSOA QUALQUER', '-15,00', '07')
    ])
    expect(cf(ids[0]!)).toMatchObject({ categoria: 'Transferências Familiares', origem: 'regra' }) // antes: Saída com categoria
    const troca = await substituirTransferenciasEntreTitularesIdentificadas(opened.db, [{ entidadeId: ids[0]!, titularContraparteContaId: OUTRO_TITULAR }, { entidadeId: ids[1]!, titularContraparteContaId: OUTRO_TITULAR }])
    expect(troca.adicionadas).toEqual([ids[0], ids[1]])
    for (const id of ids) await reaplicar(id)
    for (const id of [ids[0]!, ids[1]!]) {
      expect(cf(id)).toMatchObject({ categoria: null, subcategoria: null, tipo_economico: 'TransferenciaInterna', origem: 'regra' })
      expect(await obterNaturezaTransferenciaPropria(opened.db, id)).toBe('entre-titulares')
    }
    const movimentos = await listarTransacoesConfirmadas(opened.db)
    const enviado = movimentos.find((m) => m.id === ids[0])!
    expect(enviado).toMatchObject({ transferenciaPropria: 'entre-titulares', fluxoFinanceiro: { tipo: 'excluido', motivo: 'TransferenciaInterna' } })
    expect(enviado.valor).toContain('600.00')
    expect(movimentos.find((m) => m.id === ids[1])!.fluxoFinanceiro).toEqual({ tipo: 'excluido', motivo: 'TransferenciaInterna' })
    const terceiro = movimentos.find((m) => m.id === ids[2])!
    expect(terceiro.fluxoFinanceiro.tipo).toBe('saida')
    expect(terceiro.transferenciaPropria).toBeNull()

    // idempotente: o mesmo conjunto não muda nada; reimportar o documento não duplica
    expect(await substituirTransferenciasEntreTitularesIdentificadas(opened.db, [{ entidadeId: ids[0]!, titularContraparteContaId: OUTRO_TITULAR }, { entidadeId: ids[1]!, titularContraparteContaId: OUTRO_TITULAR }])).toMatchObject({ adicionadas: [], removidas: [], mantidas: 2 })
    await importar([linha('PIX ENVIADO', 'FAMILIAR EXEMPLO DE TAL', '-600,00', '02')])
    expect(um<{ n: number }>("SELECT COUNT(*) n FROM entidade_definitiva WHERE tipo = 'transacao' AND valor_principal_centavos = -60000").n).toBe(1)
  })

  it('decisão manual direta sobre a linha é preservada; regra aprendida cede; desfazer a identificação devolve a classificação da regra', async () => {
    await instalarPacote([{ nomes: ['familiar exemplo de tal'], categoria: 'Transferências Familiares', subcategoria: 'Exemplo' }])
    const [manual, desfeita] = await importar([linha('PIX ENVIADO', 'FAMILIAR EXEMPLO DE TAL', '-70,00', '04'), linha('PIX ENVIADO', 'FAMILIAR EXEMPLO DE TAL', '-30,00', '05')])
    const atual = await obterClassificacao(opened.db, manual!)
    await corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: manual!, versaoEsperada: atual.versao, categoria: definir('Grupo'), subcategoria: definir('Estacionamento') } as Parameters<typeof corrigirClassificacaoIpc>[1])
    await substituirTransferenciasEntreTitularesIdentificadas(opened.db, [{ entidadeId: manual!, titularContraparteContaId: OUTRO_TITULAR }, { entidadeId: desfeita!, titularContraparteContaId: OUTRO_TITULAR }])
    expect(await reaplicar(manual!)).toMatchObject({ tipo: 'nao_aplicado', motivo: 'classificacao_manual_existente' })
    expect(cf(manual!)).toMatchObject({ categoria: 'Grupo', origem: 'manual' })

    await reaplicar(desfeita!)
    expect(cf(desfeita!).tipo_economico).toBe('TransferenciaInterna')
    const troca = await substituirTransferenciasEntreTitularesIdentificadas(opened.db, [{ entidadeId: manual!, titularContraparteContaId: OUTRO_TITULAR }])
    expect(troca.removidas).toEqual([desfeita])
    await reaplicar(desfeita!)
    expect(cf(desfeita!)).toMatchObject({ categoria: 'Transferências Familiares', tipo_economico: null })
    expect(await obterNaturezaTransferenciaPropria(opened.db, desfeita!)).toBeNull()
  })
})

describe('Migration 72 (aditiva)', () => {
  it('cria a tabela vazia, só com a conta opaca (64 hex) da contraparte', () => {
    const colunas = (opened.sqlite.prepare('PRAGMA table_info(transferencia_entre_titulares_identificada)').all() as Array<{ name: string }>).map((c) => c.name)
    expect(colunas).toEqual(['entidade_definitiva_id', 'titular_contraparte_conta_id', 'calculada_em'])
    expect(um<{ n: number }>('SELECT COUNT(*) n FROM transferencia_entre_titulares_identificada').n).toBe(0)
    expect(() => opened.sqlite.prepare("INSERT INTO transferencia_entre_titulares_identificada VALUES (1, 'Nome Em Claro', '2026-01-01')").run()).toThrow()
  })
})

describe('Migration 51 (aditiva)', () => {
  it('cria a tabela de presunções vazia, recusa nome em claro (só fingerprint de 64 hex) e não altera a prova existente', () => {
    const colunas = (opened.sqlite.prepare('PRAGMA table_info(transferencia_propria_presuncao)').all() as Array<{ name: string }>).map((c) => c.name)
    expect(colunas).toEqual(['entidade_definitiva_id', 'titular_conta_id', 'calculada_em'])
    expect(um<{ n: number }>('SELECT COUNT(*) n FROM transferencia_propria_presuncao').n).toBe(0)
    expect(um<{ n: number }>('SELECT COUNT(*) n FROM transferencia_propria_prova').n).toBe(0)
    expect(um<{ v: number }>('SELECT MAX(version) v FROM schema_migrations').v).toBeGreaterThanOrEqual(51)
  })
})
