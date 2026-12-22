import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { confirmarItemEReavaliar } from '../../app/application/confirmar-item.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { persistirCapacidade } from '../../app/persistence/repositorio-processamento.js'
import { importarTaxonomiaPatrimonial } from '../../app/persistence/repositorio-taxonomia-patrimonial.js'
import { importarMapeamentoAtivos, listarMapeamentosAtivosAtivos } from '../../app/persistence/repositorio-mapeamento-ativo.js'
import { obterClassificacao, obterOrigemClassificacao, corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarPosicoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { construirBtgSintetico, type LinhaRendaFixaSintetica, type LinhaFundoSintetica } from '../unit/ingestion/btg/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'

/**
 * Fase 4 — taxonomia patrimonial: fatia vertical completa (importação de
 * taxonomia/mapeamento real -> confirmação de posição via
 * `confirmarItemEReavaliar`, MESMO caminho de produção do IPC -> Categoria/
 * Subcategoria aplicadas em `listarPosicoesConfirmadas`). Sintética
 * (assinatura estrutural real, nunca dado real do usuário) — cobertura
 * contra o corpus real fica em `tests/golden/taxonomia-patrimonial-real.test.ts`.
 */

const TAXONOMIA_SINTETICA = [
  { categoria: 'Renda Fixa', subcategoria: 'Inflação' },
  { categoria: 'Renda Variável', subcategoria: 'Ações Brasil' },
  { categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' }
]

const DEBENTURE: LinhaRendaFixaSintetica = {
  classeAtivo: 'Debênture',
  emissor: 'EMISSOR TESTE S.A',
  ativo: 'DEB-TEST01',
  emissao: new Date(Date.UTC(2023, 4, 14)),
  vencimento: new Date(Date.UTC(2043, 4, 14)),
  liquidez: 'Não',
  diasCarenciaLiquidez: '-',
  dataInicialLiquidez: '-',
  taxa: 'IPCA + 8,20%',
  quantidade: 20,
  preco: 1316.63,
  saldoBruto: 26332.6
}

const FUNDO_MAPEADO: LinhaFundoSintetica = {
  nomeAtivo: 'FUNDO MAPEADO - Classe CNPJ: 11.111.111/0001-11',
  dataReferencia: new Date(Date.UTC(2026, 2, 30)),
  saldoLiquidoAnterior: 1023.44,
  quantidadeCotas: 100,
  cotacaoAtual: 10.2907589,
  saldoBruto: 1029.08,
  provisaoIr: 3.65,
  provisaoIof: '-',
  saldoLiquido: 1025.43,
  variacaoNominal: 1.99
}

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-taxonomia-patrimonial-'))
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

describe('taxonomia patrimonial (Fase 4) — confirmação real -> classificação automática por Código Ativo/nome', () => {
  it('BTG Ações: Código Ativo com correspondência única classifica Categoria/Subcategoria ao confirmar', async () => {
    await importarMapeamentoSintetico([{ palavraChave: 'AAAA3', categoria: 'Renda Variável', subcategoria: 'Ações Brasil' }])

    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirReceita: false
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const item = (await buscarItensPropostos(opened.db))[0]!
    const resultado = await confirmarItemEReavaliar(opened.db, { itemPropostoId: item.itemPropostoId })
    expect(resultado.confirmado).toBe(true)

    const entidade = await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', item.itemPropostoId).executeTakeFirstOrThrow()
    const classificacao = await obterClassificacao(opened.db, entidade.id)
    expect(classificacao).toMatchObject({ categoria: 'Renda Variável', subcategoria: 'Ações Brasil', versao: 1 })
    expect((await obterOrigemClassificacao(opened.db, entidade.id)).origem).toBe('regra')
  })

  it('BTG Renda Fixa: Código Ativo (coluna Ativo) classifica — chave nunca é o nome do emissor', async () => {
    await importarMapeamentoSintetico([
      { palavraChave: 'DEB-TEST01', categoria: 'Renda Fixa', subcategoria: 'Inflação' },
      { palavraChave: 'EMISSOR TESTE S.A', categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' } // nunca deve ser usado como chave para BTG Renda Fixa
    ])

    const bytes = await construirBtgSintetico({
      incluirPosicao: false,
      incluirReceita: false,
      incluirRendaFixa: true,
      linhasRendaFixa: [DEBENTURE]
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const item = (await buscarItensPropostos(opened.db))[0]!
    await confirmarItemEReavaliar(opened.db, { itemPropostoId: item.itemPropostoId })

    const entidade = await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', item.itemPropostoId).executeTakeFirstOrThrow()
    const classificacao = await obterClassificacao(opened.db, entidade.id)
    expect(classificacao).toMatchObject({ categoria: 'Renda Fixa', subcategoria: 'Inflação', versao: 1 })
  })

  it('BTG Fundos: sem Código Ativo evidenciado, a chave é o nomeAtivo (nome completo, incluindo sufixo CNPJ)', async () => {
    await importarMapeamentoSintetico([{ palavraChave: FUNDO_MAPEADO.nomeAtivo, categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' }])

    const bytes = await construirBtgSintetico({ incluirPosicao: false, incluirReceita: false, incluirFundos: true, linhasFundos: [FUNDO_MAPEADO] })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const item = (await buscarItensPropostos(opened.db))[0]!
    await confirmarItemEReavaliar(opened.db, { itemPropostoId: item.itemPropostoId })

    const entidade = await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', item.itemPropostoId).executeTakeFirstOrThrow()
    const classificacao = await obterClassificacao(opened.db, entidade.id)
    expect(classificacao).toMatchObject({ categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada', versao: 1 })
  })

  it('Ativos: ativo sem correspondência mapeada permanece "Sem classificação identificada" — nunca infere pelo nome', async () => {
    await importarMapeamentoSintetico([{ palavraChave: 'ALGUM OUTRO ATIVO', categoria: 'Renda Fixa', subcategoria: 'Inflação' }])

    const bytes = construirAtivosSintetico()
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const itens = await buscarItensPropostos(opened.db)
    // fundo identificado só pelo NOME, sem mapeamento: nada é inferido (o nome nunca classifica)
    const itemFundo = itens.find((i) => i.payloadJson.includes('Fundo Teste Multimercado'))!
    await confirmarItemEReavaliar(opened.db, { itemPropostoId: itemFundo.itemPropostoId })
    const fundo = await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemFundo.itemPropostoId).executeTakeFirstOrThrow()
    expect(await obterClassificacao(opened.db, fundo.id)).toMatchObject({ categoria: null, subcategoria: null, versao: 0 })
    const posicoes = await listarPosicoesConfirmadas(opened.db)
    expect(posicoes.find((p) => p.ativo === 'Fundo Teste Multimercado')!.categoria).toBeNull()

    // D2 (pós-): sem base ativa, a ação reconhecida pelo CÓDIGO B3 (não pelo nome) recebe só o par da taxonomia padrão — nunca o alvo de um mapeamento que não casa
    const itemTest3 = itens.find((i) => i.payloadJson.includes('TEST3'))!
    await confirmarItemEReavaliar(opened.db, { itemPropostoId: itemTest3.itemPropostoId })
    const entidade = await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemTest3.itemPropostoId).executeTakeFirstOrThrow()
    expect(await obterClassificacao(opened.db, entidade.id)).toMatchObject({ categoria: 'Renda Variável', subcategoria: 'Ações Brasil' })
    expect(await opened.db.selectFrom('classificacao_financeira').select(['regra_padrao_chave', 'mapeamento_ativo_id']).where('entidade_definitiva_id', '=', entidade.id).executeTakeFirst()).toEqual({ regra_padrao_chave: 'patrimonio-padrao:classe:acao-brasil', mapeamento_ativo_id: null })
  })

  it('Ativos: sufixo " (vendido)" é removido só para fins de classificação — posição encerrada recupera Categoria/Subcategoria pelo ticker base, evidência original preservada intacta', async () => {
    // Fixture real já traz "TESTA301 (vendido)" (linha padrão do exemplar titular A) — mapeamento
    // aponta para o ticker SEM o sufixo, nunca para "TESTA301 (vendido)" literal.
    await importarMapeamentoSintetico([{ palavraChave: 'TESTA301', categoria: 'Renda Variável', subcategoria: 'Ações Brasil' }])

    const bytes = construirAtivosSintetico()
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const itens = await buscarItensPropostos(opened.db)
    const itemVendido = itens.find((i) => i.payloadJson.includes('TESTA301'))!
    const resultado = await confirmarItemEReavaliar(opened.db, { itemPropostoId: itemVendido.itemPropostoId })
    expect(resultado.confirmado).toBe(true)

    const entidade = await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemVendido.itemPropostoId).executeTakeFirstOrThrow()
    const classificacao = await obterClassificacao(opened.db, entidade.id)
    expect(classificacao).toMatchObject({ categoria: 'Renda Variável', subcategoria: 'Ações Brasil', versao: 1 })
    expect((await obterOrigemClassificacao(opened.db, entidade.id)).origem).toBe('regra')

    // Evidência original nunca é reescrita — o read-model continua mostrando o sufixo exatamente
    // como o documento declarou, só a Categoria/Subcategoria foi resolvida por trás.
    const posicoes = await listarPosicoesConfirmadas(opened.db)
    const posicaoVendida = posicoes.find((p) => p.ativo === 'TESTA301 (vendido)')!
    expect(posicaoVendida.categoria).toBe('Renda Variável')
  })

  it('Ativos: classificação manual em posição com sufixo " (vendido)" nunca é sobrescrita pela normalização automática', async () => {
    await importarMapeamentoSintetico([{ palavraChave: 'TESTA301', categoria: 'Renda Variável', subcategoria: 'Ações Brasil' }])

    const bytes = construirAtivosSintetico()
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const itemVendido = (await buscarItensPropostos(opened.db)).find((i) => i.payloadJson.includes('TESTA301'))!
    await confirmarItemEReavaliar(opened.db, { itemPropostoId: itemVendido.itemPropostoId })
    const entidade = await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemVendido.itemPropostoId).executeTakeFirstOrThrow()

    await corrigirClassificacao(opened.db, entidade.id, 1, {
      categoria: { acao: 'definir', valor: 'Renda Fixa' },
      subcategoria: { acao: 'definir', valor: 'Pós-Fixada' }
    })
    expect((await obterOrigemClassificacao(opened.db, entidade.id)).origem).toBe('manual')

    const retry = await confirmarItemEReavaliar(opened.db, { itemPropostoId: itemVendido.itemPropostoId })
    expect(retry.confirmado).toBe(true)

    const classificacao = await obterClassificacao(opened.db, entidade.id)
    expect(classificacao).toMatchObject({ categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada', versao: 2 })
    expect((await obterOrigemClassificacao(opened.db, entidade.id)).origem).toBe('manual')
  })

  describe('Opções (Renda Variável/Opções) — decisão de produto confirmada', () => {
    it('código de opção B3 sem NENHUMA correspondência na BDI é classificado como Renda Variável/Opções — fonte independente, nunca depende de mapeamento existente', async () => {
      // Nenhum mapeamento para "TESTA301" — a BDI não cataloga opções, então a resolução por
      // regra da BDI é sempre "sem_correspondencia" para esse código; a fonte de Opções nunca
      // consulta `mapeamentosAtivos`.
      await importarMapeamentoSintetico([{ palavraChave: 'ALGUM OUTRO ATIVO', categoria: 'Renda Fixa', subcategoria: 'Inflação' }])

      const bytes = construirAtivosSintetico()
      const processar = criarProcessadorComPersistencia(opened.db)
      await processar(bytes)
      const itemOpcao = (await buscarItensPropostos(opened.db)).find((i) => i.payloadJson.includes('TESTA301'))!
      const resultado = await confirmarItemEReavaliar(opened.db, { itemPropostoId: itemOpcao.itemPropostoId })
      expect(resultado.confirmado).toBe(true)

      const entidade = await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemOpcao.itemPropostoId).executeTakeFirstOrThrow()
      const classificacao = await obterClassificacao(opened.db, entidade.id)
      expect(classificacao).toMatchObject({ categoria: 'Renda Variável', subcategoria: 'Opções', versao: 1 })
      expect((await obterOrigemClassificacao(opened.db, entidade.id)).origem).toBe('regra')

      const linha = opened.sqlite
        .prepare('SELECT mapeamento_ativo_id FROM classificacao_financeira WHERE entidade_definitiva_id = ?')
        .get(entidade.id) as { mapeamento_ativo_id: number | null }
      // Nunca atribui um mapeamento_ativo_id — a classificação de Opções nunca vem da BDI.
      expect(linha.mapeamento_ativo_id).toBeNull()
    })

    it('nunca herda a Categoria/Subcategoria do ativo-objeto — mesmo quando o ativo-objeto tem alvo BDI diferente de Opções', async () => {
      // Fixture padrão já traz "TEST3" (ativo-objeto) e "TESTA301 (vendido)" (opção cujo código
      // deriva estruturalmente da mesma raiz "TEST"). Mapeia SÓ o ativo-objeto para um alvo
      // deliberadamente DIFERENTE de Renda Variável/Opções — prova que a opção nunca copia essa
      // classificação, mesmo compartilhando a raiz do código.
      await importarMapeamentoSintetico([{ palavraChave: 'TEST3', categoria: 'Renda Fixa', subcategoria: 'Inflação' }])

      const bytes = construirAtivosSintetico()
      const processar = criarProcessadorComPersistencia(opened.db)
      await processar(bytes)
      for (const item of await buscarItensPropostos(opened.db)) await confirmarItemEReavaliar(opened.db, { itemPropostoId: item.itemPropostoId })

      const posicoes = await listarPosicoesConfirmadas(opened.db)
      const posicaoAtivoObjeto = posicoes.find((p) => p.ativo === 'TEST3')!
      expect(posicaoAtivoObjeto).toMatchObject({ categoria: 'Renda Fixa', subcategoria: 'Inflação' }) // inalterado pela regra de Opções

      const posicaoOpcao = posicoes.find((p) => p.ativo === 'TESTA301 (vendido)')!
      expect(posicaoOpcao).toMatchObject({ categoria: 'Renda Variável', subcategoria: 'Opções' }) // nunca herda Renda Fixa/Inflação do ativo-objeto
    })

    it('classificação manual em posição de Opção nunca é sobrescrita pela regra automática', async () => {
      const bytes = construirAtivosSintetico()
      const processar = criarProcessadorComPersistencia(opened.db)
      await processar(bytes)
      const itemOpcao = (await buscarItensPropostos(opened.db)).find((i) => i.payloadJson.includes('TESTA301'))!
      await confirmarItemEReavaliar(opened.db, { itemPropostoId: itemOpcao.itemPropostoId })
      const entidade = await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemOpcao.itemPropostoId).executeTakeFirstOrThrow()
      expect((await obterClassificacao(opened.db, entidade.id)).categoria).toBe('Renda Variável')

      await corrigirClassificacao(opened.db, entidade.id, 1, {
        categoria: { acao: 'definir', valor: 'Renda Fixa' },
        subcategoria: { acao: 'definir', valor: 'Pós-Fixada' }
      })
      expect((await obterOrigemClassificacao(opened.db, entidade.id)).origem).toBe('manual')

      const retry = await confirmarItemEReavaliar(opened.db, { itemPropostoId: itemOpcao.itemPropostoId })
      expect(retry.confirmado).toBe(true)

      const classificacao = await obterClassificacao(opened.db, entidade.id)
      expect(classificacao).toMatchObject({ categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada', versao: 2 })
      expect((await obterOrigemClassificacao(opened.db, entidade.id)).origem).toBe('manual')
    })

    it('quando a BDI tem correspondência exata para a mesma chave, a BDI prevalece sobre o padrão de opção (defesa contra colisão nunca observada, mas nunca assumida impossível)', async () => {
      // Nome sintético que bate estruturalmente no padrão de opção E tem mapeamento BDI explícito
      // (alvo deliberadamente diferente de Renda Variável/Opções, mas dentro da taxonomia
      // sintética válida) — prova que a fonte primária (BDI) sempre vence quando as duas coincidem.
      await importarMapeamentoSintetico([{ palavraChave: 'TESTA301', categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' }])

      const bytes = construirAtivosSintetico()
      const processar = criarProcessadorComPersistencia(opened.db)
      await processar(bytes)
      const itemOpcao = (await buscarItensPropostos(opened.db)).find((i) => i.payloadJson.includes('TESTA301'))!
      await confirmarItemEReavaliar(opened.db, { itemPropostoId: itemOpcao.itemPropostoId })

      const entidade = await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemOpcao.itemPropostoId).executeTakeFirstOrThrow()
      const classificacao = await obterClassificacao(opened.db, entidade.id)
      expect(classificacao).toMatchObject({ categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' }) // BDI vence, nunca Renda Variável/Opções
    })

    it('nunca classifica um ativo comum (não-opção) como Opções por engano', async () => {
      await importarMapeamentoSintetico([{ palavraChave: 'ALGUM OUTRO ATIVO', categoria: 'Renda Fixa', subcategoria: 'Inflação' }])

      const bytes = construirAtivosSintetico()
      const processar = criarProcessadorComPersistencia(opened.db)
      await processar(bytes)
      const itemTest3 = (await buscarItensPropostos(opened.db)).find((i) => i.payloadJson.includes('TEST3'))!
      await confirmarItemEReavaliar(opened.db, { itemPropostoId: itemTest3.itemPropostoId })

      const entidade = await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', itemTest3.itemPropostoId).executeTakeFirstOrThrow()
      const classificacao = await obterClassificacao(opened.db, entidade.id)
      // TEST3 não bate no padrão de opção: nunca vira Opções (D2: recebe só o par padrão de ação pelo código B3)
      expect(classificacao.subcategoria).not.toBe('Opções')
      expect(classificacao).toMatchObject({ categoria: 'Renda Variável', subcategoria: 'Ações Brasil' })
    })
  })

  it('conflito: mesma chave mapeada para dois alvos distintos nunca auto-classifica', async () => {
    await opened.db
      .insertInto('categoria_taxonomia_patrimonial')
      .values([
        { categoria: 'Renda Fixa', subcategoria: 'Inflação', criado_em: new Date().toISOString() },
        { categoria: 'Renda Variável', subcategoria: 'Ações Brasil', criado_em: new Date().toISOString() }
      ])
      .execute()
    const agora = new Date().toISOString()
    await opened.db
      .insertInto('mapeamento_categoria_ativo')
      .values([
        {
          chave_observada: 'AAAA3',
          chave_normalizada: 'aaaa3',
          categoria: 'Renda Fixa',
          subcategoria: 'Inflação',
          estado: 'ativa',
          motivo_revisao: null,
          versao: 1,
          criado_em: agora,
          atualizado_em: agora
        },
        {
          chave_observada: 'AAAA3',
          chave_normalizada: 'aaaa3',
          categoria: 'Renda Variável',
          subcategoria: 'Ações Brasil',
          estado: 'ativa',
          motivo_revisao: null,
          versao: 1,
          criado_em: agora,
          atualizado_em: agora
        }
      ])
      .execute()

    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirReceita: false
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const item = (await buscarItensPropostos(opened.db))[0]!
    const resultado = await confirmarItemEReavaliar(opened.db, { itemPropostoId: item.itemPropostoId })
    expect(resultado.confirmado).toBe(true) // confirmação nunca falha por causa de conflito na classificação

    const entidade = await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', item.itemPropostoId).executeTakeFirstOrThrow()
    const classificacao = await obterClassificacao(opened.db, entidade.id)
    expect(classificacao).toMatchObject({ categoria: null, subcategoria: null, versao: 0 })
  })

  it('classificação manual em posição nunca é sobrescrita por reconfirmação automática', async () => {
    await importarMapeamentoSintetico([{ palavraChave: 'AAAA3', categoria: 'Renda Variável', subcategoria: 'Ações Brasil' }])

    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirReceita: false
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const item = (await buscarItensPropostos(opened.db))[0]!
    await confirmarItemEReavaliar(opened.db, { itemPropostoId: item.itemPropostoId })

    const entidade = await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', item.itemPropostoId).executeTakeFirstOrThrow()
    expect((await obterOrigemClassificacao(opened.db, entidade.id)).origem).toBe('regra')

    await corrigirClassificacao(opened.db, entidade.id, 1, {
      categoria: { acao: 'definir', valor: 'Renda Fixa' },
      subcategoria: { acao: 'definir', valor: 'Inflação' }
    })
    expect((await obterOrigemClassificacao(opened.db, entidade.id)).origem).toBe('manual')

    // Retry: reconfirmar o mesmo item (idempotente) nunca reverte a correção manual.
    const retry = await confirmarItemEReavaliar(opened.db, { itemPropostoId: item.itemPropostoId })
    expect(retry.confirmado).toBe(true)

    const classificacao = await obterClassificacao(opened.db, entidade.id)
    expect(classificacao).toMatchObject({ categoria: 'Renda Fixa', subcategoria: 'Inflação', versao: 2 })
    expect((await obterOrigemClassificacao(opened.db, entidade.id)).origem).toBe('manual')
  })

  it('reimportação do mesmo mapeamento é idempotente: sem duplicar linha, sem incrementar versão da regra', async () => {
    const entradas = [{ palavraChave: 'AAAA3', categoria: 'Renda Variável', subcategoria: 'Ações Brasil' }]
    await importarMapeamentoSintetico(entradas)
    const primeiraImportacao = await listarMapeamentosAtivosAtivos(opened.db)
    expect(primeiraImportacao).toHaveLength(1)
    expect(primeiraImportacao[0]!.versao).toBe(1)

    await importarMapeamentoAtivos(opened.db, entradas, TAXONOMIA_SINTETICA)
    const segundaImportacao = await listarMapeamentosAtivosAtivos(opened.db)
    expect(segundaImportacao).toHaveLength(1)
    expect(segundaImportacao[0]!.versao).toBe(1)
    expect(segundaImportacao[0]!.id).toBe(primeiraImportacao[0]!.id)
  })

  it('reimportar a taxonomia sem linha nova NUNCA avança o autoincremento — carregar-referencias-aprovadas.ts chama isto a cada abertura do app', async () => {
    await importarTaxonomiaPatrimonial(opened.db, TAXONOMIA_SINTETICA)
    const seqAntes = opened.sqlite.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'categoria_taxonomia_patrimonial'").get() as { seq: number }

    await importarTaxonomiaPatrimonial(opened.db, TAXONOMIA_SINTETICA)
    await importarTaxonomiaPatrimonial(opened.db, TAXONOMIA_SINTETICA)
    const seqDepois = opened.sqlite.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'categoria_taxonomia_patrimonial'").get() as { seq: number }

    expect(seqDepois.seq).toBe(seqAntes.seq)
  })

  it('receita (não é posição) nunca participa da classificação patrimonial — resultado.tipo distingue os fluxos', async () => {
    await importarMapeamentoSintetico([{ palavraChave: 'AAAA3', categoria: 'Renda Variável', subcategoria: 'Ações Brasil' }])

    const bytes = await construirBtgSintetico({ incluirPosicao: false, incluirReceita: true })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const item = (await buscarItensPropostos(opened.db))[0]!
    const resultado = await confirmarItemEReavaliar(opened.db, { itemPropostoId: item.itemPropostoId })
    expect(resultado.confirmado).toBe(true)
    expect(resultado.tipo).toBe('receita-investimento')
  })

  it('integração com posições existentes: BTG Ações, Renda Fixa e Fundos coexistem no mesmo documento, cada um com sua própria classificação', async () => {
    await importarMapeamentoSintetico([
      { palavraChave: 'AAAA3', categoria: 'Renda Variável', subcategoria: 'Ações Brasil' },
      { palavraChave: 'DEB-TEST01', categoria: 'Renda Fixa', subcategoria: 'Inflação' },
      { palavraChave: FUNDO_MAPEADO.nomeAtivo, categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' }
    ])

    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirReceita: false,
      incluirRendaFixa: true,
      linhasRendaFixa: [DEBENTURE],
      incluirFundos: true,
      linhasFundos: [FUNDO_MAPEADO]
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    for (const item of await buscarItensPropostos(opened.db)) {
      await confirmarItemEReavaliar(opened.db, { itemPropostoId: item.itemPropostoId })
    }

    const posicoes = await listarPosicoesConfirmadas(opened.db)
    expect(posicoes).toHaveLength(3)
    expect(posicoes.find((p) => p.codigoAtivo === 'AAAA3')).toMatchObject({ categoria: 'Renda Variável', subcategoria: 'Ações Brasil' })
    expect(posicoes.find((p) => p.codigoAtivo === 'DEB-TEST01')).toMatchObject({ categoria: 'Renda Fixa', subcategoria: 'Inflação' })
    expect(posicoes.find((p) => p.ativo === FUNDO_MAPEADO.nomeAtivo)).toMatchObject({ categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' })
  })

  it('XP: nomeAtivo é a chave (sem Código Ativo evidenciado neste formato)', async () => {
    await importarMapeamentoSintetico([{ palavraChave: 'Fundo Teste XP', categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada' }])

    const payloadProposta = {
      dataPosicao: '2026-03-31',
      numeroConta: '11491417',
      titularObservado: 'Titular Teste',
      classeAtivo: 'Alternativos',
      nomeAtivo: 'Fundo Teste XP',
      valorPosicao: 1000,
      percentualAlocacao: 10,
      rentabilidadeLiquida: 0,
      rentabilidadeBruta: 0,
      valorAplicado: 900,
      valorLiquido: 1000
    }
    await persistirCapacidade(opened.db, 'doc-xp-teste', 'xp-posicao', 'posicao', [
      { tipo: 'posicao-xp-extraido', provenancia: {}, payload: payloadProposta, proposta: { tipo: 'posicao-xp', payload: payloadProposta } }
    ])
    const item = (await buscarItensPropostos(opened.db)).find((i) => i.tipo === 'posicao-xp')!
    const resultado = await confirmarItemEReavaliar(opened.db, { itemPropostoId: item.itemPropostoId })
    expect(resultado.confirmado).toBe(true)

    const entidade = await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', item.itemPropostoId).executeTakeFirstOrThrow()
    const classificacao = await obterClassificacao(opened.db, entidade.id)
    expect(classificacao).toMatchObject({ categoria: 'Renda Fixa', subcategoria: 'Pós-Fixada', versao: 1 })
  })

  it('close/reopen: classificação patrimonial e a regra (Código Ativo) usada permanecem após fechar e reabrir o banco', async () => {
    const dbPath = path.join(tempDir, 'aureon.db')
    await importarMapeamentoSintetico([{ palavraChave: 'AAAA3', categoria: 'Renda Variável', subcategoria: 'Ações Brasil' }])
    const [mapeamento] = await listarMapeamentosAtivosAtivos(opened.db)

    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirReceita: false
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const item = (await buscarItensPropostos(opened.db))[0]!
    await confirmarItemEReavaliar(opened.db, { itemPropostoId: item.itemPropostoId })
    const entidade = await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', item.itemPropostoId).executeTakeFirstOrThrow()

    await closeDatabase(opened)
    opened = openDatabase(dbPath)

    const classificacao = await obterClassificacao(opened.db, entidade.id)
    expect(classificacao).toMatchObject({ categoria: 'Renda Variável', subcategoria: 'Ações Brasil' })

    const linha = opened.sqlite
      .prepare('SELECT origem, mapeamento_ativo_id, mapeamento_ativo_versao_aplicada FROM classificacao_financeira WHERE entidade_definitiva_id = ?')
      .get(entidade.id) as { origem: string; mapeamento_ativo_id: number; mapeamento_ativo_versao_aplicada: number }
    expect(linha).toEqual({ origem: 'regra', mapeamento_ativo_id: mapeamento!.id, mapeamento_ativo_versao_aplicada: mapeamento!.versao })
  })

  it('zero regra/mapeamento importado: confirmação continua bem-sucedida; sem base, só o par padrão do D2 por evidência estrutural (código B3 + bloco Ações)', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirReceita: false
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes)
    const item = (await buscarItensPropostos(opened.db))[0]!
    const resultado = await confirmarItemEReavaliar(opened.db, { itemPropostoId: item.itemPropostoId })
    expect(resultado.confirmado).toBe(true)

    const entidade = await opened.db.selectFrom('entidade_definitiva').select('id').where('item_proposto_id', '=', item.itemPropostoId).executeTakeFirstOrThrow()
    const classificacao = await obterClassificacao(opened.db, entidade.id)
    expect(classificacao).toMatchObject({ categoria: 'Renda Variável', subcategoria: 'Ações Brasil' })
    expect(await opened.db.selectFrom('classificacao_financeira').select(['origem', 'regra_padrao_chave', 'mapeamento_ativo_id', 'regra_base_id']).where('entidade_definitiva_id', '=', entidade.id).executeTakeFirst()).toEqual({ origem: 'regra', regra_padrao_chave: 'patrimonio-padrao:classe:acao-brasil', mapeamento_ativo_id: null, regra_base_id: null })
  })
})
