import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { declararCompetenciaFaturaC6, revogarCompetenciaFaturaC6, mapaCompetenciaFaturaC6, listarDecisoesFaturaC6, listarPendenciasFaturaC6, listarHistoricoDecisaoFaturaC6 } from '../../app/persistence/repositorio-decisao-fatura-c6.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { construirFaturaC6Sintetica, LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'

/**
 * Transições da resolução humana C6: declaração, alteração (novo mês para o mesmo documento), revogação
 * (fatia anterior), documento novo (fatia anterior) e decisões CONCORRENTES. Em toda transição, uma compra
 * nunca pode aparecer em dois meses ao mesmo tempo; documento sem decisão válida fica fora de TODOS os meses,
 * com aviso — nunca vira zero confirmado.
 */
let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-c6-transicoes-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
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

function instalarCredencial(arquivo: string, senha: string): string {
  process.env['LOCALAPPDATA'] = path.join(tempDir, 'AppData')
  const dirSecrets = path.join(tempDir, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dirSecrets, { recursive: true })
  const protegido = Dpapi.protectData(Buffer.from(senha, 'utf16le'), null, 'CurrentUser')
  writeFileSync(path.join(dirSecrets, arquivo), Buffer.from(protegido).toString('hex'), 'utf-8')
  return senha
}

async function importarFaturaC6(linhas = [LINHA_UNICA]): Promise<string> {
  const senha = instalarCredencial('c6-fatura-master.dpapi', 'senha-teste-transicoes-c6-000')
  const bytes = new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica({ linhas })), { password: senha }))
  await criarProcessadorComPromocaoAutomatica(opened.db)(bytes)
  return identificarDocumentoFisico(bytes).id
}

describe('alteração — mudar o mês de uma decisão já ativa (mesmo documento)', () => {
  it('declarar março, depois alterar para abril: a compra só aparece em abril, nunca também em março', async () => {
    const doc = await importarFaturaC6()
    await declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3 })

    const marcoAntes = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    expect(marcoAntes.despesasIdentificadas.parcelas.compraFaturaC6).toEqual({ quantidade: 1, total: '50.00' })

    // Alteração: mesmo documento, novo mês — invalida a decisão anterior automaticamente (documento já coberto).
    await declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 4 })

    const marcoDepois = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    const abrilDepois = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 4 })
    expect(marcoDepois.despesasIdentificadas.parcelas.compraFaturaC6).toEqual({ quantidade: 0, total: null }) // nunca mais em março
    expect(abrilDepois.despesasIdentificadas.parcelas.compraFaturaC6).toEqual({ quantidade: 1, total: '50.00' }) // só em abril

    const decisoes = await listarDecisoesFaturaC6(opened.db)
    expect(decisoes.filter((d) => d.estado === 'ativa')).toHaveLength(1)
    expect(decisoes.filter((d) => d.estado === 'invalidada')).toHaveLength(1)
  })
})

describe('decisões CONCORRENTES — mesmo documento, duas declarações disparadas sem aguardar uma pela outra', () => {
  it('só uma decisão sobrevive ativa ao final; a compra aparece em EXATAMENTE um mês, nunca nos dois nem em nenhum', async () => {
    const doc = await importarFaturaC6()

    // Duas declarações concorrentes para o MESMO documento, meses diferentes — nenhuma aguarda a outra terminar.
    const resultados = await Promise.allSettled([
      declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3 }),
      declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 4 })
    ])
    // As duas podem ter sucesso (uma decisão inserida por vez, a segunda invalida a primeira) — nunca uma exceção inesperada.
    for (const r of resultados) expect(r.status).toBe('fulfilled')

    const decisoes = await listarDecisoesFaturaC6(opened.db)
    const ativas = decisoes.filter((d) => d.estado === 'ativa')
    expect(ativas).toHaveLength(1) // exatamente uma decisão ativa ao final, nunca duas nem zero

    const marco = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    const abril = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 4 })
    const totalMeses = marco.despesasIdentificadas.parcelas.compraFaturaC6.quantidade + abril.despesasIdentificadas.parcelas.compraFaturaC6.quantidade
    expect(totalMeses).toBe(1) // a compra aparece em EXATAMENTE um mês — nunca nos dois, nunca em nenhum

    const mapa = await mapaCompetenciaFaturaC6(opened.db)
    expect(mapa.size).toBe(1)
    expect([3, 4]).toContain(mapa.get(doc)?.mes)
  })

  it('dois documentos DISTINTOS declarados concorrentemente para meses diferentes: cada um no seu mês, nunca cruzados', async () => {
    const doc1 = await importarFaturaC6([LINHA_UNICA])
    const doc2 = await importarFaturaC6([{ ...LINHA_UNICA, valorReais: 77 }])

    const [r1, r2] = await Promise.all([
      declararCompetenciaFaturaC6(opened.db, { documentos: [doc1], documentoEscolhidoId: doc1, ano: 2026, mes: 3 }),
      declararCompetenciaFaturaC6(opened.db, { documentos: [doc2], documentoEscolhidoId: doc2, ano: 2026, mes: 4 })
    ])
    expect(r1.invalidadas).toEqual([])
    expect(r2.invalidadas).toEqual([]) // documentos distintos: nenhuma invalidação cruzada, mesmo concorrente

    const mapa = await mapaCompetenciaFaturaC6(opened.db)
    expect(mapa.get(doc1)).toEqual({ ano: 2026, mes: 3 })
    expect(mapa.get(doc2)).toEqual({ ano: 2026, mes: 4 })
  })
})

describe('documento sem decisão válida — nunca vira zero confirmado', () => {
  it('mês sem NENHUM documento decidido: Financeiro declara cobertura pendente, nunca "0.00" como total confirmado', async () => {
    await importarFaturaC6() // nenhuma decisão declarada

    const f = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    expect(f.despesasIdentificadas.situacao).not.toBe('disponivel') // nunca "disponível com total 0,00"
    expect(f.despesasIdentificadas.total).toBeNull() // nunca "0.00"
    expect(f.despesasIdentificadas.cobertura.comprasFaturaC6SemDecisao).toBeGreaterThan(0)
  })

  it('documento com decisão INVALIDADA (superada por documento novo) volta a ficar fora de todos os meses, com aviso — nunca zero confirmado', async () => {
    const doc1 = await importarFaturaC6()
    await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1], documentoEscolhidoId: doc1, ano: 2026, mes: 3 })
    const comDecisao = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    expect(comDecisao.despesasIdentificadas.parcelas.compraFaturaC6.quantidade).toBe(1)

    // Documento novo invalida a decisão do doc1 sem incluí-lo na nova escolha (doc2 é o escolhido).
    const doc2 = await importarFaturaC6([{ ...LINHA_UNICA, valorReais: 33 }])
    await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1, doc2], documentoEscolhidoId: doc2, ano: 2026, mes: 5 })

    const marco = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    expect(marco.despesasIdentificadas.parcelas.compraFaturaC6.quantidade).toBe(0) // doc1 saiu de março
    expect(marco.despesasIdentificadas.total).toBeNull() // nunca 0,00 como se fosse confirmado

    const maio = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 5 })
    expect(maio.despesasIdentificadas.parcelas.compraFaturaC6.quantidade).toBe(1) // só doc2 (o escolhido) aparece em maio
  })
})

describe('repetição enquanto ATIVA — a mesma chave de solicitação (mesmo clique/retry) é idempotente, nunca duplica', () => {
  it('a MESMA chave de solicitação, com o MESMO conteúdo, enquanto a decisão continua ativa: reaproveita sem gravar de novo', async () => {
    const doc = await importarFaturaC6()
    const chaveSolicitacao = 'acao-humana-unico-clique'

    const d1 = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3, chaveSolicitacao })
    expect(d1.reaproveitado).toBe(false)

    // Retry da MESMA ação (ex.: reenvio de rede da mesma requisição) — mesma chave, mesmo conteúdo, decisão
    // ainda ativa: é reaproveitada, nunca cria uma segunda linha nem duplica histórico.
    const d2 = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3, chaveSolicitacao })
    expect(d2).toEqual({ decisaoId: d1.decisaoId, reaproveitado: true, invalidadas: [] })

    const decisoes = await listarDecisoesFaturaC6(opened.db)
    expect(decisoes).toHaveLength(1) // nenhuma linha nova, nenhuma duplicidade
    const historico = await listarHistoricoDecisaoFaturaC6(opened.db, d1.decisaoId)
    expect(historico).toHaveLength(1) // só a declaração original — o retry não grava um segundo evento
  })

  it('a MESMA chave com conteúdo DIFERENTE é recusada — nunca reaproveita uma solicitação nova sob a chave de outra', async () => {
    const doc1 = await importarFaturaC6()
    const doc2 = await importarFaturaC6([{ ...LINHA_UNICA, valorReais: 42 }])
    const chaveSolicitacao = 'chave-reutilizada-indevidamente'

    await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1], documentoEscolhidoId: doc1, ano: 2026, mes: 3, chaveSolicitacao })
    await expect(
      declararCompetenciaFaturaC6(opened.db, { documentos: [doc2], documentoEscolhidoId: doc2, ano: 2026, mes: 4, chaveSolicitacao })
    ).rejects.toThrow(/chave-solicitacao-reutilizada-com-conteudo-diferente/)

    expect(await mapaCompetenciaFaturaC6(opened.db)).toEqual(new Map([[doc1, { ano: 2026, mes: 3 }]])) // doc2 nunca ganhou competência
  })
})

describe('achado de auditori/pós-auditoria — declarar → revogar → declarar de novo (mesmos documentos/mês/ano) nunca falha silenciosamente, mas nunca reativa por conteúdo', () => {
  it('redeclarar SEM uma chave nova (mesmo conteúdo de uma decisão revogada) é SEMPRE recusada — nunca reativa por conteúdo sozinho', async () => {
    const doc = await importarFaturaC6()

    const d1 = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3 })
    expect(d1.reaproveitado).toBe(false)
    expect(await mapaCompetenciaFaturaC6(opened.db)).toEqual(new Map([[doc, { ano: 2026, mes: 3 }]]))
    expect(await listarPendenciasFaturaC6(opened.db)).toEqual([])

    const revogacao = await revogarCompetenciaFaturaC6(opened.db, { decisaoId: d1.decisaoId })
    expect(revogacao.reaproveitado).toBe(false)
    // Revogada: volta a ficar pendente, nenhuma competência confirmada para o documento.
    expect(await mapaCompetenciaFaturaC6(opened.db)).toEqual(new Map())
    expect(await listarPendenciasFaturaC6(opened.db)).toEqual([doc])

    // Correção pós-auditoria: sem uma `chaveSolicitacao` NOVA, os MESMOS documentos/escolhido/mês/ano de uma
    // decisão revogada caem na MESMA chave (por conteúdo) — nunca reativada automaticamente, mesmo sem nada
    // mais cobrindo o documento agora. Nenhuma escrita acontece.
    await expect(declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3 })).rejects.toThrow(
      /chave-solicitacao-nao-mais-valida/
    )
    expect(await mapaCompetenciaFaturaC6(opened.db)).toEqual(new Map()) // ausência de escrita confirmada
    expect(await listarPendenciasFaturaC6(opened.db)).toEqual([doc])
    const decisoesAposRecusa = await listarDecisoesFaturaC6(opened.db)
    expect(decisoesAposRecusa).toHaveLength(1)
    expect(decisoesAposRecusa[0]!.estado).toBe('revogada') // nunca reativada
  })

  it('redeclaração LEGÍTIMA (ação humana explícita, chave nova) com os MESMOS documentos/mês/ano de uma decisão revogada cria uma NOVA decisão — nunca fica pendente de novo', async () => {
    const doc = await importarFaturaC6()

    const d1 = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3 })
    await revogarCompetenciaFaturaC6(opened.db, { decisaoId: d1.decisaoId })
    expect(await listarPendenciasFaturaC6(opened.db)).toEqual([doc])

    // Redeclaração LEGÍTIMA — a UI gera uma chave NOVA para esta ação humana (nunca derivada do conteúdo),
    // mesmo os documentos/escolhido/mês/ano sendo idênticos aos da decisão revogada.
    const d2 = await declararCompetenciaFaturaC6(opened.db, {
      documentos: [doc],
      documentoEscolhidoId: doc,
      ano: 2026,
      mes: 3,
      chaveSolicitacao: 'acao-humana-redeclaracao-1'
    })
    expect(d2.decisaoId).not.toBe(d1.decisaoId) // NUNCA reativa a linha antiga — é uma decisão nova
    expect(d2.reaproveitado).toBe(false)

    expect(await mapaCompetenciaFaturaC6(opened.db)).toEqual(new Map([[doc, { ano: 2026, mes: 3 }]]))
    expect(await listarPendenciasFaturaC6(opened.db)).toEqual([]) // nunca mais pendente

    const financeiro = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    expect(financeiro.despesasIdentificadas.parcelas.compraFaturaC6.quantidade).toBe(1)

    // Histórico preserva a decisão revogada — nunca perde a linha do tempo; a nova decisão é uma linha própria.
    const decisoes = await listarDecisoesFaturaC6(opened.db)
    expect(decisoes).toHaveLength(2)
    expect(decisoes.find((d) => d.id === d1.decisaoId)?.estado).toBe('revogada')
    expect(decisoes.find((d) => d.id === d2.decisaoId)?.estado).toBe('ativa')
  })

  it('o ciclo sobrevive ao reinício do app (reabrir o banco): a redeclaração legítima (chave nova) continua ativa, nunca volta a pendente', async () => {
    const doc = await importarFaturaC6()
    const d1 = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 4 })
    await revogarCompetenciaFaturaC6(opened.db, { decisaoId: d1.decisaoId })
    const d2 = await declararCompetenciaFaturaC6(opened.db, {
      documentos: [doc],
      documentoEscolhidoId: doc,
      ano: 2026,
      mes: 4,
      chaveSolicitacao: 'acao-humana-redeclaracao-apos-reinicio'
    })

    // Simula reinício: fecha e reabre o MESMO arquivo de banco.
    const caminhoBanco = opened.path
    await closeDatabase(opened)
    opened = openDatabase(caminhoBanco)

    expect(await mapaCompetenciaFaturaC6(opened.db)).toEqual(new Map([[doc, { ano: 2026, mes: 4 }]]))
    expect(await listarPendenciasFaturaC6(opened.db)).toEqual([])
    const decisoes = await listarDecisoesFaturaC6(opened.db)
    expect(decisoes).toHaveLength(2)
    expect(decisoes.find((d) => d.id === d1.decisaoId)?.estado).toBe('revogada')
    expect(decisoes.find((d) => d.id === d2.decisaoId)?.estado).toBe('ativa')
  })

  it('declarar → revogar → alterar o mês na redeclaração: chave de solicitação diferente, cria uma NOVA decisão em vez de reativar a antiga', async () => {
    const doc = await importarFaturaC6()
    const d1 = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3 })
    await revogarCompetenciaFaturaC6(opened.db, { decisaoId: d1.decisaoId })

    // Mês diferente da declaração revogada — chave de solicitação diferente, então isto é uma decisão NOVA,
    // nunca a reativação da antiga (que continua revogada no histórico).
    const d2 = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 5 })
    expect(d2.decisaoId).not.toBe(d1.decisaoId)

    expect(await mapaCompetenciaFaturaC6(opened.db)).toEqual(new Map([[doc, { ano: 2026, mes: 5 }]]))
    const decisoes = await listarDecisoesFaturaC6(opened.db)
    expect(decisoes.find((d) => d.id === d1.decisaoId)?.estado).toBe('revogada')
    expect(decisoes.find((d) => d.id === d2.decisaoId)?.estado).toBe('ativa')
  })

  it('solicitação ATRASADA idêntica a uma declaração já revogada, chegando DEPOIS de uma decisão concorrente mais recente: é RECUSADA — nunca reativa a antiga nem invalida a mais nova', async () => {
    const doc = await importarFaturaC6()
    const original = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3 })
    await revogarCompetenciaFaturaC6(opened.db, { decisaoId: original.decisaoId })

    // Enquanto isso, OUTRA decisão (conteúdo diferente) resolve o mesmo documento para outro mês —
    // simula uma decisão concorrente/mais recente feita por outra sessão/aba.
    const maisRecente = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 6 })
    expect(maisRecente.reaproveitado).toBe(false)

    const decisoesAntes = await listarDecisoesFaturaC6(opened.db)
    const versoesAntes = decisoesAntes.map((d) => ({ id: d.id, estado: d.estado, versao: d.versao }))

    // A solicitação ORIGINAL (revogada), com o MESMO conteúdo de antes (mesma chave por conteúdo — nenhuma
    // chave nova foi gerada), chega atrasada — como se fosse um reenvio/retry tardio da primeira declaração.
    // Nunca pode reativar por cima da decisão mais recente, MESMO que nada mais estivesse ativo cobrindo o
    // documento (a recusa aqui é incondicional — não depende de `maisRecente` existir).
    await expect(declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3 })).rejects.toThrow(
      /chave-solicitacao-nao-mais-valida/
    )

    // Ausência de escrita confirmada: nenhuma decisão mudou de estado nem de versão pela tentativa recusada.
    const decisoesDepois = await listarDecisoesFaturaC6(opened.db)
    expect(decisoesDepois.map((d) => ({ id: d.id, estado: d.estado, versao: d.versao }))).toEqual(versoesAntes)
    expect(decisoesDepois.find((d) => d.id === maisRecente.decisaoId)?.estado).toBe('ativa') // intocada
    expect(decisoesDepois.find((d) => d.id === original.decisaoId)?.estado).toBe('revogada') // nunca reativada
    expect(await mapaCompetenciaFaturaC6(opened.db)).toEqual(new Map([[doc, { ano: 2026, mes: 6 }]]))
  })

  it('solicitação ATRASADA idêntica a uma declaração já INVALIDADA (por documento novo), chegando depois: é RECUSADA — nunca reativa a decisão superada', async () => {
    const doc1 = await importarFaturaC6()
    const original = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1], documentoEscolhidoId: doc1, ano: 2026, mes: 3 })

    // Documento novo reconhecido como a MESMA fatura invalida a decisão original (comportamento documentado
    // e intencional, distinto de revogação humana).
    const doc2 = await importarFaturaC6([{ ...LINHA_UNICA, valorReais: 55 }])
    const supersedente = await declararCompetenciaFaturaC6(opened.db, { documentos: [doc1, doc2], documentoEscolhidoId: doc2, ano: 2026, mes: 3 })
    expect(supersedente.invalidadas).toEqual([original.decisaoId])

    const decisoesAntes = await listarDecisoesFaturaC6(opened.db)
    const versoesAntes = decisoesAntes.map((d) => ({ id: d.id, estado: d.estado, versao: d.versao }))

    // Uma solicitação atrasada, idêntica à declaração ORIGINAL (já invalidada, mesma chave por conteúdo),
    // chega depois — nunca pode reviver a decisão superada nem tocar na que a substituiu.
    await expect(declararCompetenciaFaturaC6(opened.db, { documentos: [doc1], documentoEscolhidoId: doc1, ano: 2026, mes: 3 })).rejects.toThrow(
      /chave-solicitacao-nao-mais-valida/
    )

    // Ausência de escrita confirmada.
    const decisoesDepois = await listarDecisoesFaturaC6(opened.db)
    expect(decisoesDepois.map((d) => ({ id: d.id, estado: d.estado, versao: d.versao }))).toEqual(versoesAntes)
    expect(decisoesDepois.find((d) => d.id === original.decisaoId)?.estado).toBe('invalidada') // nunca reativada
    expect(decisoesDepois.find((d) => d.id === supersedente.decisaoId)?.estado).toBe('ativa') // intocada
  })
})
