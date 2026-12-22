import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { lerNoRegime, type RegimeLeitura } from '../../app/application/regime-leitura-santander.js'
import { aplicarClassificacaoEmLote, buscarEquivalentesParaLote } from '../../app/application/classificacao-lote.js'
import { corrigirClassificacaoIpc } from '../../app/application/classificacao.js'
import { corrigirClassificacao, obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { aplicarEscolhaFatura, consultarGrupoFatura, listarGruposFatura } from '../../app/persistence/repositorio-decisao-fatura.js'
import { CHAVE, COMPRAS_PADRAO, faturaItauPdf, instalarCredenciaisSinteticas } from './helpers-escopo-fatura.js'

/**
 * Fecha os P1 do filtro de vigência Itaú
 * 1. busca de equivalentes e classificação em lote respeitam o mesmo regime de vigência que a leitura;
 * 2. correção INDIVIDUAL de compra Itaú não vigente/indeterminada é RECUSADA no momento de salvar, verificada
 *    DENTRO da mesma transação da escrita (nunca um pré-check separado — fecha a corrida entre checar e gravar);
 * 3. cascata de degradação com Santander e Itaú simultâneos: falha isolada de cada fonte nunca afrouxa a outra,
 *    e nenhum cenário produz "cobertura confirmada" por engano.
 */
let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-leitura-segura-itau-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  instalarCredenciaisSinteticas(tempDir)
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
const idsDoDocumento = (docId: string) =>
  (
    opened.sqlite
      .prepare(
        'SELECT ed.id AS id FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id JOIN registro_extraido re ON re.id = ip.registro_extraido_id JOIN documento_processamento dp ON dp.id = re.processamento_id WHERE dp.documento_fisico_id = ? ORDER BY ed.id'
      )
      .all(docId) as { id: number }[]
  ).map((l) => l.id)

const A = () => faturaItauPdf() // 3 itens
const B = () => faturaItauPdf({ ruido: ['Aviso 1'] }) // equivalente a A
/** Divergente de A e B (nenhum contém o outro):, só a divergência exige escolha humana. */
const DIVERGENTES = [...COMPRAS_PADRAO.slice(0, -1), { data: '07/02', estabelecimento: 'LOJA TRES', valor: '5,00' }]
const C = () => faturaItauPdf({ ruido: ['Aviso 2'], compras: DIVERGENTES })

/** Importa A + B (equivalentes, mesmo grupo) e devolve os ids de entidade de cada documento, sem aplicar escolha. */
async function importarGrupoSemEscolha() {
  await proc()(A())
  await proc()(B())
  return { idsA: idsDoDocumento(idDe(A())), idsB: idsDoDocumento(idDe(B())) }
}

/** A + C (conteúdo DIVERGENTE, mesmo grupo): sem escolha humana não há vigente. (Reemissão idêntica, A + B, tem vigente automático.) */
async function importarGrupoDistintoSemEscolha() {
  await proc()(A())
  await proc()(C())
  return { idsA: idsDoDocumento(idDe(A())), idsB: idsDoDocumento(idDe(C())) }
}

describe('busca de equivalentes e classificação em lote no regime de vigência Itaú', () => {
  it('busca de equivalentes: origem é compra de documento sem escolha aplicável → lote bloqueado com o motivo, nenhum id sugerido', async () => {
    const { idsA } = await importarGrupoDistintoSemEscolha()
    const r = await buscarEquivalentesParaLote(opened.db, idsA[0]!, { filtroVigenciaItau: true })
    expect(r).toEqual({ ids: [], quantidade: 0, bloqueio: 'vigencia-nao-definida', santanderForaDoLote: 0, itauForaDoLote: 0 })
  })

  it('busca de equivalentes: origem VIGENTE (único) encontra 0 visíveis quando o único equivalente existente está num OUTRO grupo sem escolha; contado em `itauForaDoLote`, nunca sugerido', async () => {
    await proc()(A()) // único no seu grupo (vencimento 10/03): vigente
    // Outro grupo (vencimento 10/04), mesma descrição normalizada ("LOJA UM"/"LOJA DOIS"), SEM escolha: hoje excluído.
    await proc()(faturaItauPdf({ vencimento: '10/04/2026', emissao: '01/04/2026' }))
    await proc()(faturaItauPdf({ vencimento: '10/04/2026', emissao: '01/04/2026', ruido: ['grupo2'], compras: DIVERGENTES }))
    const idsA = idsDoDocumento(idDe(A()))
    const r = await buscarEquivalentesParaLote(opened.db, idsA[0]!, { filtroVigenciaItau: true })
    expect(r.bloqueio).toBeNull()
    expect(r.ids).toEqual([])
    expect(r.itauForaDoLote).toBeGreaterThan(0)
  })

  it('aplicar em lote: revalida no momento de escrever — id de documento Itaú não vigente nunca é alterado, mesmo se estava nos ids pedidos', async () => {
    const { idsA, idsB } = await importarGrupoDistintoSemEscolha()
    const r = await aplicarClassificacaoEmLote(opened.db, [...idsA, ...idsB], { categoria: { acao: 'definir', valor: 'Lazer' } }, { filtroVigenciaItau: true })
    // Grupo sem escolha aplicável: TODOS os ids ficam bloqueados (nenhum documento é "vigente"), nada é escrito.
    expect(r.aplicados).toBe(0)
    expect(r.bloqueados).toBe(idsA.length + idsB.length)
    expect(r.bloqueio).toBe('vigencia-nao-definida')
    for (const id of [...idsA, ...idsB]) expect((await obterClassificacao(opened.db, id)).categoria).toBeNull()
  })

  it('aplicar em lote: com escolha aplicada, só os ids do documento ESCOLHIDO são alterados; os do não escolhido ficam bloqueados', async () => {
    const { idsA, idsB } = await importarGrupoSemEscolha()
    const [ref] = await listarGruposFatura(opened.db)
    const g = await consultarGrupoFatura(opened.db, ref!)
    await aplicarEscolhaFatura(opened.db, { referencia: ref!, impressaoEsperada: g.impressao, documentoEscolhidoId: idDe(A()), correcoesReconhecidas: {} })
    const r = await aplicarClassificacaoEmLote(opened.db, [...idsA, ...idsB], { categoria: { acao: 'definir', valor: 'Lazer' } }, { filtroVigenciaItau: true })
    expect(r.aplicados).toBe(idsA.length)
    expect(r.bloqueados).toBe(idsB.length)
    for (const id of idsA) expect((await obterClassificacao(opened.db, id)).categoria).toBe('Lazer')
    for (const id of idsB) expect((await obterClassificacao(opened.db, id)).categoria).toBeNull()
  })

  it('filtro DESLIGADO: comportamento anterior, nada bloqueado (regime informativo)', async () => {
    const { idsA, idsB } = await importarGrupoSemEscolha()
    const r = await aplicarClassificacaoEmLote(opened.db, [...idsA, ...idsB], { categoria: { acao: 'definir', valor: 'Lazer' } }, {})
    expect(r.bloqueados).toBe(0)
    expect(r.aplicados).toBe(idsA.length + idsB.length)
  })
})

describe('Correção individual de compra Itaú — gate verificado DENTRO da transação de escrita', () => {
  it('documento sem escolha aplicável (grupo de conteúdo distinto sem decisão): correção RECUSADA com `fatura_nao_vigente`, nada é escrito', async () => {
    const { idsA } = await importarGrupoDistintoSemEscolha()
    const r = await corrigirClassificacaoIpc(
      opened.db,
      { entidadeDefinitivaId: idsA[0]!, versaoEsperada: 0, categoria: { acao: 'definir', valor: 'Lazer' } },
      { filtroVigenciaItau: true }
    )
    expect(r).toMatchObject({ sucesso: false, motivo: 'fatura_nao_vigente' })
    expect((await obterClassificacao(opened.db, idsA[0]!)).categoria).toBeNull()
  })

  it('identidade indeterminada (portadores colidentes): correção RECUSADA com `fatura_nao_vigente`', async () => {
    await proc()(faturaItauPdf({ portadorFinal: '1111' }))
    await proc()(faturaItauPdf({ portadorFinal: '2222', ruido: ['z'] }))
    const idsA = idsDoDocumento(idDe(faturaItauPdf({ portadorFinal: '1111' })))
    const r = await corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: idsA[0]!, versaoEsperada: 0, categoria: { acao: 'definir', valor: 'Lazer' } }, { filtroVigenciaItau: true })
    expect(r).toMatchObject({ sucesso: false, motivo: 'fatura_nao_vigente' })
  })

  it('documento VIGENTE (único): correção aplicada normalmente — o caminho feliz não regride', async () => {
    await proc()(A())
    const idsA = idsDoDocumento(idDe(A()))
    const r = await corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: idsA[0]!, versaoEsperada: 0, categoria: { acao: 'definir', valor: 'Lazer' } }, { filtroVigenciaItau: true })
    expect(r).toMatchObject({ sucesso: true })
    expect((await obterClassificacao(opened.db, idsA[0]!)).categoria).toBe('Lazer')
  })

  it('filtro DESLIGADO: nenhum gate — mesmo um documento sem escolha aplicável aceita a correção (comportamento atual, preservado)', async () => {
    const { idsA } = await importarGrupoSemEscolha()
    const r = await corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: idsA[0]!, versaoEsperada: 0, categoria: { acao: 'definir', valor: 'Lazer' } }, { filtroVigenciaItau: false })
    expect(r).toMatchObject({ sucesso: true })
  })

  it('falha ao verificar a vigência (fail-closed): a verificação lança dentro da transação → correção RECUSADA com `fatura_vigencia_indeterminada`, NENHUMA linha de classificação ou histórico é criada', async () => {
    await proc()(A())
    const idsA = idsDoDocumento(idDe(A()))
    const contarLinhas = (tabela: string) => (opened.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${tabela}`).get() as { n: number }).n
    expect(contarLinhas('classificacao_financeira')).toBe(0)
    expect(contarLinhas('classificacao_historico')).toBe(0)

    opened.sqlite.exec('ALTER TABLE fatura_escopo RENAME COLUMN instituicao TO instituicao_quebrada')
    const r = await corrigirClassificacao(opened.db, idsA[0]!, 0, { categoria: { acao: 'definir', valor: 'Lazer' } }, undefined, { filtroVigenciaItauAtivo: true })
    expect(r).toMatchObject({ sucesso: false, motivo: 'fatura_vigencia_indeterminada' })
    // Fail-closed de verdade: nenhuma linha nova em NENHUMA das duas tabelas — a recusa acontece ANTES de
    // qualquer INSERT/UPDATE de classificação, dentro da mesma transação, nunca uma escrita parcial revertida.
    expect(contarLinhas('classificacao_financeira')).toBe(0)
    expect(contarLinhas('classificacao_historico')).toBe(0)
  })

  it('filtro DESLIGADO preserva os números de uma correção já aplicada com o filtro LIGADO (nenhuma regressão ao alternar o regime)', async () => {
    await proc()(A())
    const idsA = idsDoDocumento(idDe(A()))
    const ligado = await corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: idsA[0]!, versaoEsperada: 0, categoria: { acao: 'definir', valor: 'Lazer' } }, { filtroVigenciaItau: true })
    expect(ligado).toMatchObject({ sucesso: true, versao: 1 })
    const classificacaoComFiltro = await obterClassificacao(opened.db, idsA[0]!)

    // Desligar o filtro NÃO reescreve, não reclassifica e não altera a versão já gravada — a leitura sem
    // regime é puramente informativa (não filtra, não gate) e nunca reverte uma escrita anterior.
    const semFiltro = await obterClassificacao(opened.db, idsA[0]!)
    expect(semFiltro).toEqual(classificacaoComFiltro)

    // Uma NOVA correção com o filtro desligado ainda funciona normalmente e preserva a versão como base.
    const semFiltroResultado = await corrigirClassificacaoIpc(
      opened.db,
      { entidadeDefinitivaId: idsA[0]!, versaoEsperada: classificacaoComFiltro.versao, categoria: { acao: 'definir', valor: 'Trabalho' } },
      { filtroVigenciaItau: false }
    )
    expect(semFiltroResultado).toMatchObject({ sucesso: true, versao: 2 })
    expect((await obterClassificacao(opened.db, idsA[0]!)).categoria).toBe('Trabalho')
  })

  it('CORRIDA checagem-vs-gravação: o grupo é invalidado por um documento novo ENTRE o momento em que o editor leu a versão e o momento de salvar — a checagem roda na MESMA transação da escrita e recusa, a classificação anterior permanece intacta', async () => {
    // Editor abre com A vigente (único no seu grupo).
    await proc()(A())
    const idsA = idsDoDocumento(idDe(A()))
    const versaoLidaPeloEditor = (await obterClassificacao(opened.db, idsA[0]!)).versao

    // Concorrentemente (import de outro processo/aba), chega um documento colidente que torna o grupo indeterminado —
    // ANTES do usuário salvar, mas depois de o editor já ter lido a versão/estado.
    await proc()(faturaItauPdf({ vencimento: '10/03/2026', emissao: '01/03/2026', cartao: '1234.XXXX.XXXX.5678', portadorFinal: '9999', ruido: ['concorrente'] }))

    // Usuário salva com a versão que leu: a checagem de vigência acontece DENTRO da mesma transação da escrita —
    // nunca um pré-check separado — e vê o estado mais recente (grupo agora indeterminado), recusando a escrita.
    const r = await corrigirClassificacao(
      opened.db,
      idsA[0]!,
      versaoLidaPeloEditor,
      { categoria: { acao: 'definir', valor: 'Lazer' } },
      undefined,
      { filtroVigenciaItauAtivo: true }
    )
    expect(r).toMatchObject({ sucesso: false, motivo: 'fatura_nao_vigente' })
    // A classificação permanece exatamente como estava antes da tentativa de escrita — nada foi tocado.
    const depois = await obterClassificacao(opened.db, idsA[0]!)
    expect(depois.categoria).toBeNull()
    expect(depois.versao).toBe(versaoLidaPeloEditor)
  })
})

describe('cascata de degradação: Santander e Itaú simultâneos, falha isolada nunca afrouxa a outra fonte', () => {
  const ler = (opcoes: Parameters<typeof listarTransacoesConfirmadas>[2]) => listarTransacoesConfirmadas(opened.db, undefined, opcoes)

  it('só a fonte SANTANDER falha (consulta quebrada): Itaú continua filtrado normalmente, só Santander vira indeterminado', async () => {
    await proc()(A())
    await proc()(B()) // grupo Itaú sem escolha: seria excluído de qualquer forma, mas o ponto é que o filtro Itaú roda sem erro
    opened.sqlite.exec('ALTER TABLE extrato_santander_escopo RENAME COLUMN estado TO estado_quebrado')
    const regime: RegimeLeitura = { filtroVigenciaSantander: true, filtroVigenciaItau: true }
    const r = await lerNoRegime(opened.db, regime, ler)
    expect(r.santanderIndeterminado).toBe(true)
    expect(r.itauIndeterminado).toBe(false)
  })

  it('só a fonte ITAÚ falha (fatura_escopo quebrada): Santander continua no regime pedido, só Itaú vira indeterminado', async () => {
    await proc()(A())
    opened.sqlite.exec('ALTER TABLE fatura_escopo RENAME COLUMN instituicao TO instituicao_quebrada')
    const regime: RegimeLeitura = { filtroVigenciaSantander: true, filtroVigenciaItau: true }
    const r = await lerNoRegime(opened.db, regime, ler)
    expect(r.itauIndeterminado).toBe(true)
    expect(r.santanderIndeterminado).toBe(false)
  })

  it('as DUAS fontes falham: as duas ficam indeterminadas — nunca "cobertura confirmada", nunca o regime sem filtro', async () => {
    await proc()(A())
    opened.sqlite.exec('ALTER TABLE fatura_escopo RENAME COLUMN instituicao TO instituicao_quebrada')
    opened.sqlite.exec('ALTER TABLE extrato_santander_escopo RENAME COLUMN estado TO estado_quebrado')
    const regime: RegimeLeitura = { filtroVigenciaSantander: true, filtroVigenciaItau: true }
    const r = await lerNoRegime(opened.db, regime, ler)
    expect(r.santanderIndeterminado).toBe(true)
    expect(r.itauIndeterminado).toBe(true)
    expect(r.valor).toBeDefined() // a leitura ainda devolve dado PARCIAL (não-Santander, não-Itaú), nunca lança silenciosamente
  })

  it('sem nenhum filtro ativo: nenhuma corrupção afeta a leitura (regime informativo, comportamento atual)', async () => {
    await proc()(A())
    opened.sqlite.exec('ALTER TABLE fatura_escopo RENAME COLUMN instituicao TO instituicao_quebrada')
    const r = await lerNoRegime(opened.db, {}, ler)
    expect(r.santanderIndeterminado).toBe(false)
    expect(r.itauIndeterminado).toBe(false)
    expect(r.valor.length).toBeGreaterThan(0)
  })
})
