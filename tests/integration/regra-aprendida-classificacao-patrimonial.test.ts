import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { identificarAtivo } from '../../app/domain/identidade-ativo.js'
import { resolverRegraAprendida } from '../../app/domain/aprendizado-classificacao-patrimonial.js'
import {
  registrarRegraAprendida,
  desativarRegraAprendida,
  obterRegraAprendida,
  listarRegrasAprendidasAtivas,
  RegraAprendidaInvalidaError
} from '../../app/persistence/repositorio-regra-aprendida-patrimonial.js'

/**
 * Persistência das regras aprendidas de classificação patrimonial. Isolada: não conecta a
 * `corrigirClassificacao`/`Patrimonio.tsx` — só prova que a persistência da
 * regra aprendida por identidade (forte vs. nome livre + origemTipo) é
 * determinística, auditável, idempotente, concorrente com versionamento
 * otimista e nunca vaza escopo entre fontes.
 */

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-regra-aprendida-patrimonial-'))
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
const CATEGORIA_ACOES = 'Renda Variável'
const SUBCATEGORIA_ACOES = 'Ações Brasil'
const CATEGORIA_RF = 'Renda Fixa'
const SUBCATEGORIA_RF = 'CDB'

async function seedTaxonomiaPatrimonial(db: OpenedDatabase['db'], pares: Array<{ categoria: string; subcategoria: string }>): Promise<void> {
  const agora = new Date().toISOString()
  for (const par of pares) {
    await db
      .insertInto('categoria_taxonomia_patrimonial')
      .values({ categoria: par.categoria, subcategoria: par.subcategoria, criado_em: agora })
      .onConflict((oc) => oc.columns(['categoria', 'subcategoria']).doNothing())
      .execute()
  }
}

describe('1) criar regra por nome livre', () => {
  it('registra a primeira regra (versaoEsperada=0) e cria a linha ativa', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    const identidade = identificarAtivo('Nome X', 'posicao-xp')
    const resultado = await registrarRegraAprendida(opened.db, identidade, 0, CATEGORIA_FII, SUBCATEGORIA_FII)
    expect(resultado).toEqual({ sucesso: true, regraId: expect.any(Number), versao: 1, alterado: true })

    const regra = await obterRegraAprendida(opened.db, identidade)
    expect(regra).toEqual({ id: (resultado as { regraId: number }).regraId, categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII, estado: 'ativa', versao: 1 })
  })
})

describe('2) mesma origem + mesma chave encontra a regra / 3) origem diferente não encontra', () => {
  it('mesma origem + mesma chave (normalizada) encontra a regra', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    await registrarRegraAprendida(opened.db, identificarAtivo('Nome X', 'posicao-xp'), 0, CATEGORIA_FII, SUBCATEGORIA_FII)

    const busca = await obterRegraAprendida(opened.db, identificarAtivo('  nome x  ', 'posicao-xp'))
    expect(busca).toMatchObject({ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII, estado: 'ativa' })
  })

  it('outra origem + mesma chave NÃO encontra (nome livre escopado por origemTipo)', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    await registrarRegraAprendida(opened.db, identificarAtivo('Nome X', 'posicao-xp'), 0, CATEGORIA_FII, SUBCATEGORIA_FII)

    const busca = await obterRegraAprendida(opened.db, identificarAtivo('Nome X', 'posicao-btg-fundos'))
    expect(busca).toBeNull()
  })
})

describe('4) regra por identidade forte é recuperada conforme contrato cross-fonte', () => {
  it('código B3 registrado via posicao-btg é encontrado via posicao-btg-renda-fixa (mesmo código)', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_ACOES, subcategoria: SUBCATEGORIA_ACOES }])
    await registrarRegraAprendida(opened.db, identificarAtivo('AAAA3', 'posicao-btg'), 0, CATEGORIA_ACOES, SUBCATEGORIA_ACOES)

    const busca = await obterRegraAprendida(opened.db, identificarAtivo('AAAA3', 'posicao-btg-renda-fixa'))
    expect(busca).toMatchObject({ categoria: CATEGORIA_ACOES, subcategoria: SUBCATEGORIA_ACOES, estado: 'ativa' })
  })
})

describe('5/6) atualizar classificação cria histórico, sem apagar o anterior', () => {
  it('duas correções sucessivas produzem duas linhas de histórico, cada uma com anterior→novo corretos', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [
      { categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII },
      { categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }
    ])
    const identidade = identificarAtivo('Nome X', 'posicao-xp')
    const primeira = await registrarRegraAprendida(opened.db, identidade, 0, CATEGORIA_FII, SUBCATEGORIA_FII)
    expect(primeira).toMatchObject({ sucesso: true, versao: 1 })

    const segunda = await registrarRegraAprendida(opened.db, identidade, 1, CATEGORIA_RF, SUBCATEGORIA_RF)
    expect(segunda).toMatchObject({ sucesso: true, versao: 2 })

    const historico = await opened.db
      .selectFrom('regra_aprendida_classificacao_patrimonial_historico')
      .select(['categoria_anterior', 'categoria_novo'])
      .orderBy('id', 'asc')
      .execute()
    expect(historico).toHaveLength(2)
    expect(historico[0]).toEqual({ categoria_anterior: null, categoria_novo: CATEGORIA_FII })
    expect(historico[1]).toEqual({ categoria_anterior: CATEGORIA_FII, categoria_novo: CATEGORIA_RF })
  })
})

describe('7) repetição idempotente do mesmo valor não cria histórico/versão artificial', () => {
  it('repetir exatamente a mesma categoria/subcategoria mantém versão e não gera histórico novo', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    const identidade = identificarAtivo('Nome X', 'posicao-xp')
    await registrarRegraAprendida(opened.db, identidade, 0, CATEGORIA_FII, SUBCATEGORIA_FII)

    const repetida = await registrarRegraAprendida(opened.db, identidade, 1, CATEGORIA_FII, SUBCATEGORIA_FII)
    expect(repetida).toEqual({ sucesso: true, regraId: expect.any(Number), versao: 1, alterado: false })

    const historico = await opened.db.selectFrom('regra_aprendida_classificacao_patrimonial_historico').select('id').execute()
    expect(historico).toHaveLength(1)
  })
})

describe('8) conflito de versão é rejeitado', () => {
  it('versaoEsperada desatualizada devolve conflito_versao, sem aplicar nem gerar histórico', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [
      { categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII },
      { categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }
    ])
    const identidade = identificarAtivo('Nome X', 'posicao-xp')
    await registrarRegraAprendida(opened.db, identidade, 0, CATEGORIA_FII, SUBCATEGORIA_FII)

    const resultado = await registrarRegraAprendida(opened.db, identidade, 0, CATEGORIA_RF, SUBCATEGORIA_RF)
    expect(resultado).toEqual({ sucesso: false, motivo: 'conflito_versao' })

    const regra = await obterRegraAprendida(opened.db, identidade)
    expect(regra).toMatchObject({ categoria: CATEGORIA_FII, versao: 1 })
    const historico = await opened.db.selectFrom('regra_aprendida_classificacao_patrimonial_historico').select('id').execute()
    expect(historico).toHaveLength(1)
  })
})

describe('9) concorrência real com Promise.all', () => {
  it('duas criações concorrentes (mesma identidade, versaoEsperada=0): só uma vence, a outra recebe conflito_versao', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [
      { categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII },
      { categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }
    ])
    const identidade = identificarAtivo('Nome X', 'posicao-xp')

    const [a, b] = await Promise.all([
      registrarRegraAprendida(opened.db, identidade, 0, CATEGORIA_FII, SUBCATEGORIA_FII),
      registrarRegraAprendida(opened.db, identidade, 0, CATEGORIA_RF, SUBCATEGORIA_RF)
    ])
    const resultados = [a, b]
    const sucessos = resultados.filter((r) => r.sucesso)
    const conflitos = resultados.filter((r) => !r.sucesso)
    expect(sucessos).toHaveLength(1)
    expect(conflitos).toHaveLength(1)
    expect(conflitos[0]).toEqual({ sucesso: false, motivo: 'conflito_versao' })

    const historico = await opened.db.selectFrom('regra_aprendida_classificacao_patrimonial_historico').select('id').execute()
    expect(historico).toHaveLength(1) // só o vencedor grava histórico
  })
})

describe('10) rollback real com falha induzida via gatilho SQLite real (sem mock)', () => {
  const CATEGORIA_GATILHO = 'CATEGORIA_GATILHO_TESTE'
  const SUBCATEGORIA_GATILHO = 'SUBCATEGORIA_GATILHO_TESTE'

  function instalarGatilhoFalhaHistorico(sqlite: OpenedDatabase['sqlite']): void {
    sqlite.exec(`
      CREATE TRIGGER falha_simulada_regra_aprendida_historico
      BEFORE INSERT ON regra_aprendida_classificacao_patrimonial_historico
      WHEN NEW.categoria_novo = '${CATEGORIA_GATILHO}'
      BEGIN
        SELECT RAISE(ABORT, 'falha simulada na escrita de historico (gatilho de teste)');
      END;
    `)
  }

  it('falha SQL real no INSERT de histórico reverte também o INSERT/UPDATE da linha atual — nada fica commitado', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_GATILHO, subcategoria: SUBCATEGORIA_GATILHO }])
    instalarGatilhoFalhaHistorico(opened.sqlite)

    const identidade = identificarAtivo('Nome Gatilho', 'posicao-xp')
    await expect(registrarRegraAprendida(opened.db, identidade, 0, CATEGORIA_GATILHO, SUBCATEGORIA_GATILHO)).rejects.toThrow(
      /falha simulada na escrita de historico/
    )

    // Nem a linha "atual" nem o histórico ficaram — a transação inteira reverteu.
    expect(await obterRegraAprendida(opened.db, identidade)).toBeNull()
    const linhas = await opened.db.selectFrom('regra_aprendida_classificacao_patrimonial').select('id').execute()
    expect(linhas).toHaveLength(0)
  })

  it('falha SQL real numa CORREÇÃO (linha já existente) reverte para o valor ANTERIOR, nunca aplica o novo', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [
      { categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII },
      { categoria: CATEGORIA_GATILHO, subcategoria: SUBCATEGORIA_GATILHO }
    ])
    const identidade = identificarAtivo('Nome Gatilho 2', 'posicao-xp')
    const primeira = await registrarRegraAprendida(opened.db, identidade, 0, CATEGORIA_FII, SUBCATEGORIA_FII)
    expect(primeira).toMatchObject({ sucesso: true, versao: 1 })

    instalarGatilhoFalhaHistorico(opened.sqlite)
    await expect(registrarRegraAprendida(opened.db, identidade, 1, CATEGORIA_GATILHO, SUBCATEGORIA_GATILHO)).rejects.toThrow(
      /falha simulada na escrita de historico/
    )

    const regra = await obterRegraAprendida(opened.db, identidade)
    expect(regra).toMatchObject({ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII, versao: 1 })
    const historico = await opened.db.selectFrom('regra_aprendida_classificacao_patrimonial_historico').select('categoria_novo').execute()
    expect(historico).toEqual([{ categoria_novo: CATEGORIA_FII }])
  })
})

describe('11/12) desativação preserva histórico e regra desativada não é usada pelo resolver', () => {
  it('desativar preserva categoria/subcategoria e histórico anterior, nunca DELETE físico', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    const identidade = identificarAtivo('Nome X', 'posicao-xp')
    await registrarRegraAprendida(opened.db, identidade, 0, CATEGORIA_FII, SUBCATEGORIA_FII)

    const resultado = await desativarRegraAprendida(opened.db, identidade, 1)
    expect(resultado).toEqual({ sucesso: true, regraId: expect.any(Number), versao: 2, alterado: true })

    const regra = await obterRegraAprendida(opened.db, identidade)
    expect(regra).toMatchObject({ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII, estado: 'desativada', versao: 2 })

    const historico = await opened.db
      .selectFrom('regra_aprendida_classificacao_patrimonial_historico')
      .select(['estado_anterior', 'estado_novo'])
      .orderBy('id', 'asc')
      .execute()
    expect(historico).toEqual([
      { estado_anterior: null, estado_novo: 'ativa' },
      { estado_anterior: 'ativa', estado_novo: 'desativada' }
    ])

    // A linha continua fisicamente presente — nunca removida.
    const linhas = await opened.db.selectFrom('regra_aprendida_classificacao_patrimonial').select('id').execute()
    expect(linhas).toHaveLength(1)
  })

  it('regra desativada não aparece em listarRegrasAprendidasAtivas nem é encontrada pelo resolver', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    const identidade = identificarAtivo('Nome X', 'posicao-xp')
    await registrarRegraAprendida(opened.db, identidade, 0, CATEGORIA_FII, SUBCATEGORIA_FII)
    await desativarRegraAprendida(opened.db, identidade, 1)

    const ativas = await listarRegrasAprendidasAtivas(opened.db)
    expect(ativas).toHaveLength(0)
    expect(resolverRegraAprendida(identidade, ativas)).toEqual({ tipo: 'sem_correspondencia' })
  })

  it('desativar identidade inexistente é rejeitado explicitamente', async () => {
    const identidade = identificarAtivo('Nunca Existiu', 'posicao-xp')
    const resultado = await desativarRegraAprendida(opened.db, identidade, 0)
    expect(resultado).toEqual({ sucesso: false, motivo: 'inexistente' })
  })
})

describe('13) categoria/subcategoria inválida é rejeitada', () => {
  it('categoria fora da taxonomia patrimonial existente é rejeitada, nenhuma linha criada', async () => {
    const identidade = identificarAtivo('Nome X', 'posicao-xp')
    await expect(registrarRegraAprendida(opened.db, identidade, 0, 'Categoria Inventada', 'Subcategoria Inventada')).rejects.toBeInstanceOf(
      RegraAprendidaInvalidaError
    )
    expect(await obterRegraAprendida(opened.db, identidade)).toBeNull()
  })

  it('par categoria/subcategoria inválido (subcategoria certa, categoria errada) também é rejeitado', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    const identidade = identificarAtivo('Nome X', 'posicao-xp')
    await expect(registrarRegraAprendida(opened.db, identidade, 0, CATEGORIA_RF, SUBCATEGORIA_FII)).rejects.toBeInstanceOf(RegraAprendidaInvalidaError)
    expect(await obterRegraAprendida(opened.db, identidade)).toBeNull()
  })
})

describe('14) close/reopen preserva regra e histórico', () => {
  it('estado atual e histórico permanecem após fechar e reabrir o banco', async () => {
    const dbPath = path.join(tempDir, 'closereopen.db')
    await closeDatabase(opened)
    opened = openDatabase(dbPath)

    await seedTaxonomiaPatrimonial(opened.db, [
      { categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII },
      { categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }
    ])
    const identidade = identificarAtivo('Nome X', 'posicao-xp')
    await registrarRegraAprendida(opened.db, identidade, 0, CATEGORIA_FII, SUBCATEGORIA_FII)
    await registrarRegraAprendida(opened.db, identidade, 1, CATEGORIA_RF, SUBCATEGORIA_RF)
    await closeDatabase(opened)

    opened = openDatabase(dbPath)
    const regra = await obterRegraAprendida(opened.db, identidade)
    expect(regra).toMatchObject({ categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF, versao: 2 })
    const historico = await opened.db.selectFrom('regra_aprendida_classificacao_patrimonial_historico').select('id').execute()
    expect(historico).toHaveLength(2)
  })
})

describe('15) duas fontes com mesmo nome permanecem independentes após reload', () => {
  it('XP + "Nome X" e BTG Fundos + "Nome X" continuam regras distintas após fechar/reabrir', async () => {
    const dbPath = path.join(tempDir, 'duas-fontes.db')
    await closeDatabase(opened)
    opened = openDatabase(dbPath)

    await seedTaxonomiaPatrimonial(opened.db, [
      { categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII },
      { categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }
    ])
    const identidadeXp = identificarAtivo('Nome X', 'posicao-xp')
    const identidadeBtgFundos = identificarAtivo('Nome X', 'posicao-btg-fundos')
    await registrarRegraAprendida(opened.db, identidadeXp, 0, CATEGORIA_FII, SUBCATEGORIA_FII)
    await registrarRegraAprendida(opened.db, identidadeBtgFundos, 0, CATEGORIA_RF, SUBCATEGORIA_RF)
    await closeDatabase(opened)

    opened = openDatabase(dbPath)
    const regraXp = await obterRegraAprendida(opened.db, identidadeXp)
    const regraBtgFundos = await obterRegraAprendida(opened.db, identidadeBtgFundos)
    expect(regraXp).toMatchObject({ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII })
    expect(regraBtgFundos).toMatchObject({ categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF })

    const ativas = await listarRegrasAprendidasAtivas(opened.db)
    expect(ativas).toHaveLength(2)
    expect(resolverRegraAprendida(identidadeXp, ativas)).toMatchObject({ tipo: 'correspondencia_unica', categoria: CATEGORIA_FII })
    expect(resolverRegraAprendida(identidadeBtgFundos, ativas)).toMatchObject({ tipo: 'correspondencia_unica', categoria: CATEGORIA_RF })
  })
})

describe('Auditoria — nenhuma chave de nome livre escapa do escopo origemTipo (SQL bruto, sem passar pelo domínio)', () => {
  it('duas linhas com a MESMA chave_normalizada e origem_tipo diferente coexistem como linhas distintas (UNIQUE nunca as funde)', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [
      { categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII },
      { categoria: CATEGORIA_RF, subcategoria: SUBCATEGORIA_RF }
    ])
    await registrarRegraAprendida(opened.db, identificarAtivo('Nome X', 'posicao-xp'), 0, CATEGORIA_FII, SUBCATEGORIA_FII)
    await registrarRegraAprendida(opened.db, identificarAtivo('Nome X', 'posicao-btg-fundos'), 0, CATEGORIA_RF, SUBCATEGORIA_RF)

    const linhasBrutas = await opened.db
      .selectFrom('regra_aprendida_classificacao_patrimonial')
      .select(['chave_normalizada', 'origem_tipo', 'categoria'])
      .where('chave_normalizada', '=', 'nome x')
      .orderBy('origem_tipo', 'asc')
      .execute()
    expect(linhasBrutas).toEqual([
      { chave_normalizada: 'nome x', origem_tipo: 'posicao-btg-fundos', categoria: CATEGORIA_RF },
      { chave_normalizada: 'nome x', origem_tipo: 'posicao-xp', categoria: CATEGORIA_FII }
    ])
  })

  it('CHECK estrutural rejeita identidade forte com origem_tipo não-vazio (nunca escopa forte por origemTipo)', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_ACOES, subcategoria: SUBCATEGORIA_ACOES }])
    const agora = new Date().toISOString()
    expect(() =>
      opened.sqlite
        .prepare(
          `INSERT INTO regra_aprendida_classificacao_patrimonial
           (tipo_identidade, chave_normalizada, origem_tipo, categoria, subcategoria, estado, versao, criado_em, atualizado_em)
           VALUES ('forte', 'aaaa3', 'posicao-btg', ?, ?, 'ativa', 1, ?, ?)`
        )
        .run(CATEGORIA_ACOES, SUBCATEGORIA_ACOES, agora, agora)
    ).toThrow(/CHECK constraint failed/)
  })

  it('CHECK estrutural rejeita identidade nome livre com origem_tipo vazio (nunca perde o escopo)', async () => {
    await seedTaxonomiaPatrimonial(opened.db, [{ categoria: CATEGORIA_FII, subcategoria: SUBCATEGORIA_FII }])
    const agora = new Date().toISOString()
    expect(() =>
      opened.sqlite
        .prepare(
          `INSERT INTO regra_aprendida_classificacao_patrimonial
           (tipo_identidade, chave_normalizada, origem_tipo, categoria, subcategoria, estado, versao, criado_em, atualizado_em)
           VALUES ('nome_livre', 'nome x', '', ?, ?, 'ativa', 1, ?, ?)`
        )
        .run(CATEGORIA_FII, SUBCATEGORIA_FII, agora, agora)
    ).toThrow(/CHECK constraint failed/)
  })

  it('FK composta rejeita categoria/subcategoria fora da taxonomia mesmo via SQL bruto (defesa em profundidade)', async () => {
    const agora = new Date().toISOString()
    expect(() =>
      opened.sqlite
        .prepare(
          `INSERT INTO regra_aprendida_classificacao_patrimonial
           (tipo_identidade, chave_normalizada, origem_tipo, categoria, subcategoria, estado, versao, criado_em, atualizado_em)
           VALUES ('nome_livre', 'nome x', 'posicao-xp', 'Categoria Inventada', 'Sub Inventada', 'ativa', 1, ?, ?)`
        )
        .run(agora, agora)
    ).toThrow(/FOREIGN KEY constraint failed/)
  })
})
