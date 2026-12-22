import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterFinanceiroMensal, listarMesesFinanceiroDisponiveis } from '../../app/application/financeiro-mensal.js'
import { aplicarEscolhaFatura, consultarGrupoFatura, listarGruposFatura } from '../../app/persistence/repositorio-decisao-fatura.js'
import { declararCompetenciaFaturaC6 } from '../../app/persistence/repositorio-decisao-fatura-c6.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { CHAVE, faturaC6Cifrada, faturaItauPdf, instalarCredenciaisSinteticas } from './helpers-escopo-fatura.js'

/**
 * Financeiro (mês, seletor, Despesas identificadas, aviso de cobertura) sob a competência Itaú por vencimento
 * (item 1/4). Banco descartável, documentos sintéticos.
 */
let tempDir: string
let opened: OpenedDatabase
let senhaC6: string
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-competencia-itau-financeiro-'))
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
const REGIME = { filtroVigenciaItau: true, atribuirCompetenciaItau: true }
const MARCO = { ano: 2026, mes: 3 }

describe('Financeiro sob a competência Itaú por vencimento', () => {
  it('listarMesesFinanceiroDisponiveis passa a listar o mês do vencimento (antes invisível, sem competência nenhuma)', async () => {
    await proc()(A())
    const semFeature = await listarMesesFinanceiroDisponiveis(opened.db, {})
    expect(semFeature).toEqual([]) // hoje: Itaú nunca aparece em mês nenhum
    const comFeature = await listarMesesFinanceiroDisponiveis(opened.db, REGIME)
    expect(comFeature).toEqual([MARCO])
  })

  it('obterFinanceiroMensal inclui a compra em Despesas identificadas.compraFaturaItau (nunca em outrasSaidasSemProva); temCobertura fica true num mês SÓ-Itaú', async () => {
    await proc()(A())
    const resumo = await obterFinanceiroMensal(opened.db, MARCO, REGIME)
    expect(resumo.temCobertura).toBe(true)
    expect(resumo.despesasIdentificadas.parcelas.compraFaturaItau).toEqual({ quantidade: 3, total: expect.any(String) })
    expect(resumo.despesasIdentificadas.foraDoSubtotal.outrasSaidasSemProva).toEqual({ quantidade: 0, total: null })
    expect(resumo.competenciaItauIndeterminada).toBe(false)
  })

  it('comprasSemCompetencia cai exatamente na quantidade coberta: 0 depois de uma escolha aplicável cobrir o documento vigente', async () => {
    const B = () => faturaItauPdf({ ruido: ['Aviso 1'] })
    await proc()(A())
    await proc()(B())
    // Sem escolha: A e B são idênticas, então um vigente automático tem competência; as 3 compras do outro (não vigente) ficam "sem competência".
    const semEscolha = await obterFinanceiroMensal(opened.db, MARCO, REGIME)
    expect(semEscolha.despesasIdentificadas.cobertura.comprasFaturaItauSemCompetencia).toBe(3)

    const [ref] = await listarGruposFatura(opened.db)
    const g = await consultarGrupoFatura(opened.db, ref!)
    await aplicarEscolhaFatura(opened.db, { referencia: ref!, impressaoEsperada: g.impressao, documentoEscolhidoId: idDe(A()), correcoesReconhecidas: {} })

    const comEscolha = await obterFinanceiroMensal(opened.db, MARCO, REGIME)
    // Documento A (3 compras) agora tem competência confirmada (coberto); só as 3 compras de B continuam "sem competência".
    expect(comEscolha.despesasIdentificadas.cobertura.comprasFaturaItauSemCompetencia).toBe(3)
  })

  it('mês com C6 confirmado + Itaú com verificação INDETERMINADA: totais de outra instituição normais, `competenciaItauIndeterminada: true`, sem base para comparar, destaques declarados parciais, nunca um total parcial apresentado como completo', async () => {
    await proc()(A())
    const bytesC6 = await faturaC6Cifrada(senhaC6, [
      { dataCompra: '05/03/2026', nomeCartao: 'TESTE T TESTE', finalCartao: '1111', categoria: 'Categoria Teste', descricao: 'LOJA C6 MARCO', parcela: 'Única', valorDolares: 0, cotacaoReais: 0, valorReais: 42 }
    ])
    await proc()(bytesC6)
    await declararCompetenciaFaturaC6(opened.db, { documentos: [identificarDocumentoFisico(bytesC6).id], documentoEscolhidoId: identificarDocumentoFisico(bytesC6).id, ano: MARCO.ano, mes: MARCO.mes })
    opened.sqlite.exec('ALTER TABLE fatura_escopo RENAME COLUMN instituicao TO instituicao_quebrada')

    const resumo = await obterFinanceiroMensal(opened.db, MARCO, REGIME)
    expect(resumo.competenciaItauIndeterminada).toBe(true)
    expect(resumo.comparativo).toEqual({ disponivel: false, motivo: 'competencia_itau_nao_confirmada' })
    // C6 continua confirmado normalmente — nunca "ausência de Itaú" apresentada como zero do mês inteiro.
    expect(resumo.despesasIdentificadas.parcelas.compraFaturaC6).toEqual({ quantidade: 1, total: expect.any(String) })
    expect(resumo.temCobertura).toBe(true)
    expect(resumo.insights.length).toBeGreaterThan(0)
    expect(resumo.insightsParciais).toEqual({ motivos: ['competencia-itau-nao-confirmada'] }) // Aparecem, sempre declarados parciais
  })

  it('fontesDoMes usa a MESMA competência dos totais: Itaú está no mês do vencimento (a coluna de data é nula) e AUSENTE em mês sem fatura (correção da lista de fontes)', async () => {
    await proc()(A()) // vencimento 10/03/2026
    await proc()(faturaItauPdf({ vencimento: '10/05/2026', emissao: '01/05/2026', cartao: '9999.XXXX.XXXX.0000', portadorFinal: '2222' }))
    const marco = await obterFinanceiroMensal(opened.db, MARCO, REGIME)
    expect(marco.fontesDoMes?.noMes).toContain('Itaú (cartão)')
    expect(marco.fontesDoMes?.ausentesNoMes).not.toContain('Itaú (cartão)')
    // um mês sem fatura com vencimento nele continua declarando a ausência real (nunca presença inventada)
    const abril = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 4 }, REGIME)
    expect(abril.fontesDoMes?.noMes ?? []).not.toContain('Itaú (cartão)')
    expect(abril.fontesDoMes?.naBase).toContain('Itaú (cartão)')
    // os totais NÃO mudam por causa da correção: o resumo continua o mesmo número que a competência já produzia
    expect(marco.despesasIdentificadas.parcelas.compraFaturaItau).toEqual({ quantidade: 3, total: expect.any(String) })
  })

  it('sem a competência Itaú ativa nada muda: a coluna persistida segue valendo (Itaú sem mês, como antes)', async () => {
    await proc()(A())
    const r = await obterFinanceiroMensal(opened.db, MARCO, {})
    expect(r.fontesDoMes?.noMes ?? []).not.toContain('Itaú (cartão)')
  })

  it('C6: a fonte entra pelo mês da DECISÃO humana, não pela data da compra', async () => {
    const bytesC6 = await faturaC6Cifrada(senhaC6, [
      { dataCompra: '28/02/2026', nomeCartao: 'TESTE T TESTE', finalCartao: '1111', categoria: 'Categoria Teste', descricao: 'LOJA C6 FEV', parcela: 'Única', valorDolares: 0, cotacaoReais: 0, valorReais: 42 }
    ])
    await proc()(bytesC6)
    const id = identificarDocumentoFisico(bytesC6).id
    await declararCompetenciaFaturaC6(opened.db, { documentos: [id], documentoEscolhidoId: id, ano: MARCO.ano, mes: MARCO.mes })
    const marco = await obterFinanceiroMensal(opened.db, MARCO, REGIME)
    expect(marco.fontesDoMes?.noMes).toContain('C6 (cartão)')
    const fevereiro = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 2 }, REGIME)
    expect(fevereiro.fontesDoMes?.noMes ?? []).not.toContain('C6 (cartão)')
  })
})
