import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { promoverItensElegiveis } from '../../app/application/promover-pendentes.js'
import { declararCompetenciaDocumento } from '../../app/application/competencia.js'
import { obterResumoCarteiraMensal } from '../../app/application/resumo-carteira.js'
import { listarTitularidadeIpc, vincularTitularidadeIpc } from '../../app/application/titularidade.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { persistirResultadoOcr } from '../../app/persistence/repositorio-ocr-assistido.js'
import { reconciliarOcrNoBoot, registrarOcrEmAndamento } from '../../app/persistence/ocr-pendente.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { CONTA_SINTETICA_A, CONTA_SINTETICA_B, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'
import type { ResultadoOcrItau } from '../../app/ingestion/itau-ocr/contrato.js'

/**
 * Comparação financeira ANTES/DEPOIS dos três P1, com valores exatos, em banco descartável e dados 100% sintéticos.
 * Cada passo é asserido; a tabela resultante é gravada em AUREON_COMPARACAO_SAIDA (se definida) como evidência.
 */
const EDUARDO = 'Eduardo'
const INES = 'Ines'
const linhas: string[] = []
const registrar = (p1: string, passo: string, valor: string) => { linhas.push(`| ${p1} | ${passo} | ${valor} |`) }
let tempDir: string
let opened: OpenedDatabase
const chave = randomBytes(32)
const dbPath = () => path.join(tempDir, 'aureon.db')
async function novoBanco() {
  if (opened) await closeDatabase(opened)
  if (tempDir && existsSync(tempDir)) try { rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* temporário */ }
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-cmp-'))
  opened = openDatabase(dbPath())
}
beforeEach(async () => { await novoBanco() })
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) try { rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* temporário */ }
})
afterAll(() => {
  const saida = process.env['AUREON_COMPARACAO_SAIDA']
  if (!saida) return
  mkdirSync(path.dirname(saida), { recursive: true })
  writeFileSync(saida, ['| P1 | Passo | Valor exato |', '|---|---|---|', ...linhas].join('\n') + '\n')
})

async function importar(bytes: Uint8Array, nome: string) {
  await criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: chave })(bytes, nome)
  await promoverItensElegiveis(opened.db)
  return identificarDocumentoFisico(bytes).id
}
const contar = (sql: string) => (opened.sqlite.prepare(sql).get() as { n: number }).n
const posicoes = () => contar("SELECT COUNT(*) n FROM entidade_definitiva WHERE tipo='posicao-observada'")
type Visao = { tipo: 'consolidado' } | { tipo: 'titular'; nome: string }
const fonte = async (origem: 'Ativos' | 'BTG', mes: number, visao: Visao = { tipo: 'consolidado' }) =>
  (await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes }, visao)).fontes.find((f) => f.origem === origem)!
const cent = (s: string | null) => Math.round(Number(s) * 100)
async function btg(conta: typeof CONTA_SINTETICA_A, saldo: number, nome: string) {
  return importar(await construirBtgSintetico({
    incluirReceita: false, incluirContaCorrente: true,
    linhasPosicao: [{ codigo: 'TEST3', acao: 'ACAO TESTE ON', qtde: 10, precoFechamento: saldo / 10, precoMedio: saldo / 10, saldoBruto: saldo }],
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio: '2026-05-01', fim: '2026-05-31' }, 100, [{ data: '2026-05-01', descricao: 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3', valor: 10 }]),
    capa: { ...conta, titular: 'Pessoa Sintetica', periodoInicio: '01/05/26', periodoFim: '31/05/26', emitidoEm: '01/06/26 09:00' }
  }), nome)
}
const declarar = (id: string, versaoEsperada: number, mes: number) =>
  declararCompetenciaDocumento(opened.db, { documentoFisicoId: id, versaoEsperada, periodo: { ano: 2026, mes } })

describe('comparação financeira antes/depois dos três P1', () => {
  it('Competência: o total de cada documento é o mesmo, só muda de mês; repetidos não somam', async () => {
    const a = await importar(construirAtivosSintetico(), 'Ativos R.xls')
    await declarar(a, 0, 3)
    const soA = await fonte('Ativos', 3)
    const posA = posicoes()
    await novoBanco()
    const b = await importar(construirAtivosSintetico({ comColunasInes: true }), 'Ativos T.xls')
    await declarar(b, 0, 3)
    const soB = await fonte('Ativos', 3)
    const posB = posicoes()

    await novoBanco()
    const a2 = await importar(construirAtivosSintetico(), 'Ativos R.xls')
    const b2 = await importar(construirAtivosSintetico({ comColunasInes: true }), 'Ativos T.xls')
    for (const id of [a2, b2]) await declarar(id, 0, 3)
    const ambos = await fonte('Ativos', 3)
    const entidadesAntes = posicoes()
    expect(entidadesAntes).toBe(posA + posB)
    expect(ambos.totalDentroDaFonte).toBeNull() // indisponível, nunca a soma dos dois
    expect(ambos.snapshotsRepetidos).toBe(true)
    registrar('caso-A', 'Ativos R sozinho, março', `R$ ${soA.totalDentroDaFonte} (${soA.quantidadePosicoes} posições)`)
    registrar('caso-A', 'Ativos T sozinho, março', `R$ ${soB.totalDentroDaFonte} (${soB.quantidadePosicoes} posições)`)
    registrar('caso-A', 'AMBOS declarados em março (antes da correção)', `total indisponível (snapshots repetidos); ${ambos.quantidadePosicoes} posições preservadas`)

    await declarar(b2, 1, 4)
    const mar = await fonte('Ativos', 3)
    const abr = await fonte('Ativos', 4)
    expect(mar.totalDentroDaFonte).toBe(soA.totalDentroDaFonte)
    expect(abr.totalDentroDaFonte).toBe(soB.totalDentroDaFonte)
    expect(posicoes()).toBe(entidadesAntes) // nenhuma posição criada ou perdida
    registrar('caso-A', 'T corrigido para abril — março', `R$ ${mar.totalDentroDaFonte} (= R sozinho)`)
    registrar('caso-A', 'T corrigido para abril — abril', `R$ ${abr.totalDentroDaFonte} (= T sozinho)`)
    registrar('caso-A', 'Posições definitivas antes → depois', `${entidadesAntes} → ${posicoes()}`)
  })

  it('Titularidade: o consolidado não muda; titular A + titular B = consolidado; sem dupla contagem', async () => {
    const ca = await btg(CONTA_SINTETICA_A, 1000, 'BTG A.xlsx')
    const cb = await btg(CONTA_SINTETICA_B, 500, 'BTG B.xlsx')
    const antes = await fonte('BTG', 5)
    expect(antes.totalDentroDaFonte).toBe('1500.00')
    registrar('caso-C', 'BTG consolidado, antes de qualquer vínculo', `R$ ${antes.totalDentroDaFonte} (${antes.quantidadePosicoes} posições)`)
    registrar('caso-C', 'Visão Eduardo, antes', `${(await fonte('BTG', 5, { tipo: 'titular', nome: EDUARDO })).quantidadePosicoes} posições (sem titular comprovado)`)

    const lista = await listarTitularidadeIpc(opened.db)
    const fa = lista.fontes.find((f) => f.documentos.some((d) => d.documentoFisicoId === ca))!
    const fb = lista.fontes.find((f) => f.documentos.some((d) => d.documentoFisicoId === cb))!
    await vincularTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: fa.referenciaDocumentoId, versaoEsperada: fa.versao }], titular: EDUARDO, confirmado: true })
    const r1 = await fonte('BTG', 5, { tipo: 'titular', nome: EDUARDO })
    expect(r1.totalDentroDaFonte).toBe('1000.00')
    expect((await fonte('BTG', 5)).totalDentroDaFonte).toBe('1500.00')
    registrar('caso-C', 'Conta A → Eduardo: visão Eduardo', `R$ ${r1.totalDentroDaFonte}`)
    registrar('caso-C', 'Conta A → Eduardo: consolidado', `R$ ${(await fonte('BTG', 5)).totalDentroDaFonte} (inalterado)`)

    await vincularTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: fb.referenciaDocumentoId, versaoEsperada: fb.versao }], titular: INES, confirmado: true })
    const r = await fonte('BTG', 5, { tipo: 'titular', nome: EDUARDO })
    const t = await fonte('BTG', 5, { tipo: 'titular', nome: INES })
    const c = await fonte('BTG', 5)
    expect(cent(r.totalDentroDaFonte) + cent(t.totalDentroDaFonte)).toBe(cent(c.totalDentroDaFonte))
    expect(c.totalDentroDaFonte).toBe('1500.00')
    registrar('caso-C', 'Conta B → Ines: Eduardo + Ines', `R$ ${r.totalDentroDaFonte} + R$ ${t.totalDentroDaFonte} = R$ ${(cent(r.totalDentroDaFonte) + cent(t.totalDentroDaFonte)) / 100}`)
    registrar('caso-C', 'Consolidado depois', `R$ ${c.totalDentroDaFonte}`)

    // Correção: A passa a titular B → titular B com as duas contas, titular A vazio; consolidado igual.
    await vincularTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: fa.referenciaDocumentoId, versaoEsperada: 1 }], titular: INES, confirmado: true })
    const t2 = await fonte('BTG', 5, { tipo: 'titular', nome: INES })
    const r2 = await fonte('BTG', 5, { tipo: 'titular', nome: EDUARDO })
    expect(t2.totalDentroDaFonte).toBe('1500.00')
    expect(r2.quantidadePosicoes).toBe(0)
    expect((await fonte('BTG', 5)).totalDentroDaFonte).toBe('1500.00')
    registrar('caso-C', 'Correção A → Ines: Ines / Eduardo / consolidado', `R$ ${t2.totalDentroDaFonte} / ${r2.quantidadePosicoes} posições / R$ 1500.00`)

    // Ativos: documentos de pessoas distintas no mesmo mês — vinculados a titulares distintos somam sem dupla contagem.
    const ua = await importar(construirAtivosSintetico(), 'Ativos R.xls')
    const ub = await importar(construirAtivosSintetico({ comColunasInes: true }), 'Ativos T.xls')
    for (const id of [ua, ub]) await declarar(id, 0, 3)
    const l2 = await listarTitularidadeIpc(opened.db)
    const xa = l2.fontes.find((f) => f.referenciaDocumentoId === ua)!
    const xb = l2.fontes.find((f) => f.referenciaDocumentoId === ub)!
    await vincularTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: ua, versaoEsperada: xa.versao }], titular: EDUARDO, confirmado: true })
    await vincularTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: ub, versaoEsperada: xb.versao }], titular: INES, confirmado: true })
    const ar = await fonte('Ativos', 3, { tipo: 'titular', nome: EDUARDO })
    const at = await fonte('Ativos', 3, { tipo: 'titular', nome: INES })
    const ac = await fonte('Ativos', 3)
    expect(cent(ar.totalDentroDaFonte) + cent(at.totalDentroDaFonte)).toBe(cent(ac.totalDentroDaFonte))
    expect(ar.quantidadePosicoes + at.quantidadePosicoes).toBe(ac.quantidadePosicoes)
    registrar('caso-C', 'Ativos março: Eduardo + Ines = consolidado', `R$ ${ar.totalDentroDaFonte} + R$ ${at.totalDentroDaFonte} = R$ ${ac.totalDentroDaFonte}`)
  })

  it('OCR: interromper, reconciliar e reapresentar não cria nem remove nenhum fato financeiro', async () => {
    const id = 'c'.repeat(64)
    const defAntes = contar('SELECT COUNT(*) n FROM entidade_definitiva')
    await registrarOcrEmAndamento(opened.db, { documentoFisicoId: id, nomeArquivoOriginal: 'fatura.pdf', temCopia: false })
    reconciliarOcrNoBoot(opened.sqlite)
    const estado = (opened.sqlite.prepare('SELECT estado FROM ocr_processamento_pendente').get() as { estado: string }).estado
    expect(estado).toBe('interrompido')
    const bbox = { x: 1, y: 2, largura: 3, altura: 4 }
    const res = {
      documentoFisicoId: id, paginas: 1, paginasVazias: [], linhasDocumentais: 1, lancamentosAtuais: 1, classificacoes: { A: 0, B: 1, C: 0 }, vencimento: '2026-02-10', totalImpressoCentavos: 1000,
      linhas: [{ chave: '1:e:0', documentoFisicoId: id, pagina: 1, bbox, secao: 'lancamentos-atuais', classificacao: 'B', motivoRetencao: 'ambiguidade-critica', sugestao: { data: '01/02', descricao: 'ESTAB SINTETICO', parcela: null, valorReais: 10, sinal: 'positivo' }, evidencias: [], recortePng: new Uint8Array([137, 80, 78, 71]) }]
    } as unknown as ResultadoOcrItau
    await persistirResultadoOcr(opened.db, res, 'fatura.pdf')
    await persistirResultadoOcr(opened.db, res, 'fatura.pdf') // reapresentação
    const linhasOcr = contar('SELECT COUNT(*) n FROM ocr_linha')
    const docsOcr = contar('SELECT COUNT(*) n FROM ocr_documento')
    expect([docsOcr, linhasOcr]).toEqual([1, 1])
    expect(contar('SELECT COUNT(*) n FROM entidade_definitiva')).toBe(defAntes) // revisão humana pendente: nenhum fato definitivo
    registrar('caso-B', 'Fatos definitivos antes → depois (interrupção + retomada + reenvio)', `${defAntes} → ${contar('SELECT COUNT(*) n FROM entidade_definitiva')}`)
    registrar('caso-B', 'Documentos/linhas OCR após reenvio do mesmo arquivo', `${docsOcr} documento / ${linhasOcr} linha (sem duplicar)`)
  })
})
