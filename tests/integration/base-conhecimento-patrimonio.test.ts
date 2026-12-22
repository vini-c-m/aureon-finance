import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { aplicarClassificacaoPatrimonialPorRegra, reavaliarClassificacaoPatrimonial } from '../../app/application/classificar-posicao-por-regra.js'
import { corrigirClassificacao, obterOrigemClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { montarBaseConhecimento, type FontesBaseConhecimento } from '../../app/domain/base-conhecimento.js'
import { gerarChaveCifraBase, gerarParAssinaturaBase, selarPacoteBase } from '../../app/secrets/pacote-base-conhecimento.js'
import { criarArmazemChaveBaseLocal } from '../../app/secrets/chave-base-local.js'
import type { ProtetorLocal } from '../../app/secrets/chaves-base-conhecimento-dev.js'
import { lerChavesPublicasConfiaveis, serializarChavesPublicas } from '../../app/secrets/chaves-publicas-base.js'
import { instalarBaseDisponivel, reverterBaseServico, type DependenciasBase } from '../../app/application/base-conhecimento-servico.js'
import { listarEstruturalBaseAtivo } from '../../app/persistence/repositorio-base-conhecimento.js'
import { garantirTaxonomiaPadrao } from '../../app/application/taxonomia-padrao.js'

/**
 * Classificação patrimonial com a base de conhecimento: catálogo de ativos + classes ESTRUTURAIS (código B3, bloco do documento, indexador
 * do Tesouro) cujo par vem do catálogo do próprio usuário. Banco descartável e posições 100% sintéticas. O motor real é quem classifica.
 */
let tempDir: string
let pastaPacotes: string
let opened: OpenedDatabase
let seq = 0
const protetorFalso: ProtetorLocal = { proteger: (d) => Uint8Array.from(d, (b) => b ^ 0x5a), desproteger: (d) => Uint8Array.from(d, (b) => b ^ 0x5a) }

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-base-patr-'))
  pastaPacotes = path.join(tempDir, 'pacotes')
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  try {
    if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (e) {
    console.warn('[teste] não foi possível limpar ' + tempDir + ': ' + (e as Error).message)
  }
})

const RV = 'Renda Variável'
const RF = 'Renda Fixa'
function fontes(catalogo: Array<[string, string, string]>): FontesBaseConhecimento {
  return {
    despesas: { planoDeContas: [], tabRegras: [], historico: [], regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [] },
    patrimonio: {
      taxonomia: [
        { categoria: RV, subcategoria: 'Ações Brasil' },
        { categoria: RV, subcategoria: 'Internacional' },
        { categoria: RV, subcategoria: 'Fundo Imobiliário' },
        { categoria: RF, subcategoria: 'Pós-Fixada' },
        { categoria: RF, subcategoria: 'Inflação' }
      ],
      mapeamentoAtivos: catalogo.map(([palavraChave, categoria, subcategoria]) => ({ palavraChave, categoria, subcategoria }))
    }
  }
}

const CATALOGO: Array<[string, string, string]> = [
  ['ACME3', RV, 'Ações Brasil'],
  ['ACME4', RV, 'Ações Brasil'],
  ['OUTR34', RV, 'Internacional'],
  ['BDRX32', RV, 'Internacional'],
  ['FIIA11', RV, 'Fundo Imobiliário'],
  ['FIIB11', RV, 'Fundo Imobiliário'],
  ['Tesouro Selic 2029', RF, 'Pós-Fixada']
]

function instalarPacote(f: FontesBaseConhecimento, versao = 1): { dep: DependenciasBase; chaveInformada: ReturnType<typeof gerarChaveCifraBase> } {
  const chaveCifra = gerarChaveCifraBase()
  const par = gerarParAssinaturaBase()
  const { conteudo } = montarBaseConhecimento(f)
  mkdirSync(pastaPacotes, { recursive: true })
  writeFileSync(path.join(pastaPacotes, `base-v${versao}.aureonpack`), selarPacoteBase({ conteudo, versaoBase: versao, chaveCifra, chaveAssinatura: par.privada }))
  writeFileSync(path.join(pastaPacotes, 'chaves-publicas.json'), serializarChavesPublicas([par.publica]))
  return {
    chaveInformada: chaveCifra,
    dep: {
      db: opened.db,
      diretoriosPacotes: [pastaPacotes],
      chavesPublicas: () => lerChavesPublicasConfiaveis([pastaPacotes]),
      armazemChave: criarArmazemChaveBaseLocal({ LOCALAPPDATA: path.join(tempDir, 'AppData') }, protetorFalso)
    }
  }
}

/** Posição confirmada sintética (entidade 'posicao-observada'). */
function posicao(origemTipo: 'posicao-btg' | 'posicao-ativos' | 'posicao-xp', chave: string, classe: string): number {
  const agora = '2026-03-01T00:00:00.000Z'
  const doc = `doc-patr-${++seq}`
  opened.sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run(doc, agora, `${doc}.xlsx`)
  const proc = Number(opened.sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'x', 'posicao', 1, ?)").run(doc, agora).lastInsertRowid)
  const reg = Number(opened.sqlite.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'x', 0, '{}', '{}', ?)").run(proc, agora).lastInsertRowid)
  const item = Number(opened.sqlite.prepare('INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, ?, ?, ?)').run(reg, origemTipo, '{}', agora).lastInsertRowid)
  const payload =
    origemTipo === 'posicao-ativos'
      ? { ativo: chave, quantidade: 10, precoMedioCentavos: null, precoAquisicaoCentavos: null, operacao: null, corretora: null, opcao: null, valorInvestidoCentavos: 1000, precoAtualCentavos: null, ganhoCentavos: 0, percentualGanho: 0, setor: classe }
      : { codigoAtivo: chave, nomeAtivo: chave, classeAtivo: classe, quantidade: 10, precoFechamentoCentavos: 100, precoMedioCentavos: null }
  return Number(opened.sqlite.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'posicao-observada', 1000, ?, ?, 2026, 3)").run(item, JSON.stringify(payload), agora).lastInsertRowid)
}
const classif = (id: number) =>
  opened.sqlite.prepare('SELECT categoria, subcategoria, origem, regra_base_id, regra_base_versao, mapeamento_ativo_id FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id) as
    | { categoria: string | null; subcategoria: string | null; origem: string | null; regra_base_id: number | null; regra_base_versao: number | null; mapeamento_ativo_id: number | null }
    | undefined
const alvo = (id: number) => (classif(id)?.categoria ? `${classif(id)!.categoria}/${classif(id)!.subcategoria}` : null)

describe('Classes estruturais derivadas do catálogo do usuário', () => {
  it('só entram classes com unanimidade no catálogo; o par vem do usuário, nunca do código', async () => {
    const { dep, chaveInformada } = instalarPacote(fontes(CATALOGO))
    expect(await instalarBaseDisponivel(dep, { chaveInformada })).toMatchObject({ resultado: 'instalada' })
    const mapa = await listarEstruturalBaseAtivo(opened.db)
    expect(mapa.get('acao-brasil')).toMatchObject({ categoria: RV, subcategoria: 'Ações Brasil' })
    expect(mapa.get('bdr')).toMatchObject({ categoria: RV, subcategoria: 'Internacional' })
    expect(mapa.get('tesouro-selic')).toMatchObject({ categoria: RF, subcategoria: 'Pós-Fixada' })
    expect(mapa.has('tesouro-ipca')).toBe(false) // sem evidência no catálogo
    expect(mapa.has('tesouro-pre')).toBe(false)
  })

  it('classe com pares divergentes no catálogo vira conflito e NÃO é estrutural', async () => {
    const { conteudo } = montarBaseConhecimento(fontes([...CATALOGO, ['ACME5', RV, 'Internacional']]))
    expect(conteudo.patrimonio.estrutural.some((e) => e.classe === 'acao-brasil')).toBe(false)
    expect(conteudo.conflitos).toContainEqual({ dominio: 'patrimonio', tipo: 'estrutural_divergente', classe: 'acao-brasil', alvos: [{ categoria: RV, subcategoria: 'Ações Brasil' }, { categoria: RV, subcategoria: 'Internacional' }] })
  })

  it('a taxonomia patrimonial da base entra na persistida (FK da regra aprendida), sem duplicar na reinstalação', async () => {
    const { dep, chaveInformada } = instalarPacote(fontes(CATALOGO))
    await instalarBaseDisponivel(dep, { chaveInformada })
    const n = () => (opened.sqlite.prepare('SELECT COUNT(*) n FROM categoria_taxonomia_patrimonial WHERE categoria IN (?, ?) AND subcategoria IN (?, ?, ?)').get(RV, RF, 'Ações Brasil', 'Internacional', 'Pós-Fixada') as { n: number }).n
    const depois = n()
    expect(depois).toBeGreaterThanOrEqual(3)
    await instalarBaseDisponivel(dep)
    expect(n()).toBe(depois)
  })
})

describe('Posições já importadas são reavaliadas na instalação, na atualização e na reversão', () => {
  it('catálogo, classe estrutural (bloco/código/indexador) e o que fica sem classificação', async () => {
    const catalogada = posicao('posicao-ativos', 'ACME3', 'Consumo')
    const acaoSoPorCodigo = posicao('posicao-btg', 'ZZZZ3', 'Ações')
    const bdrPorBloco = posicao('posicao-btg', 'YYYY34', 'BDR')
    const fiiNaoCatalogado = posicao('posicao-btg', 'KKKK11', 'Fundos Listados')
    const etf = posicao('posicao-btg', 'WWWW11', 'ETF')
    const tesouroSelic = posicao('posicao-ativos', 'Tesouro Selic 2035', 'Tesouro Direto')
    const tesouroIpca = posicao('posicao-ativos', 'Tesouro IPCA 2035', 'Tesouro Direto')
    const opcao = posicao('posicao-ativos', 'BBASA301', 'Opção')
    const { dep, chaveInformada } = instalarPacote(fontes(CATALOGO))

    const r = await instalarBaseDisponivel(dep, { chaveInformada })
    expect(r).toMatchObject({ resultado: 'instalada', falhas: 0, posicoesReavaliadas: 5 })
    expect(alvo(catalogada)).toBe(`${RV}/Ações Brasil`)
    expect(classif(catalogada)).toMatchObject({ origem: 'regra', regra_base_versao: 1, mapeamento_ativo_id: null })
    expect(alvo(acaoSoPorCodigo)).toBe(`${RV}/Ações Brasil`)
    expect(alvo(bdrPorBloco)).toBe(`${RV}/Internacional`)
    expect(alvo(tesouroSelic)).toBe(`${RF}/Pós-Fixada`)
    expect(alvo(opcao)).toBe('Renda Variável/Opções')
    // sem regra segura: ficam para decisão
    expect(alvo(fiiNaoCatalogado)).toBeNull()
    expect(alvo(etf)).toBeNull()
    expect(alvo(tesouroIpca)).toBeNull()
  })

  it('idempotente; decisão manual nunca é tocada; reversão retira só o que a base sustentava', async () => {
    const manual = posicao('posicao-btg', 'ZZZZ3', 'Ações')
    const origem = await obterOrigemClassificacao(opened.db, manual)
    await corrigirClassificacao(opened.db, manual, origem.versao, { categoria: { acao: 'definir', valor: 'Alternativo' }, subcategoria: { acao: 'definir', valor: 'Outros' } }, { origem: 'manual' })
    // ativo só do CATÁLOGO da base (fundo listado: sem classe estrutural nem instrumento declarado — o par padrão do D2 não o alcança)
    const automatica = posicao('posicao-btg', 'FIIA11', 'Fundos Listados')
    const { dep, chaveInformada } = instalarPacote(fontes(CATALOGO))
    await instalarBaseDisponivel(dep, { chaveInformada })

    expect(alvo(manual)).toBe('Alternativo/Outros')
    expect(classif(manual)!.origem).toBe('manual')
    expect(alvo(automatica)).toBe(`${RV}/Fundo Imobiliário`)
    expect(await reavaliarClassificacaoPatrimonial(opened.db)).toMatchObject({ reavaliadas: 0, retiradas: 0, manualPreservada: 1, falhas: 0 })

    const rev = await reverterBaseServico(dep)
    expect(rev).toMatchObject({ resultado: 'revertida', para: null, posicoesReavaliadas: 1 })
    expect(alvo(automatica)).toBeNull()
    expect(alvo(manual)).toBe('Alternativo/Outros')
    expect(classif(manual)!.origem).toBe('manual')
  })

  it('atualização muda o par do catálogo: a posição automática acompanha; o motor também classifica uma posição NOVA', async () => {
    const id = posicao('posicao-ativos', 'ACME3', 'Consumo')
    const v1 = instalarPacote(fontes(CATALOGO), 1)
    await instalarBaseDisponivel(v1.dep, { chaveInformada: v1.chaveInformada })
    expect(alvo(id)).toBe(`${RV}/Ações Brasil`)

    const v2 = instalarPacote(fontes(CATALOGO.map(([c, a, b]) => (c === 'ACME3' ? ([c, RV, 'Fundo Imobiliário'] as [string, string, string]) : [c, a, b]))), 2)
    await instalarBaseDisponivel(v2.dep, { chaveInformada: v2.chaveInformada })
    expect(alvo(id)).toBe(`${RV}/Fundo Imobiliário`)
    expect(classif(id)).toMatchObject({ regra_base_versao: 2 })

    const nova = posicao('posicao-ativos', 'ACME4', 'Consumo')
    expect(await aplicarClassificacaoPatrimonialPorRegra(opened.db, nova)).toMatchObject({ tipo: 'aplicado', origem: 'catalogo_base' })
  })

  it('catálogo da base DIVERGENTE do importado é conflito: nada é classificado e a classificação automática anterior é retirada', async () => {
    const id = posicao('posicao-ativos', 'ACME3', 'Consumo')
    const { dep, chaveInformada } = instalarPacote(fontes(CATALOGO))
    await instalarBaseDisponivel(dep, { chaveInformada })
    expect(alvo(id)).toBe(`${RV}/Ações Brasil`)

    const agora = '2026-03-01T00:00:00.000Z'
    opened.sqlite.prepare("INSERT INTO categoria_taxonomia_patrimonial (categoria, subcategoria, criado_em, origem) VALUES ('Alternativo', 'Outros', ?, 'referencia')").run(agora)
    opened.sqlite.prepare("INSERT INTO mapeamento_categoria_ativo (chave_observada, chave_normalizada, categoria, subcategoria, estado, motivo_revisao, versao, criado_em, atualizado_em) VALUES ('ACME3', 'acme3', 'Alternativo', 'Outros', 'ativa', NULL, 1, ?, ?)").run(agora, agora)
    expect(await reavaliarClassificacaoPatrimonial(opened.db)).toMatchObject({ retiradas: 1 })
    expect(alvo(id)).toBeNull()
  })
})

/**
 * D2 (aprovada pós-, opção b restrita): sem NENHUMA base ativa ("Ativar depois"), a evidência estrutural/declarada recebe o par da taxonomia PADRÃO do produto
 * a ativação da base substitui (par do usuário) ou retira (classe que a base não valida) esse par, atualiza a origem auditável quando o par coincide, e nunca toca a
 * decisão manual; a reversão para "sem base" volta ao par padrão. Posições sintéticas.
 */
describe('Par da taxonomia padrão do produto sem base ativa', () => {
  const origemPadrao = (id: number) => (opened.sqlite.prepare('SELECT regra_padrao_chave AS chave, regra_padrao_versao AS versao, regra_base_id AS base FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id) as { chave: string | null; versao: number | null; base: number | null } | undefined) ?? null

  it('sem base: só a evidência suficiente é classificada, com a origem "padrão do produto" registrada; o resto fica sem classe', async () => {
    await garantirTaxonomiaPadrao(opened.db)
    const acao = posicao('posicao-btg', 'ZZZZ3', 'Ações')
    const bdr = posicao('posicao-btg', 'YYYY34', 'BDR')
    const tesouro = posicao('posicao-ativos', 'Tesouro IPCA 2035', 'Tesouro Direto')
    const debenture = posicao('posicao-ativos', 'DEB SINTETICA', 'Debênture incentivada')
    const fiiSegmento = posicao('posicao-ativos', 'FIIZ11', 'Papeis')
    const fiiBloco = posicao('posicao-btg', 'KKKK11', 'Fundos Listados')
    const etf = posicao('posicao-btg', 'WWWW11', 'ETF')
    const multimercado = posicao('posicao-ativos', 'FUNDO SINTETICO', 'Fundo Multimercado')
    for (const id of [acao, bdr, tesouro, debenture, fiiSegmento, fiiBloco, etf, multimercado]) await aplicarClassificacaoPatrimonialPorRegra(opened.db, id)

    expect(alvo(acao)).toBe(`${RV}/Ações Brasil`)
    expect(origemPadrao(acao)).toEqual({ chave: 'patrimonio-padrao:classe:acao-brasil', versao: 1, base: null })
    expect(classif(acao)!.origem).toBe('regra')
    expect(alvo(bdr)).toBe(`${RV}/Ações Internacionais`)
    expect(alvo(tesouro)).toBe(`${RF}/Tesouro Direto`)
    expect(alvo(debenture)).toBe(`${RF}/Crédito Privado`)
    expect(alvo(fiiSegmento)).toBe(`${RV}/Fundos Imobiliários`)
    for (const id of [fiiBloco, etf, multimercado]) expect(alvo(id)).toBeNull()
  })

  it('a ativação SUBSTITUI o par padrão pelo do usuário, RETIRA o que a base não valida, atualiza a origem quando o par coincide e preserva a decisão manual; a reversão volta ao padrão', async () => {
    await garantirTaxonomiaPadrao(opened.db)
    const acao = posicao('posicao-btg', 'ZZZZ3', 'Ações') // padrão = usuário (Ações Brasil): só a origem muda
    const bdr = posicao('posicao-btg', 'YYYY34', 'BDR') // usuário: Internacional
    const tesouroIpca = posicao('posicao-ativos', 'Tesouro IPCA 2035', 'Tesouro Direto') // a base NÃO valida tesouro-ipca
    const manual = posicao('posicao-btg', 'XXXX4', 'Ações')
    for (const id of [acao, bdr, tesouroIpca, manual]) await aplicarClassificacaoPatrimonialPorRegra(opened.db, id)
    await corrigirClassificacao(opened.db, manual, (await obterOrigemClassificacao(opened.db, manual)).versao, { categoria: { acao: 'definir', valor: 'Alternativo' }, subcategoria: { acao: 'definir', valor: 'Outros' } }, { origem: 'manual' })
    expect(alvo(tesouroIpca)).toBe(`${RF}/Tesouro Direto`)

    const { dep, chaveInformada } = instalarPacote(fontes(CATALOGO))
    expect(await instalarBaseDisponivel(dep, { chaveInformada })).toMatchObject({ resultado: 'instalada', falhas: 0 })
    expect(alvo(acao)).toBe(`${RV}/Ações Brasil`)
    expect(origemPadrao(acao)).toMatchObject({ chave: null, base: expect.any(Number) }) // a origem agora é a base
    expect(alvo(bdr)).toBe(`${RV}/Internacional`)
    expect(alvo(tesouroIpca)).toBeNull() // classe sem par do usuário: o padrão nunca preenche a lacuna da base
    expect(alvo(manual)).toBe('Alternativo/Outros')
    expect(classif(manual)!.origem).toBe('manual')
    // idempotente
    expect(await reavaliarClassificacaoPatrimonial(opened.db)).toMatchObject({ reavaliadas: 0, retiradas: 0, provenienciaAtualizada: 0, falhas: 0 })

    expect(await reverterBaseServico(dep)).toMatchObject({ resultado: 'revertida', para: null })
    expect(alvo(acao)).toBe(`${RV}/Ações Brasil`)
    expect(origemPadrao(acao)).toEqual({ chave: 'patrimonio-padrao:classe:acao-brasil', versao: 1, base: null })
    expect(alvo(bdr)).toBe(`${RV}/Ações Internacionais`)
    expect(alvo(tesouroIpca)).toBe(`${RF}/Tesouro Direto`)
    expect(alvo(manual)).toBe('Alternativo/Outros')
  })
})
