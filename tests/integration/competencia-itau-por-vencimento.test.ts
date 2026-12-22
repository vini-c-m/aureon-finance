import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { avaliarVigenciaItau } from '../../app/persistence/repositorio-vigencia-itau.js'
import { listarTransacoesConfirmadas, listarAgregadosTransacoes } from '../../app/persistence/repositorio-consulta.js'
import { corrigirClassificacao, obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import {
  aplicarEscolhaFatura,
  consultarGrupoFatura,
  listarGruposFatura,
  revogarDecisaoFatura
} from '../../app/persistence/repositorio-decisao-fatura.js'
import { CHAVE, COMPRAS_PADRAO, faturaC6Cifrada, faturaItauPdf, impressaoDados, impressaoNumeros, instalarCredenciaisSinteticas } from './helpers-escopo-fatura.js'

/**
 * Competência Itaú pelo VENCIMENTO da fatura (item 1/4
 * "competência Itaú por vencimento"). Banco descartável, documentos sintéticos. Nunca deduz o ano da data de
 * compra (dd/mm) — a única fonte de ano é `fatura_escopo.periodo_referencia` (vencimento, ISO completo).
 */
let tempDir: string
let opened: OpenedDatabase
let senhaC6: string
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-competencia-itau-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  ;({ senhaC6 } = instalarCredenciaisSinteticas(tempDir))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (e) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(e as Error).message}`)
    }
  }
})

const proc = () => criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
const idDe = (b: Uint8Array) => identificarDocumentoFisico(b).id

const A = () => faturaItauPdf() // vencimento 10/03/2026, único
const B = () => faturaItauPdf({ ruido: ['Aviso 1'] }) // equivalente a A

async function lerComRegime(periodo: { ano: number; mes: number }) {
  const vigencia = await avaliarVigenciaItau(opened.db)
  return listarTransacoesConfirmadas(opened.db, periodo, { itauDocumentosVigentes: vigencia.documentosVigentes, itauCompetenciaPorDocumento: vigencia.competenciaPorDocumento })
}

describe('competência Itaú por vencimento — atribuição por documento, nunca pela data de compra', () => {
  it('fatura única (unico, vigente): as compras aparecem no mês do VENCIMENTO (2026-03), não no mês da compra (fevereiro)', async () => {
    await proc()(A())
    const linhas = await lerComRegime({ ano: 2026, mes: 3 })
    expect(linhas).toHaveLength(3) // COMPRAS_PADRAO
    const linhasFevereiro = await lerComRegime({ ano: 2026, mes: 2 })
    expect(linhasFevereiro).toHaveLength(0) // nunca no mês da compra original (dd/mm sem ano nunca é usado)
  })

  it('duas faturas de MESES diferentes (parcelas em documentos distintos): cada ocorrência cai no mês do SEU documento, nunca no mês da compra original', async () => {
    const doc1 = faturaItauPdf({ vencimento: '10/01/2026', emissao: '01/01/2026', compras: [{ data: '05/12', estabelecimento: 'LOJA PARCELA 1', valor: '50,00' }] })
    const doc2 = faturaItauPdf({ vencimento: '10/02/2026', emissao: '01/02/2026', compras: [{ data: '05/01', estabelecimento: 'LOJA PARCELA 2', valor: '50,00' }] })
    await proc()(doc1)
    await proc()(doc2)
    const jan = await lerComRegime({ ano: 2026, mes: 1 })
    const fev = await lerComRegime({ ano: 2026, mes: 2 })
    expect(jan).toHaveLength(1)
    expect(jan[0]!.descricao).toBe('LOJA PARCELA 1')
    expect(fev).toHaveLength(1)
    expect(fev[0]!.descricao).toBe('LOJA PARCELA 2')
  })

  it('virada de ano: vencimento em janeiro de um ano novo — o ano vem do vencimento, nunca da data de compra sem ano', async () => {
    const doc = faturaItauPdf({ vencimento: '10/01/2027', emissao: '20/12/2026', compras: [{ data: '15/12', estabelecimento: 'LOJA VIRADA', valor: '30,00' }] })
    await proc()(doc)
    const jan2027 = await lerComRegime({ ano: 2027, mes: 1 })
    const dez2026 = await lerComRegime({ ano: 2026, mes: 12 })
    expect(jan2027).toHaveLength(1)
    expect(dez2026).toHaveLength(0)
  })

  it('reemissão IDÊNTICA sem escolha: vigente automático — só UM documento contribui para o mês (nunca dobra, nunca some)', async () => {
    await proc()(A())
    await proc()(B())
    const marco = await lerComRegime({ ano: 2026, mes: 3 })
    expect(marco).toHaveLength(3)
  })

  it('conteúdo distinto SEM escolha: o grupo inteiro fica fora de qualquer mês (nunca escolhido por aproximação)', async () => {
    const CONTIDO = () => faturaItauPdf({ ruido: ['Aviso 2'], compras: [...COMPRAS_PADRAO.slice(0, -1), { data: '07/02', estabelecimento: 'LOJA TRES', valor: '5,00' }] }) // divergente de A
    await proc()(A())
    await proc()(CONTIDO())
    expect(await lerComRegime({ ano: 2026, mes: 3 })).toHaveLength(0)
  })

  it('reemissão equivalente COM escolha: só o documento vigente contribui para o mês; revogar devolve ao vigente automático (sem dobrar)', async () => {
    await proc()(A())
    await proc()(B())
    const [ref] = await listarGruposFatura(opened.db)
    const g = await consultarGrupoFatura(opened.db, ref!)
    const escolha = await aplicarEscolhaFatura(opened.db, { referencia: ref!, impressaoEsperada: g.impressao, documentoEscolhidoId: idDe(A()), correcoesReconhecidas: {} })

    const marcoComEscolha = await lerComRegime({ ano: 2026, mes: 3 })
    expect(marcoComEscolha).toHaveLength(3) // só A

    const g2 = await consultarGrupoFatura(opened.db, ref!)
    await revogarDecisaoFatura(opened.db, { decisaoId: escolha.decisaoId, impressaoEsperada: g2.impressao })
    const marcoAposRevogar = await lerComRegime({ ano: 2026, mes: 3 })
    expect(marcoAposRevogar).toHaveLength(3) // revogado: as versões são idênticas, o vigente automático assume — só um documento soma
  })

  it('conflito sem escolha: fora de qualquer mês', async () => {
    const C = () => faturaItauPdf({ ruido: ['Aviso 2'], compras: [...COMPRAS_PADRAO, { data: '07/02', estabelecimento: 'LOJA TRES', valor: '5,00' }] }) // contém A e B
    const D = () => faturaItauPdf({ ruido: ['Aviso 3'], compras: [...COMPRAS_PADRAO, { data: '08/02', estabelecimento: 'LOJA QUATRO', valor: '7,00' }] }) // contém A e B; conflita com C
    await proc()(A())
    await proc()(B())
    await proc()(C())
    await proc()(D())
    const marco = await lerComRegime({ ano: 2026, mes: 3 })
    expect(marco).toHaveLength(0)
  })

  it('documento legado SEM ESCOPO (sem chave da instalação): fora de qualquer mês, nunca aproximado', async () => {
    await criarProcessadorComPromocaoAutomatica(opened.db)(faturaItauPdf({ vencimento: '10/03/2026', emissao: '01/03/2026', ruido: ['legado'] }))
    const marco = await lerComRegime({ ano: 2026, mes: 3 })
    expect(marco).toHaveLength(0)
  })

  it('falha da guarda (tabela de escopo corrompida): TODA a competência Itaú desliga — nenhum mês "sobrevive" por acidente', async () => {
    await proc()(A())
    opened.sqlite.exec('ALTER TABLE fatura_escopo RENAME COLUMN instituicao TO instituicao_quebrada')
    await expect(avaliarVigenciaItau(opened.db)).rejects.toThrow()
    // O chamador (regime-leitura-santander.ts) já trata essa exceção como itauIndeterminado — nenhuma leitura direta aqui pode produzir um mês.
  })

  it('outra instituição (Santander/C6) no MESMO mês: números dela intocados, independência confirmada', async () => {
    await proc()(A()) // Itaú, vencimento 10/03/2026 -> mês 3
    await proc()(
      await faturaC6Cifrada(senhaC6, [
        { dataCompra: '05/03/2026', nomeCartao: 'TESTE T TESTE', finalCartao: '1111', categoria: 'Categoria Teste', descricao: 'LOJA C6 MARCO', parcela: 'Única', valorDolares: 0, cotacaoReais: 0, valorReais: 10 }
      ])
    )
    const vigencia = await avaliarVigenciaItau(opened.db)
    const marco = await listarAgregadosTransacoes(opened.db, { ano: 2026, mes: 3 }, { itauDocumentosVigentes: vigencia.documentosVigentes, itauCompetenciaPorDocumento: vigencia.competenciaPorDocumento })
    // C6 tem competência pela data de compra (mês da compra, já resolvida na Fase 1) — não é afetado pela competência Itaú.
    expect(marco.filter((l) => l.origemTipo === 'lancamento-fatura-c6')).not.toHaveLength(0)
    expect(marco.filter((l) => l.origemTipo === 'lancamento-fatura-itau')).toHaveLength(3)
  })

  it('correção manual numa compra que ganhou competência: preservada, nunca redistribuída ou apagada', async () => {
    await proc()(A())
    const t = (await lerComRegime({ ano: 2026, mes: 3 }))[0]!
    await corrigirClassificacao(opened.db, t.id, t.versao, { categoria: { acao: 'definir', valor: 'Mercado' }, subcategoria: { acao: 'definir', valor: 'Mercado' } })
    const depois = await obterClassificacao(opened.db, t.id)
    expect(depois.categoria).toBe('Mercado')
    const marcoDepois = await lerComRegime({ ano: 2026, mes: 3 })
    expect(marcoDepois.find((x) => x.id === t.id)!.categoria).toBe('Mercado')
    expect(marcoDepois).toHaveLength(3) // continua no mesmo mês, nada foi movido
  })

  it('período PERSISTIDO divergente do vencimento: uma linha Itaú com periodo_ano/mes gravado manualmente em M1 só aparece em M2 (vencimento) com a feature ligada; só em M1 com a feature desligada', async () => {
    await proc()(A()) // vencimento 2026-03
    const idA = idDe(A())
    // Simula legado/correção: grava periodo_ano/mes = 2026-01 diretamente na linha Itaú.
    opened.sqlite
      .prepare(
        `UPDATE entidade_definitiva SET periodo_ano = 2026, periodo_mes = 1
         WHERE id IN (
           SELECT ed.id FROM entidade_definitiva ed
           JOIN item_proposto ip ON ip.id = ed.item_proposto_id
           JOIN registro_extraido re ON re.id = ip.registro_extraido_id
           JOIN documento_processamento dp ON dp.id = re.processamento_id
           WHERE dp.documento_fisico_id = ? AND ip.tipo = 'lancamento-fatura-itau'
         )`
      )
      .run(idA)

    // --- Feature LIGADA: a linha aparece SÓ em M2 (vencimento), NUNCA também em M1 (persistido). ---
    const m1ComFeature = await lerComRegime({ ano: 2026, mes: 1 })
    const m2ComFeature = await lerComRegime({ ano: 2026, mes: 3 })
    expect(m1ComFeature).toHaveLength(0)
    expect(m2ComFeature).toHaveLength(3)

    // --- Feature DESLIGADA: comportamento atual exato — a linha aparece SÓ em M1 (coluna persistida), nunca em M2. ---
    const m1SemFeature = await listarTransacoesConfirmadas(opened.db, { ano: 2026, mes: 1 })
    const m2SemFeature = await listarTransacoesConfirmadas(opened.db, { ano: 2026, mes: 3 })
    expect(m1SemFeature).toHaveLength(3)
    expect(m2SemFeature).toHaveLength(0)
  })

  it('nada muda quando a feature está desligada: impressão de dados e números idênticos ao regime informativo anterior', async () => {
    await proc()(A())
    const dadosAntes = impressaoDados(opened.sqlite)
    const numerosAntes = await impressaoNumeros(opened)
    // Ler com competência (não persiste nada) não deve alterar dado nenhum.
    await lerComRegime({ ano: 2026, mes: 3 })
    expect(impressaoDados(opened.sqlite)).toBe(dadosAntes)
    expect(await impressaoNumeros(opened)).toBe(numerosAntes) // impressaoNumeros lê sem regime: continua idêntica
  })
})
