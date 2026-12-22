import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { aplicarRegraAprendidaAsPosicoesSemClassificacao } from '../../app/application/classificar-posicao-por-regra.js'
import { corrigirClassificacaoPatrimonialComAprendizado } from '../../app/application/classificar-posicao-manualmente.js'
import { obterClassificacao, obterOrigemClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { obterRegraAprendida } from '../../app/persistence/repositorio-regra-aprendida-patrimonial.js'
import { importarTaxonomiaPatrimonial } from '../../app/persistence/repositorio-taxonomia-patrimonial.js'
import { identificarAtivo } from '../../app/domain/identidade-ativo.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { construirBtgSintetico } from '../unit/ingestion/btg/fixtures.js'

/**
 * S6 — o MESMO código B3 em fontes diferentes (planilha Ativos × BTG Ações) é UM ativo: uma decisão vale para as duas fontes. Fixtures sintéticas.
 */
let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-identidade-fontes-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      /* handle do SQLite no Windows */
    }
  }
})

const FII = { categoria: 'Renda Variável', subcategoria: 'Fundo Imobiliário' }
const ACOES = { categoria: 'Renda Variável', subcategoria: 'Ações Brasil' }

async function importarEConfirmarAtivos(): Promise<void> {
  await criarProcessadorComPersistencia(opened.db)(construirAtivosSintetico({ comColunasInes: true }))
  for (const i of (await buscarItensPropostos(opened.db)).filter((x) => x.tipo === 'posicao-ativos')) await confirmarItem(opened.db, i.itemPropostoId)
}
async function confirmarBtgAcoes(codigo: string): Promise<number> {
  await criarProcessadorComPersistencia(opened.db)(await construirBtgSintetico({ linhasPosicao: [{ codigo, acao: 'FUNDO TESTE', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }], incluirReceita: false }))
  const item = (await buscarItensPropostos(opened.db)).filter((x) => x.tipo === 'posicao-btg').at(-1)!
  const r = await confirmarItem(opened.db, item.itemPropostoId)
  if (!r.confirmado) throw new Error('setup: BTG Ações não confirmado')
  return r.entidadeId
}
const ativosId = (nome: string): number =>
  opened.sqlite
    .prepare("SELECT ed.id FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id WHERE ip.tipo = 'posicao-ativos' AND json_extract(ed.payload_json, '$.ativo') LIKE ?")
    .pluck()
    .get(`${nome}%`) as number

describe('S6 — código B3 compartilhado entre Ativos e BTG', () => {
  it('classificar o código no BTG classifica a MESMA posição nos Ativos (e só ela), como decisão aprendida', async () => {
    await importarEConfirmarAtivos()
    await importarTaxonomiaPatrimonial(opened.db, [FII])
    const btg = await confirmarBtgAcoes('ALUG11')
    expect(await corrigirClassificacaoPatrimonialComAprendizado(opened.db, btg, 0, FII.categoria, FII.subcategoria)).toMatchObject({ sucesso: true })
    expect(await aplicarRegraAprendidaAsPosicoesSemClassificacao(opened.db, btg)).toBe(1)

    const alug = ativosId('ALUG11')
    expect(await obterClassificacao(opened.db, alug)).toMatchObject({ categoria: FII.categoria, subcategoria: FII.subcategoria })
    expect((await obterOrigemClassificacao(opened.db, alug)).origem).toBe('manual') // reaplicada de decisão da pessoa, nunca inventada
    expect((await obterClassificacao(opened.db, ativosId('TESTE11')))?.categoria ?? null).toBeNull() // outro código: intocado
    expect((await obterClassificacao(opened.db, ativosId('TESTE11')))?.categoria ?? null).toBeNull() // outro código: intocado
  })

  it('e no sentido inverso: classificar nos Ativos vale para o BTG com o mesmo código', async () => {
    await importarEConfirmarAtivos()
    await importarTaxonomiaPatrimonial(opened.db, [FII])
    const btg = await confirmarBtgAcoes('ALUG11')
    const alug = ativosId('ALUG11')
    expect(await corrigirClassificacaoPatrimonialComAprendizado(opened.db, alug, 0, FII.categoria, FII.subcategoria)).toMatchObject({ sucesso: true })
    expect(await aplicarRegraAprendidaAsPosicoesSemClassificacao(opened.db, alug)).toBe(1)
    expect(await obterClassificacao(opened.db, btg)).toMatchObject({ categoria: FII.categoria, subcategoria: FII.subcategoria })
  })

  it('uma só regra aprendida (identidade forte) serve às duas fontes; outro código nunca a recebe', async () => {
    await importarEConfirmarAtivos()
    await importarTaxonomiaPatrimonial(opened.db, [FII])
    await corrigirClassificacaoPatrimonialComAprendizado(opened.db, ativosId('ALUG11'), 0, FII.categoria, FII.subcategoria)
    expect(await obterRegraAprendida(opened.db, identificarAtivo('ALUG11', 'posicao-btg'))).toMatchObject({ categoria: FII.categoria, estado: 'ativa' })
    expect(opened.sqlite.prepare('SELECT tipo_identidade FROM regra_aprendida_classificacao_patrimonial').pluck().all()).toEqual(['forte'])
    expect(await obterRegraAprendida(opened.db, identificarAtivo('OUTR11', 'posicao-btg'))).toBeNull()
  })

  it('regra gravada ANTES da S6 como nome livre de Ativos é adotada (mesma linha, mesma versão) e passa a valer para o BTG; nada é duplicado', async () => {
    await importarEConfirmarAtivos()
    await importarTaxonomiaPatrimonial(opened.db, [FII, ACOES])
    const agora = '2026-01-01T00:00:00.000Z'
    opened.sqlite
      .prepare("INSERT INTO regra_aprendida_classificacao_patrimonial (tipo_identidade, chave_normalizada, origem_tipo, categoria, subcategoria, estado, versao, criado_em, atualizado_em) VALUES ('nome_livre', 'alug11', 'posicao-ativos', ?, ?, 'ativa', 1, ?, ?)")
      .run(FII.categoria, FII.subcategoria, agora, agora)
    const btg = await confirmarBtgAcoes('ALUG11')
    // o resolver enxerga a regra antiga como a regra do mesmo ativo
    expect(await aplicarRegraAprendidaAsPosicoesSemClassificacao(opened.db, -1)).toBe(2) // Ativos e BTG do mesmo código
    expect(await obterClassificacao(opened.db, btg)).toMatchObject({ categoria: FII.categoria, subcategoria: FII.subcategoria })
    // corrigir de novo a adota (mesma linha), em vez de criar uma segunda regra
    expect(await obterRegraAprendida(opened.db, identificarAtivo('ALUG11', 'posicao-btg'))).toMatchObject({ versao: 1 })
    await corrigirClassificacaoPatrimonialComAprendizado(opened.db, btg, 1, ACOES.categoria, ACOES.subcategoria)
    expect(opened.sqlite.prepare('SELECT COUNT(*) FROM regra_aprendida_classificacao_patrimonial').pluck().get()).toBe(1)
    expect(opened.sqlite.prepare('SELECT tipo_identidade, origem_tipo, versao, subcategoria FROM regra_aprendida_classificacao_patrimonial').get()).toEqual({
      tipo_identidade: 'forte',
      origem_tipo: '',
      versao: 2,
      subcategoria: ACOES.subcategoria
    })
  })
})
