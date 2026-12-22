import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { aplicarClassificacaoPatrimonialPorRegra } from '../../app/application/classificar-posicao-por-regra.js'
import { corrigirClassificacaoPatrimonialComAprendizado } from '../../app/application/classificar-posicao-manualmente.js'
import { obterClassificacao, obterOrigemClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { RegraAprendidaInvalidaError, obterRegraAprendida } from '../../app/persistence/repositorio-regra-aprendida-patrimonial.js'
import { importarTaxonomiaPatrimonial } from '../../app/persistence/repositorio-taxonomia-patrimonial.js'
import { importarMapeamentoAtivos } from '../../app/persistence/repositorio-mapeamento-ativo.js'
import { identificarAtivo } from '../../app/domain/identidade-ativo.js'
import { construirXpPosicaoSintetico, type LinhaFundoXpSintetica } from '../unit/ingestion/xp-posicao/fixtures.js'
import { construirBtgSintetico, type LinhaFundoSintetica, type LinhaRendaFixaSintetica } from '../unit/ingestion/btg/fixtures.js'

/**
 * Conecta a correção manual
 * patrimonial ao mecanismo de aprendizado persistido: correção
 * manual de uma ocorrência → classificação daquela ocorrência → criação/
 * atualização da regra aprendida correspondente → futuras ocorrências
 * equivalentes reutilizam a regra automaticamente. Usa o pipeline de
 * produção real (`criarProcessadorComPersistencia` → `confirmarItem` →
 * `corrigirClassificacaoPatrimonialComAprendizado`/
 * `aplicarClassificacaoPatrimonialPorRegra`), nunca chamadas isoladas que
 * pulem a extração real.
 */

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-classificacao-patrimonial-aprendizado-'))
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

const CATEGORIA_FII = 'Renda Variável'
const SUBCATEGORIA_FII = 'Fundo Imobiliário'
const CATEGORIA_RF = 'Renda Fixa'
const SUBCATEGORIA_RF = 'CDB'
const CATEGORIA_ACOES = 'Renda Variável'
const SUBCATEGORIA_ACOES = 'Ações Brasil'

async function seedTaxonomiaPatrimonial(db: OpenedDatabase['db'], pares: Array<{ categoria: string; subcategoria: string }>): Promise<void> {
  await importarTaxonomiaPatrimonial(db, pares)
}

/** Confirma UMA posição XP (fundo com o nome informado) e devolve o id da entidade definitiva. `variacao` garante bytes/hash distintos entre documentos, para não colidir por idempotência documental. */
async function confirmarPosicaoXp(db: OpenedDatabase['db'], nomeAtivo: string, variacao: string): Promise<number> {
  const linha: LinhaFundoXpSintetica = {
    nomeAtivo,
    valorPosicao: 'R$ 8.021,85',
    percentualAlocacao: '100%',
    rentabilidadeLiquida: '0%',
    rentabilidadeBruta: '0%',
    valorAplicado: 'R$ 5.900,13',
    valorLiquido: 'R$ 7.980,35'
  }
  const bytes = await construirXpPosicaoSintetico({ dataPosicaoBr: variacao, linhasFundo: [linha] })
  await criarProcessadorComPersistencia(db)(bytes)
  const itens = await buscarItensPropostos(db)
  const item = itens[itens.length - 1]!
  const resultado = await confirmarItem(db, item.itemPropostoId)
  if (!resultado.confirmado) throw new Error('setup de teste falhou: item XP não confirmado')
  return resultado.entidadeId
}

/** Confirma UMA posição BTG Fundos (mesmo espaço "nome livre", origemTipo diferente de XP) e devolve o id da entidade definitiva. */
async function confirmarPosicaoBtgFundos(db: OpenedDatabase['db'], nomeAtivo: string, variacao: number): Promise<number> {
  const linha: LinhaFundoSintetica = {
    nomeAtivo,
    dataReferencia: new Date(Date.UTC(2026, 2, variacao)),
    saldoLiquidoAnterior: 1023.44,
    quantidadeCotas: 100,
    cotacaoAtual: 10.2907589,
    saldoBruto: 1029.08,
    provisaoIr: 3.65,
    provisaoIof: '-',
    saldoLiquido: 1025.43,
    variacaoNominal: 1.99
  }
  const bytes = await construirBtgSintetico({ incluirPosicao: false, incluirReceita: false, incluirFundos: true, linhasFundos: [linha] })
  await criarProcessadorComPersistencia(db)(bytes)
  const itens = await buscarItensPropostos(db)
  const item = itens[itens.length - 1]!
  const resultado = await confirmarItem(db, item.itemPropostoId)
  if (!resultado.confirmado) throw new Error('setup de teste falhou: item BTG Fundos não confirmado')
  return resultado.entidadeId
}

/** Confirma UMA posição BTG Ações com o código informado e devolve o id da entidade definitiva. */
async function confirmarPosicaoBtgAcoes(db: OpenedDatabase['db'], codigo: string): Promise<number> {
  const bytes = await construirBtgSintetico({
    linhasPosicao: [{ codigo, acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
    incluirReceita: false
  })
  await criarProcessadorComPersistencia(db)(bytes)
  const itens = await buscarItensPropostos(db)
  const item = itens[itens.length - 1]!
  const resultado = await confirmarItem(db, item.itemPropostoId)
  if (!resultado.confirmado) throw new Error('setup de teste falhou: item BTG Ações não confirmado')
  return resultado.entidadeId
}

/** Confirma UMA posição BTG Renda Fixa com o código (coluna "Ativo") informado e devolve o id da entidade definitiva. */
async function confirmarPosicaoBtgRendaFixa(db: OpenedDatabase['db'], codigoAtivo: string): Promise<number> {
  const linha: LinhaRendaFixaSintetica = {
    classeAtivo: 'Debênture',
    emissor: 'EMISSOR TESTE S.A',
    ativo: codigoAtivo,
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
  const bytes = await construirBtgSintetico({ incluirPosicao: false, incluirReceita: false, incluirRendaFixa: true, linhasRendaFixa: [linha] })
  await criarProcessadorComPersistencia(opened.db)(bytes)
  const itens = await buscarItensPropostos(db)
  const item = itens[itens.length - 1]!
  const resultado = await confirmarItem(db, item.itemPropostoId)
  if (!resultado.confirmado) throw new Error('setup de teste falhou: item BTG Renda Fixa não confirmado')
  return resultado.entidadeId
}

async function lerLinhaClassificacaoBruta(db: OpenedDatabase['db'], entidadeDefinitivaId: number) {
  return db
    .selectFrom('classificacao_financeira')
    .select(['origem', 'regra_aprendida_patrimonial_id', 'versao'])
    .where('entidade_definitiva_id', '=', entidadeDefinitivaId)
    .executeTakeFirst()
}

describe('1/2) correção manual classifica a ocorrência E a mesma operação cria a regra aprendida', () => {
  it('uma única chamada classifica a ocorrência e cria a regra aprendida correspondente', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    const entidadeId = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')

    const resultado = await corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeId, 0, CATEGORIA_FII, SUBCATEGORIA_FII)
    expect(resultado).toMatchObject({
      sucesso: true,
      classificacao: { versao: 1, alterado: true },
      regraAprendida: { versao: 1, alterado: true }
    })

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toMatchObject({ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII, versao: 1 })
    expect((await obterOrigemClassificacao(opened.db, entidadeId)).origem).toBe('manual')

    const identidade = identificarAtivo('Nome X', 'posicao-xp')
    const regra = await obterRegraAprendida(opened.db, identidade)
    expect(regra).toMatchObject({ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII, estado: 'ativa', versao: 1 })

    // Proveniência: manual_ocorrencia (colunas de regra aprendida NULAS nesta própria ocorrência).
    const linhaBruta = await lerLinhaClassificacaoBruta(opened.db, entidadeId)
    expect(linhaBruta).toMatchObject({ origem: 'manual', regra_aprendida_patrimonial_id: null })
  })
})

describe('3) falha na gravação da regra faz rollback da correção (gatilho SQLite real)', () => {
  const CATEGORIA_GATILHO = 'CATEGORIA_GATILHO_REGRA'
  const SUBCATEGORIA_GATILHO = 'SUBCATEGORIA_GATILHO_REGRA'

  function instalarGatilhoFalhaRegra(sqlite: OpenedDatabase['sqlite']): void {
    sqlite.exec(`
      CREATE TRIGGER falha_simulada_regra_historico
      BEFORE INSERT ON regra_aprendida_classificacao_patrimonial_historico
      WHEN NEW.categoria_novo = '${CATEGORIA_GATILHO}'
      BEGIN
        SELECT RAISE(ABORT, 'falha simulada na escrita da regra aprendida (gatilho de teste)');
      END;
    `)
  }

  it('a escrita da ocorrência (já executada nesta mesma transação) reverte junto quando a regra falha', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_GATILHO, subcategoria: SUBCATEGORIA_GATILHO }])
    const entidadeId = await confirmarPosicaoXp(opened.db, 'Nome Gatilho Regra', '31/03/2026')
    instalarGatilhoFalhaRegra(opened.sqlite)

    await expect(corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeId, 0, CATEGORIA_GATILHO, SUBCATEGORIA_GATILHO)).rejects.toThrow(
      /falha simulada na escrita da regra aprendida/
    )

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toEqual({ tipoEconomico: null, categoria: null, subcategoria: null, carteira: null, versao: 0 })
    const historico = await opened.db.selectFrom('classificacao_historico').select('id').where('entidade_definitiva_id', '=', entidadeId).execute()
    expect(historico).toHaveLength(0)

    const identidade = identificarAtivo('Nome Gatilho Regra', 'posicao-xp')
    expect(await obterRegraAprendida(opened.db, identidade)).toBeNull()
  })
})

describe('4) falha na classificação da ocorrência não cria regra (gatilho SQLite real)', () => {
  const CATEGORIA_GATILHO = 'CATEGORIA_GATILHO_OCORRENCIA'
  const SUBCATEGORIA_GATILHO = 'SUBCATEGORIA_GATILHO_OCORRENCIA'

  function instalarGatilhoFalhaOcorrencia(sqlite: OpenedDatabase['sqlite']): void {
    sqlite.exec(`
      CREATE TRIGGER falha_simulada_classificacao_historico
      BEFORE INSERT ON classificacao_historico
      WHEN NEW.campo = 'categoria' AND NEW.valor_novo = '${CATEGORIA_GATILHO}'
      BEGIN
        SELECT RAISE(ABORT, 'falha simulada na escrita da classificacao da ocorrencia (gatilho de teste)');
      END;
    `)
  }

  it('falha ANTES da regra ser tentada: nenhuma linha de regra aprendida é criada', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_GATILHO, subcategoria: SUBCATEGORIA_GATILHO }])
    const entidadeId = await confirmarPosicaoXp(opened.db, 'Nome Gatilho Ocorrencia', '31/03/2026')
    instalarGatilhoFalhaOcorrencia(opened.sqlite)

    await expect(corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeId, 0, CATEGORIA_GATILHO, SUBCATEGORIA_GATILHO)).rejects.toThrow(
      /falha simulada na escrita da classificacao da ocorrencia/
    )

    const identidade = identificarAtivo('Nome Gatilho Ocorrencia', 'posicao-xp')
    expect(await obterRegraAprendida(opened.db, identidade)).toBeNull()
    const linhasRegra = await opened.db.selectFrom('regra_aprendida_classificacao_patrimonial').select('id').execute()
    expect(linhasRegra).toHaveLength(0)
  })
})

describe('5) nova ocorrência equivalente recebe manual_aprendida / 6) nome igual em outra origem NÃO recebe', () => {
  it('5) XP + "Nome X" aprendida por A é aplicada automaticamente a uma NOVA ocorrência B da mesma origem', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    const entidadeA = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')
    await corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeA, 0, CATEGORIA_FII, SUBCATEGORIA_FII)

    const entidadeB = await confirmarPosicaoXp(opened.db, 'Nome X', '30/04/2026')
    const resultado = await aplicarClassificacaoPatrimonialPorRegra(opened.db, entidadeB)
    expect(resultado).toMatchObject({ tipo: 'aplicado', categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII, origem: 'manual_aprendida' })

    const linhaBruta = await lerLinhaClassificacaoBruta(opened.db, entidadeB)
    expect(linhaBruta?.origem).toBe('manual') // proveniência: origem continua 'manual', nunca 'regra'
    expect(linhaBruta?.regra_aprendida_patrimonial_id).not.toBeNull() // mas com proveniência rastreável (manual_aprendida)
  })

  it('6) mesmo nome em BTG Fundos (origemTipo diferente) NÃO recebe a regra aprendida por XP', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    const entidadeXp = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')
    await corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeXp, 0, CATEGORIA_FII, SUBCATEGORIA_FII)

    const entidadeBtgFundos = await confirmarPosicaoBtgFundos(opened.db, 'Nome X', 31)
    const resultado = await aplicarClassificacaoPatrimonialPorRegra(opened.db, entidadeBtgFundos)
    expect(resultado).toEqual({ tipo: 'nao_aplicado', motivo: 'sem_correspondencia' })

    const classificacao = await obterClassificacao(opened.db, entidadeBtgFundos)
    expect(classificacao.categoria).toBeNull()
  })
})

describe('7) identidade forte equivalente recebe a regra conforme contrato cross-fonte', () => {
  it('regra aprendida a partir de BTG Ações (código AAAA3) é aplicada a uma posição BTG Renda Fixa com o MESMO código', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_ACOES, subcategoria: SUBCATEGORIA_ACOES }])
    const entidadeAcoes = await confirmarPosicaoBtgAcoes(opened.db, 'AAAA3')
    await corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeAcoes, 0, CATEGORIA_ACOES, SUBCATEGORIA_ACOES)

    const entidadeRendaFixa = await confirmarPosicaoBtgRendaFixa(opened.db, 'AAAA3')
    const resultado = await aplicarClassificacaoPatrimonialPorRegra(opened.db, entidadeRendaFixa)
    expect(resultado).toMatchObject({ tipo: 'aplicado', categoria: CATEGORIA_ACOES, subcategoria: SUBCATEGORIA_ACOES, origem: 'manual_aprendida' })
  })
})

describe('8) manual da própria ocorrência vence regra aprendida', () => {
  it('correção direta na ocorrência substitui o valor que a regra aprendida teria aplicado, e passa a valer para o futuro', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [
      { categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII },
      { categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }
    ])
    const entidadeA = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')
    await corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeA, 0, CATEGORIA_FII, SUBCATEGORIA_FII)

    // B é confirmada e recebe manual_aprendida automaticamente (mesmo fluxo do teste 5).
    const entidadeB = await confirmarPosicaoXp(opened.db, 'Nome X', '30/04/2026')
    await aplicarClassificacaoPatrimonialPorRegra(opened.db, entidadeB)
    const classificacaoAntes = await obterClassificacao(opened.db, entidadeB)
    expect(classificacaoAntes).toMatchObject({ categoria: CATEGORIA_FII, versao: 1 })

    // Humano corrige B diretamente, com um valor DIFERENTE do que a regra aprendida daria.
    const correcao = await corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeB, 1, CATEGORIA_RF, SUBCATEGORIA_RF)
    expect(correcao).toMatchObject({ sucesso: true, classificacao: { versao: 2 } })

    const classificacaoDepois = await obterClassificacao(opened.db, entidadeB)
    expect(classificacaoDepois).toMatchObject({ categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF, versao: 2 })

    // Reaplicar a regra automática sobre B não faz nada — manual (qualquer sub-origem) já bloqueia.
    const reaplicacao = await aplicarClassificacaoPatrimonialPorRegra(opened.db, entidadeB)
    expect(reaplicacao).toEqual({ tipo: 'nao_aplicado', motivo: 'classificacao_manual_existente' })
  })
})

describe('9) regra aprendida vence regra estrutural/BDI', () => {
  it('BDI tem mapeamento para a mesma chave, mas a regra aprendida (mais precedente) é aplicada', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [
      { categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII },
      { categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }
    ])
    await importarMapeamentoAtivos(opened.db, [{ palavraChave: 'Nome X', categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }], [
      { categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII },
      { categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }
    ])

    const entidadeA = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')
    await corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeA, 0, CATEGORIA_FII, SUBCATEGORIA_FII)

    const entidadeB = await confirmarPosicaoXp(opened.db, 'Nome X', '30/04/2026')
    const resultado = await aplicarClassificacaoPatrimonialPorRegra(opened.db, entidadeB)
    // Regra aprendida (FII) vence BDI (RF), mesmo a BDI tendo mapeamento válido para a mesma chave.
    expect(resultado).toMatchObject({ tipo: 'aplicado', categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII, origem: 'manual_aprendida' })
  })
})

describe('10) regra desativada deixa de ser aplicada / 11) ausência de regra usa automática existente', () => {
  it('10) desativar a regra aprendida faz uma nova ocorrência cair para BDI em vez de manual_aprendida', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [
      { categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII },
      { categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }
    ])
    await importarMapeamentoAtivos(opened.db, [{ palavraChave: 'Nome X', categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }], [
      { categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII },
      { categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }
    ])

    const entidadeA = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')
    await corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeA, 0, CATEGORIA_FII, SUBCATEGORIA_FII)

    const { desativarRegraAprendida } = await import('../../app/persistence/repositorio-regra-aprendida-patrimonial.js')
    const identidade = identificarAtivo('Nome X', 'posicao-xp')
    const regraAntes = await obterRegraAprendida(opened.db, identidade)
    await desativarRegraAprendida(opened.db, identidade, regraAntes!.versao)

    const entidadeB = await confirmarPosicaoXp(opened.db, 'Nome X', '30/04/2026')
    const resultado = await aplicarClassificacaoPatrimonialPorRegra(opened.db, entidadeB)
    expect(resultado).toMatchObject({ tipo: 'aplicado', categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF, origem: 'bdi' })
  })

  it('11) sem nenhuma regra aprendida, uma posição com mapeamento BDI continua sendo classificada por BDI', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }])
    await importarMapeamentoAtivos(opened.db, [{ palavraChave: 'Nome Y', categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }], [
      { categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }
    ])
    const entidade = await confirmarPosicaoXp(opened.db, 'Nome Y', '31/03/2026')
    const resultado = await aplicarClassificacaoPatrimonialPorRegra(opened.db, entidade)
    expect(resultado).toMatchObject({ tipo: 'aplicado', categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF, origem: 'bdi' })
  })
})

describe('12) nenhuma reaplicação retroativa acontece', () => {
  it('uma posição já confirmada e SEM classificação permanece intocada depois que uma regra aprendida é criada para a mesma identidade', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])

    // A é confirmada primeiro e, sem regra/BDI disponível ainda, fica "sem classificação".
    const entidadeA = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')
    const resultadoAntesA = await aplicarClassificacaoPatrimonialPorRegra(opened.db, entidadeA)
    expect(resultadoAntesA).toEqual({ tipo: 'nao_aplicado', motivo: 'sem_correspondencia' })
    expect((await obterClassificacao(opened.db, entidadeA)).categoria).toBeNull()

    // B é confirmada depois, e sua correção manual cria a regra aprendida — nenhuma varredura
    // retroativa reaplica isso em A.
    const entidadeB = await confirmarPosicaoXp(opened.db, 'Nome X', '30/04/2026')
    await corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeB, 0, CATEGORIA_FII, SUBCATEGORIA_FII)

    const classificacaoA = await obterClassificacao(opened.db, entidadeA)
    expect(classificacaoA).toEqual({ tipoEconomico: null, categoria: null, subcategoria: null, carteira: null, versao: 0 })
  })
})

describe('13) repetição idempotente não cria histórico/versão artificial', () => {
  it('repetir a mesma correção (mesma categoria/subcategoria) não altera versão nem gera histórico novo, para a ocorrência nem para a regra', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    const entidadeId = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')

    const primeira = await corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeId, 0, CATEGORIA_FII, SUBCATEGORIA_FII)
    expect(primeira).toMatchObject({ sucesso: true, classificacao: { versao: 1, alterado: true }, regraAprendida: { versao: 1, alterado: true } })

    const repetida = await corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeId, 1, CATEGORIA_FII, SUBCATEGORIA_FII)
    expect(repetida).toMatchObject({ sucesso: true, classificacao: { versao: 1, alterado: false }, regraAprendida: { versao: 1, alterado: false } })

    const historicoOcorrencia = await opened.db.selectFrom('classificacao_historico').select('id').where('entidade_definitiva_id', '=', entidadeId).execute()
    expect(historicoOcorrencia).toHaveLength(2) // categoria + subcategoria, só da primeira chamada

    const identidade = identificarAtivo('Nome X', 'posicao-xp')
    const regra = await obterRegraAprendida(opened.db, identidade)
    const historicoRegra = await opened.db
      .selectFrom('regra_aprendida_classificacao_patrimonial_historico')
      .select('id')
      .where('regra_id', '=', regra!.id)
      .execute()
    expect(historicoRegra).toHaveLength(1)
  })
})

describe('14) conflito de versão não produz estado parcial', () => {
  it('versaoEsperada desatualizada é rejeitada sem tocar a ocorrência nem criar regra', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [
      { categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII },
      { categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }
    ])
    const entidadeId = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')
    await corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeId, 0, CATEGORIA_FII, SUBCATEGORIA_FII)

    const resultado = await corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeId, 0, CATEGORIA_RF, SUBCATEGORIA_RF)
    expect(resultado).toEqual({ sucesso: false, motivo: 'conflito_versao' })

    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toMatchObject({ categoria: CATEGORIA_FII, versao: 1 })

    const identidade = identificarAtivo('Nome X', 'posicao-xp')
    const regra = await obterRegraAprendida(opened.db, identidade)
    expect(regra).toMatchObject({ categoria: CATEGORIA_FII, versao: 1 }) // regra nunca tocada pela tentativa rejeitada
  })
})

describe('15) close/reopen mantém o aprendizado funcionando', () => {
  it('a regra aprendida antes do fechamento continua sendo aplicada a novas ocorrências depois de reabrir', async () => {
    const dbPath = path.join(tempDir, 'closereopen.db')
    await closeDatabase(opened)
    opened = openDatabase(dbPath)

    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    const entidadeA = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')
    await corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeA, 0, CATEGORIA_FII, SUBCATEGORIA_FII)
    await closeDatabase(opened)

    opened = openDatabase(dbPath)
    const entidadeB = await confirmarPosicaoXp(opened.db, 'Nome X', '30/04/2026')
    const resultado = await aplicarClassificacaoPatrimonialPorRegra(opened.db, entidadeB)
    expect(resultado).toMatchObject({ tipo: 'aplicado', categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII, origem: 'manual_aprendida' })
  })
})

describe('16) nenhuma classificação aprendida cruza origem por fallback/SQL indevido', () => {
  it('duas fontes com o mesmo nome livre permanecem isoladas de ponta a ponta (tabela de regra + classificação final de cada ocorrência)', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [
      { categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII },
      { categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }
    ])
    const entidadeXp = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')
    await corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeXp, 0, CATEGORIA_FII, SUBCATEGORIA_FII)

    const entidadeBtgFundos = await confirmarPosicaoBtgFundos(opened.db, 'Nome X', 31)
    await corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeBtgFundos, 0, CATEGORIA_RF, SUBCATEGORIA_RF)

    // Tabela de regra: duas linhas distintas, nunca fundidas por origem_tipo.
    const linhasRegra = await opened.db
      .selectFrom('regra_aprendida_classificacao_patrimonial')
      .select(['origem_tipo', 'categoria'])
      .where('chave_normalizada', '=', 'nome x')
      .orderBy('origem_tipo', 'asc')
      .execute()
    expect(linhasRegra).toEqual([
      { origem_tipo: 'posicao-btg-fundos', categoria: CATEGORIA_RF },
      { origem_tipo: 'posicao-xp', categoria: CATEGORIA_FII }
    ])

    // Classificação final de cada ocorrência permanece a que cada uma corrigiu — nunca a da outra.
    expect((await obterClassificacao(opened.db, entidadeXp)).categoria).toBe(CATEGORIA_FII)
    expect((await obterClassificacao(opened.db, entidadeBtgFundos)).categoria).toBe(CATEGORIA_RF)

    // Novas ocorrências de cada origem recebem SÓ a regra da própria origem.
    const novaXp = await confirmarPosicaoXp(opened.db, 'Nome X', '31/05/2026')
    const novaBtgFundos = await confirmarPosicaoBtgFundos(opened.db, 'Nome X', 30)
    expect(await aplicarClassificacaoPatrimonialPorRegra(opened.db, novaXp)).toMatchObject({ categoria: CATEGORIA_FII })
    expect(await aplicarClassificacaoPatrimonialPorRegra(opened.db, novaBtgFundos)).toMatchObject({ categoria: CATEGORIA_RF })
  })
})

describe('Validação — categoria/subcategoria inválida é rejeitada sem tocar a ocorrência', () => {
  it('categoria fora da taxonomia patrimonial é rejeitada, nada é escrito', async () => {
    const entidadeId = await confirmarPosicaoXp(opened.db, 'Nome X', '31/03/2026')
    await expect(corrigirClassificacaoPatrimonialComAprendizado(opened.db, entidadeId, 0, 'Categoria Inventada', 'Sub Inventada')).rejects.toBeInstanceOf(
      RegraAprendidaInvalidaError
    )
    const classificacao = await obterClassificacao(opened.db, entidadeId)
    expect(classificacao).toEqual({ tipoEconomico: null, categoria: null, subcategoria: null, carteira: null, versao: 0 })
  })
})

describe('Escopo — só se aplica a Posição, nunca a Transacao/Despesas', () => {
  it('entidade que não é posição devolve nao_e_posicao, sem escrever nada', async () => {
    const { construirBancoASintetico, LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1 } = await import('../unit/ingestion/banco-a/fixtures.js')
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1])
    await criarProcessadorComPersistencia(opened.db)(bytes)
    const item = (await buscarItensPropostos(opened.db))[0]!
    const resultado = await confirmarItem(opened.db, item.itemPropostoId)
    if (!resultado.confirmado) throw new Error('setup de teste falhou')

    const resultadoCorrecao = await corrigirClassificacaoPatrimonialComAprendizado(opened.db, resultado.entidadeId, 0, CATEGORIA_FII, SUBCATEGORIA_FII)
    expect(resultadoCorrecao).toEqual({ sucesso: false, motivo: 'nao_e_posicao' })
    expect((await obterClassificacao(opened.db, resultado.entidadeId)).categoria).toBeNull()
  })
})

