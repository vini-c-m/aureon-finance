import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { avaliarVigenciaItau } from '../../app/persistence/repositorio-vigencia-itau.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { obterResumoHome } from '../../app/application/home.js'
import { obterResumoEscopoFaturas } from '../../app/application/escopo-faturas.js'
import {
  ATIVACAO_EM_PRODUCAO_LIBERADA_ITAU,
  NOME_VARIAVEL_FILTRO_VIGENCIA_ITAU,
  resolverModoFiltroVigenciaItau
} from '../../app/application/filtro-vigencia-itau.js'
import {
  aplicarEscolhaFatura,
  consultarGrupoFatura,
  listarGruposFatura
} from '../../app/persistence/repositorio-decisao-fatura.js'
import { CHAVE, COMPRAS_PADRAO, faturaC6Cifrada, faturaItauPdf, impressaoDados, impressaoNumeros, instalarCredenciaisSinteticas } from './helpers-escopo-fatura.js'

// Passagem por padrão (avaliação real); um teste força a falha da verificação, isolada de `avaliarProntidaoFiltroFaturas`
// (tabela diferente) — para provar o ramo `falhaVerificacao` do aviso sem derrubar a leitura inteira.
vi.mock('../../app/persistence/repositorio-vigencia-itau.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../app/persistence/repositorio-vigencia-itau.js')>()
  return { ...original, avaliarVigenciaItau: vi.fn(original.avaliarVigenciaItau) }
})

/**
 * Filtro de vigência Itaú ("filtro de vigência Itaú"): sem
 * competência mensal, o grupo é identidade do cartão + vencimento (nunca conta+mês). Banco descartável,
 * documentos sintéticos. Trava de produção fechada por padrão; ativa só em modo de teste com a variável de
 * ambiente própria.
 */
let tempDir: string
let opened: OpenedDatabase
let senhaC6: string
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-filtro-vigencia-itau-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  ;({ senhaC6 } = instalarCredenciaisSinteticas(tempDir))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(avaliarVigenciaItau).mockClear()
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

const A = () => faturaItauPdf() // 3 itens
const B = () => faturaItauPdf({ ruido: ['Aviso 1'] }) // equivalente a A
const C = () => faturaItauPdf({ ruido: ['Aviso 2'], compras: [COMPRAS_PADRAO[0]!, COMPRAS_PADRAO[1]!, { data: '07/02', estabelecimento: 'LOJA TRES', valor: '5,00' }, { data: '07/02', estabelecimento: 'LOJA CINCO', valor: '3,00' }] }) // diverge de A e B (versão que só contém resolveria sozinha)
const CONTEM = () => faturaItauPdf({ ruido: ['Aviso 4'], compras: [...COMPRAS_PADRAO, { data: '07/02', estabelecimento: 'LOJA TRES', valor: '5,00' }] }) // contém A e B
const D = () => faturaItauPdf({ ruido: ['Aviso 3'], compras: [...COMPRAS_PADRAO, { data: '08/02', estabelecimento: 'LOJA QUATRO', valor: '7,00' }] }) // contém A e B; conflita com C

describe('avaliarVigenciaItau — elegibilidade por grupo, recomputada na leitura', () => {
  it('documento único: seguro, sozinho no seu grupo', async () => {
    await proc()(A())
    const r = await avaliarVigenciaItau(opened.db)
    expect(r.documentosVigentes).toEqual(new Set([idDe(A())]))
    expect(r.porGrupo).toEqual([{ identidadeId: expect.any(String), periodoReferencia: '2026-03-10', estado: 'seguro', documentoVigenteId: idDe(A()) }])
    expect(r.documentosNaoAtribuiveis).toBe(0)
    expect(r.coberturaGlobalConfirmada).toBe(true)
  })

  it('reemissão IDÊNTICA (equivalente) SEM escolha: vigente automático, determinístico e independente da ordem; só um documento soma', async () => {
    await proc()(A())
    await proc()(B())
    const esperado = [idDe(A()), idDe(B())].sort()[0]!
    const r = await avaliarVigenciaItau(opened.db)
    expect(r.documentosVigentes).toEqual(new Set([esperado]))
    expect(r.porGrupo).toEqual([{ identidadeId: expect.any(String), periodoReferencia: '2026-03-10', estado: 'seguro', documentoVigenteId: esperado, vigenciaAutomatica: true }])
    // ordem inversa de importação, outro banco: o mesmo vigente
    await closeDatabase(opened)
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-filtro-vigencia-itau-'))
    opened = openDatabase(path.join(tempDir, 'aureon.db'))
    ;({ senhaC6 } = instalarCredenciaisSinteticas(tempDir))
    await proc()(B())
    await proc()(A())
    expect((await avaliarVigenciaItau(opened.db)).documentosVigentes).toEqual(new Set([esperado]))
  })

  it('reemissão idêntica com decisão humana ATIVA: a pessoa prevalece sobre o vigente automático', async () => {
    await proc()(A())
    await proc()(B())
    const automatico = [idDe(A()), idDe(B())].sort()[0]!
    const outro = automatico === idDe(A()) ? B() : A()
    const [ref] = await listarGruposFatura(opened.db)
    const g = await consultarGrupoFatura(opened.db, ref!)
    await aplicarEscolhaFatura(opened.db, { referencia: ref!, impressaoEsperada: g.impressao, documentoEscolhidoId: idDe(outro), correcoesReconhecidas: {} })
    const r = await avaliarVigenciaItau(opened.db)
    expect(r.documentosVigentes).toEqual(new Set([idDe(outro)]))
    expect(r.porGrupo[0]).toEqual({ identidadeId: expect.any(String), periodoReferencia: '2026-03-10', estado: 'seguro', documentoVigenteId: idDe(outro) }) // sem a marca de automático
  })

  it('Parcial e fechada (a maior contém a menor) resolvem sozinhas: só a maior soma', async () => {
    await proc()(A())
    await proc()(CONTEM())
    const r = await avaliarVigenciaItau(opened.db)
    expect(r.documentosVigentes).toEqual(new Set([idDe(CONTEM())]))
    expect(r.porGrupo[0]).toMatchObject({ estado: 'seguro', vigenciaAutomatica: true })
  })

  it('conteúdo divergente SEM escolha (A e C): grupo inteiro excluído — nenhum vigente por aproximação', async () => {
    await proc()(A())
    await proc()(C())
    const r = await avaliarVigenciaItau(opened.db)
    expect(r.documentosVigentes.size).toBe(0)
    expect(r.porGrupo).toEqual([{ identidadeId: expect.any(String), periodoReferencia: '2026-03-10', estado: 'excluido', motivo: 'sem-escolha-aplicavel' }])
  })

  it('reemissão equivalente COM escolha ativa: só o documento escolhido é vigente', async () => {
    await proc()(A())
    await proc()(B())
    const [ref] = await listarGruposFatura(opened.db)
    const g = await consultarGrupoFatura(opened.db, ref!)
    await aplicarEscolhaFatura(opened.db, { referencia: ref!, impressaoEsperada: g.impressao, documentoEscolhidoId: idDe(A()), correcoesReconhecidas: {} })
    const r = await avaliarVigenciaItau(opened.db)
    expect(r.documentosVigentes).toEqual(new Set([idDe(A())]))
    expect(r.porGrupo).toEqual([{ identidadeId: expect.any(String), periodoReferencia: '2026-03-10', estado: 'seguro', documentoVigenteId: idDe(A()) }])
  })

  it('divergência entre três documentos: sem escolha, grupo inteiro fica excluído', async () => {
    await proc()(A())
    await proc()(B())
    await proc()(C())
    const r = await avaliarVigenciaItau(opened.db)
    expect(r.documentosVigentes.size).toBe(0)
    expect(r.porGrupo).toHaveLength(1)
    expect(r.porGrupo[0]!.estado).toBe('excluido')
  })

  it('identidade colidente ou insuficiente: grupo inteiro `indeterminado`, nunca escolhido por aproximação', async () => {
    await proc()(faturaItauPdf({ portadorFinal: '1111' }))
    await proc()(faturaItauPdf({ portadorFinal: '2222', ruido: ['z'] }))
    const r = await avaliarVigenciaItau(opened.db)
    expect(r.documentosVigentes.size).toBe(0)
    expect(r.porGrupo.every((g) => g.estado === 'excluido' && g.motivo === 'identidade-indeterminada')).toBe(true)
    expect(r.documentosNaoAtribuiveis).toBe(2)
    expect(r.coberturaGlobalConfirmada).toBe(false)
  })

  it('documento único que DEPOIS recebe um terceiro documento colidente: deixa de ser vigente, inclusive após reabrir o banco (reinício simulado)', async () => {
    await proc()(faturaItauPdf({ portadorFinal: '1111' }))
    const antes = await avaliarVigenciaItau(opened.db)
    expect(antes.documentosVigentes).toEqual(new Set([idDe(faturaItauPdf({ portadorFinal: '1111' }))]))

    await proc()(faturaItauPdf({ portadorFinal: '2222', ruido: ['novo-documento-colidente'] }))
    const depois = await avaliarVigenciaItau(opened.db)
    expect(depois.documentosVigentes.size).toBe(0)
    expect(depois.porGrupo.every((g) => g.motivo === 'identidade-indeterminada')).toBe(true)

    // Reinício simulado: fecha e reabre a conexão do banco — recalcula do zero, nunca confia em estado antigo em memória.
    await closeDatabase(opened)
    opened = openDatabase(path.join(tempDir, 'aureon.db'))
    const reaberto = await avaliarVigenciaItau(opened.db)
    expect(reaberto.documentosVigentes.size).toBe(0)
  })

  it('grupo com decisão ativa mas conjunto DIVERGENTE do atual (documento novo chegou): reconfere o conjunto, nunca confia em `estado = ativa` sozinho', async () => {
    await proc()(A())
    await proc()(B())
    const [ref] = await listarGruposFatura(opened.db)
    const g = await consultarGrupoFatura(opened.db, ref!)
    await aplicarEscolhaFatura(opened.db, { referencia: ref!, impressaoEsperada: g.impressao, documentoEscolhidoId: idDe(A()), correcoesReconhecidas: {} })
    // A decisão ativa (conjunto {A,B}) fica desatualizada quando C chega; a avaliação do grupo na importação já
    // invalida (vira `invalidada`), mas mesmo que não tivesse invalidado, `avaliarVigenciaItau` reconfere.
    await proc()(C())
    const r = await avaliarVigenciaItau(opened.db)
    // Grupo agora tem 3 membros, decisão antiga (conjunto de 2) não bate mais: excluído, nunca reaproveita A como vigente.
    expect(r.porGrupo).toHaveLength(1)
    expect(r.porGrupo[0]!.estado).toBe('excluido')
  })

  it('documento legado sem escopo (sem identidade/referência) no mesmo banco de um grupo seguro: filtro continua excluindo só o legado, mas a cobertura GLOBAL não é confirmada', async () => {
    await proc()(A()) // vigente, unico
    await criarProcessadorComPromocaoAutomatica(opened.db)(faturaItauPdf({ vencimento: '10/06/2026', emissao: '01/06/2026', ruido: ['legado-sem-chave'] })) // sem escopo: sem chave da instalação
    const r = await avaliarVigenciaItau(opened.db)
    expect(r.documentosVigentes).toEqual(new Set([idDe(A())])) // leitura continua excluindo só o legado — comportamento inalterado
    expect(r.porGrupo.find((g) => g.estado === 'seguro')).toBeTruthy()
    // Não pode ser "prova" de que o grupo vigente não duplica o legado: cobertura GLOBAL não confirmada.
    expect(r.coberturaGlobalConfirmada).toBe(false)
    expect(r.documentosNaoAtribuiveis).toBe(1)
  })

  it('C6 nunca participa do filtro Itaú (instituições independentes)', async () => {
    await proc()(A())
    await proc()(
      await faturaC6Cifrada(senhaC6, [
        { dataCompra: '05/02/2026', nomeCartao: 'TESTE T TESTE', finalCartao: '1111', categoria: 'Categoria Teste', descricao: 'LOJA C6', parcela: 'Única', valorDolares: 0, cotacaoReais: 0, valorReais: 10 }
      ])
    )
    const r = await avaliarVigenciaItau(opened.db)
    expect(r.documentosVigentes).toEqual(new Set([idDe(A())]))
    expect(r.porGrupo).toHaveLength(1)
  })
})

describe('filtro de leitura (regime): números mudam na Home (sem filtro de período), grupo seguro e excluído simultâneos', () => {
  it('Home dobra sem filtro e não duplica com o filtro ativo (fatura Itaú + reemissão equivalente)', async () => {
    await proc()(A())
    await proc()(B())
    const semFiltro = await obterResumoHome(opened.db, {})
    expect(semFiltro.movimentacoesConfirmadas).toBe(6) // 3 + 3: duplicado hoje sem filtro

    const [ref] = await listarGruposFatura(opened.db)
    const g = await consultarGrupoFatura(opened.db, ref!)
    await aplicarEscolhaFatura(opened.db, { referencia: ref!, impressaoEsperada: g.impressao, documentoEscolhidoId: idDe(A()), correcoesReconhecidas: {} })

    const comFiltro = await obterResumoHome(opened.db, { filtroVigenciaItau: true })
    expect(comFiltro.movimentacoesConfirmadas).toBe(3) // só A: nunca dobrado
  })

  it('fatura Itaú VIGENTE + documento legado SEM ESCOPO no mesmo banco: a MESMA leitura confere os números filtrados da Home E o aviso de totais parciais, coerentes entre si', async () => {
    await proc()(A()) // vigente, único no seu grupo
    await criarProcessadorComPromocaoAutomatica(opened.db)(faturaItauPdf({ vencimento: '10/06/2026', emissao: '01/06/2026', ruido: ['legado-sem-chave'] })) // sem escopo (sem chave da instalação)

    // Números FILTRADOS: o legado é excluído (sem chave para provar identidade), só as 3 compras de A contam —
    // nunca as 6 que apareceriam sem filtro algum.
    const semFiltro = await obterResumoHome(opened.db, {})
    expect(semFiltro.movimentacoesConfirmadas).toBe(6)
    const comFiltro = await obterResumoHome(opened.db, { filtroVigenciaItau: true })
    expect(comFiltro.movimentacoesConfirmadas).toBe(3)

    // Aviso de totais PARCIAIS: mesmo com o grupo de A `seguro`, a cobertura GLOBAL não pode ser confirmada
    // enquanto existir o documento legado sem identidade — a mesma verificação (`avaliarVigenciaItau`) que
    // decidiu os números acima também alimenta o aviso, nunca dois cálculos que possam divergir.
    const aviso = await obterResumoEscopoFaturas(opened.db, true)
    expect(aviso).toMatchObject({ estado: 'ok', filtroItauAtivo: true, semEscopo: 1, gruposSeguros: 1, gruposExcluidos: 0, coberturaGlobalConfirmada: false, falhaVerificacao: false, requerAtencao: true })

    // As duas leituras concordam: o mesmo `avaliarVigenciaItau` desta chamada explica tanto os 3 confirmados
    // (só o grupo seguro) quanto por que o aviso declara "não confirmado" (o legado é o motivo).
    const vigencia = await avaliarVigenciaItau(opened.db)
    expect(vigencia.documentosVigentes.size).toBe(1)
    expect(vigencia.coberturaGlobalConfirmada).toBe(false)
  })

  it('leitura direta (listarTransacoesConfirmadas) com um grupo seguro e um grupo excluído simultâneos: só o seguro entra, o excluído fica de fora — sem afetar o outro grupo', async () => {
    await proc()(A()) // grupo 1 (vencimento 10/03): unico, seguro
    await proc()(faturaItauPdf({ vencimento: '10/04/2026', emissao: '01/04/2026' })) // grupo 2 (vencimento 10/04)
    await proc()(faturaItauPdf({ vencimento: '10/04/2026', emissao: '01/04/2026', ruido: ['reemissao-grupo-2'], compras: [COMPRAS_PADRAO[0]!, { data: '07/02', estabelecimento: 'LOJA TRES', valor: '5,00' }] })) // conteúdo divergente do grupo 2, sem escolha

    const vigencia = await avaliarVigenciaItau(opened.db)
    const linhas = await listarTransacoesConfirmadas(opened.db, undefined, { itauDocumentosVigentes: vigencia.documentosVigentes })
    // 3 do grupo 1 (seguro) + 0 do grupo 2 (excluído, sem escolha) = 3.
    expect(linhas).toHaveLength(3)
  })

  it('sem regime (comportamento atual, intocado): todas as compras aparecem, mesmo duplicadas', async () => {
    await proc()(A())
    await proc()(B())
    const linhas = await listarTransacoesConfirmadas(opened.db)
    expect(linhas).toHaveLength(6)
  })

  it('nada muda quando o filtro está desligado: impressão de dados e números idêntica antes/depois de resolver a vigência', async () => {
    await proc()(A())
    await proc()(B())
    const dadosAntes = impressaoDados(opened.sqlite)
    const numerosAntes = await impressaoNumeros(opened)
    const [ref] = await listarGruposFatura(opened.db)
    const g = await consultarGrupoFatura(opened.db, ref!)
    await aplicarEscolhaFatura(opened.db, { referencia: ref!, impressaoEsperada: g.impressao, documentoEscolhidoId: idDe(A()), correcoesReconhecidas: {} })
    expect(impressaoDados(opened.sqlite)).toBe(dadosAntes)
    expect(await impressaoNumeros(opened)).toBe(numerosAntes) // sem regime ativo: números continuam iguais (a decisão não filtra nada sozinha)
  })
})

describe('aviso de escopo (obterResumoEscopoFaturas): texto e contagens refletem a MESMA avaliação do filtro', () => {
  it('filtro desligado: aviso continua informativo (comportamento atual, preservado)', async () => {
    await proc()(A())
    await proc()(B())
    const r = await obterResumoEscopoFaturas(opened.db, false)
    expect(r).toMatchObject({ estado: 'ok', filtroItauAtivo: false, gruposSeguros: 0, gruposExcluidos: 0, coberturaGlobalConfirmada: true, falhaVerificacao: false })
  })

  it('filtro ligado: grupos seguros/excluídos vêm da mesma avaliação usada pelo filtro de leitura', async () => {
    await proc()(A())
    await proc()(C())
    const r = await obterResumoEscopoFaturas(opened.db, true)
    expect(r).toMatchObject({ estado: 'ok', filtroItauAtivo: true, gruposSeguros: 0, gruposExcluidos: 1, coberturaGlobalConfirmada: true, falhaVerificacao: false, requerAtencao: true })
  })

  it('filtro ligado: reemissão idêntica é grupo SEGURO (vigente automático) e não pede atenção', async () => {
    await proc()(A())
    await proc()(B())
    const r = await obterResumoEscopoFaturas(opened.db, true)
    expect(r).toMatchObject({ estado: 'ok', filtroItauAtivo: true, gruposSeguros: 1, gruposExcluidos: 0, coberturaGlobalConfirmada: true, falhaVerificacao: false, requerAtencao: false })
  })

  it('falha ao avaliar a vigência: aviso declara falha de verificação, nunca "tudo certo"', async () => {
    await proc()(A())
    vi.mocked(avaliarVigenciaItau).mockRejectedValueOnce(new Error('falha sintética de leitura'))
    const r = await obterResumoEscopoFaturas(opened.db, true)
    expect(r).toMatchObject({ estado: 'ok', filtroItauAtivo: true, falhaVerificacao: true, coberturaGlobalConfirmada: false, requerAtencao: true })
  })
})

describe('trava de produção e ativação em modo de teste (filtro-vigencia-itau.ts) — LIGADA em produção (pós validação, aprovação explícita)', () => {
  it('a trava de código está aberta e produção liga sozinha quando a guarda está pronta, mesmo sem solicitação', async () => {
    expect(ATIVACAO_EM_PRODUCAO_LIBERADA_ITAU).toBe(true)
    const modo = await resolverModoFiltroVigenciaItau(opened.db, { modoTeste: false })
    expect(modo).toEqual({ ativo: true, guarda: 'pronta', itauIndeterminado: false }) // banco vazio: pronto
  })

  it('produção: liga mesmo SEM a variável de ambiente setada (a trava agora é só a constante, nunca a env var)', async () => {
    const modo = await resolverModoFiltroVigenciaItau(opened.db, { modoTeste: false, solicitacao: 'ativo' })
    expect(modo).toEqual({ ativo: true, guarda: 'pronta', itauIndeterminado: false })
  })

  it('trava explicitamente FECHADA por injeção de teste: produção volta ao regime informativo', async () => {
    const modo = await resolverModoFiltroVigenciaItau(opened.db, { modoTeste: false, ativacaoEmProducaoLiberada: false })
    expect(modo).toEqual({ ativo: false, motivo: 'producao-bloqueada' })
  })

  it('modo de teste sem solicitação: mesmo padrão da produção (ligado); desligamento só por override explícito', async () => {
    expect(await resolverModoFiltroVigenciaItau(opened.db, { modoTeste: true })).toEqual({ ativo: true, guarda: 'pronta', itauIndeterminado: false })
    expect(await resolverModoFiltroVigenciaItau(opened.db, { modoTeste: true, solicitacao: '' })).toEqual({ ativo: false, motivo: 'nao-solicitado' })
    expect(await resolverModoFiltroVigenciaItau(opened.db, { modoTeste: true, solicitacao: 'desligado' })).toEqual({ ativo: false, motivo: 'nao-solicitado' })
  })

  it('modo de teste com solicitação "ativo": liga e avalia a guarda (pronta quando tudo é `unico`)', async () => {
    await proc()(A())
    const modo = await resolverModoFiltroVigenciaItau(opened.db, { modoTeste: true, solicitacao: 'ativo' })
    expect(modo).toEqual({ ativo: true, guarda: 'pronta', itauIndeterminado: false })
  })

  it('guarda BLOQUEADA quando há grupo divergente sem escolha aplicável — filtro segue ativo, mas o estado é declarado', async () => {
    await proc()(A())
    await proc()(C())
    const modo = await resolverModoFiltroVigenciaItau(opened.db, { modoTeste: true, solicitacao: 'ativo' })
    expect(modo).toEqual({ ativo: true, guarda: 'bloqueada', itauIndeterminado: false })
  })

  it('reemissão idêntica NÃO bloqueia a guarda: o vigente automático resolve o grupo', async () => {
    await proc()(A())
    await proc()(B())
    const modo = await resolverModoFiltroVigenciaItau(opened.db, { modoTeste: true, solicitacao: 'ativo' })
    expect(modo).toEqual({ ativo: true, guarda: 'pronta', itauIndeterminado: false })
  })

  it('falha ao avaliar a guarda: `indeterminada`, nunca lança para o chamador', async () => {
    await proc()(A())
    opened.sqlite.exec('ALTER TABLE fatura_escopo RENAME COLUMN instituicao TO instituicao_quebrada')
    const modo = await resolverModoFiltroVigenciaItau(opened.db, { modoTeste: true, solicitacao: 'ativo' })
    expect(modo).toEqual({ ativo: true, guarda: 'indeterminada', itauIndeterminado: true })
  })

  it('nome da variável de ambiente é PRÓPRIO do Itaú (nunca reaproveita a do Santander)', () => {
    expect(NOME_VARIAVEL_FILTRO_VIGENCIA_ITAU).toBe('AUREON_FILTRO_VIGENCIA_ITAU')
  })
})
