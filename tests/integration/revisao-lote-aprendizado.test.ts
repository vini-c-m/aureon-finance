import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { promoverItensElegiveis } from '../../app/application/promover-pendentes.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { registrarExcecaoNaTransacao } from '../../app/persistence/repositorio-regra-aprendida-transacao.js'
import { aplicarDecisaoLote, desfazerDecisaoLote, previaDecisaoLote, validarPreviaLoteInput } from '../../app/application/revisao-lote-classificacao.js'
import { obterRevisaoLote } from '../helpers/revisao-lote-todos.js'
import { corrigirClassificacaoIpc } from '../../app/application/classificacao.js'
import { obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { instalarVersaoBase } from '../../app/persistence/repositorio-base-conhecimento.js'
import { hashConteudoBase, montarBaseConhecimento } from '../../app/domain/base-conhecimento.js'
import type { GrupoRevisaoLoteIpc, RevisaoLoteIpc } from '../../app/application/ipc-contract.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * Revisão em lote: PRIORIDADE por impacto (nunca por valor), grupo seguro, exceções preservadas, sugestão do histórico e "lembrar esta escolha" (opt-in):
 * o lote em si nunca ensina; só quando pedido o EXEMPLO do grupo vira UMA decisão de ensino, desfeita junto com o lote. Banco descartável, documentos
 * Banco A 100% sintéticos pelo pipeline real. Cenário: 3 PIX p/ PESSOA A, 2 PIX p/ PESSOA B (valores MAIORES), 2 compras "MERCADO TESTE" (valores menores).
 */
let tempDir: string
let opened: OpenedDatabase
let seq = 0
const chave = () => `lote-${++seq}-abcdefgh`

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-lote-aprendizado-'))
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
      console.warn('[teste] não foi possível limpar ' + tempDir + ': ' + (e as Error).message)
    }
  }
})

const linha = (descricao: string, detalhe: string, valor: string, dia: string, mes = '03') => [`${dia}/${mes}/2026`, descricao, detalhe, '1', valor, 'Saída'] as const

async function cenario() {
  await importarTaxonomia(opened.db, [{ categoria: 'Casa', subcategoria: 'Reforma' }, { categoria: 'Casa', subcategoria: 'Limpeza' }])
  const bytes = await construirBancoASintetico([
    LINHA_SALDO_ANTERIOR,
    linha('PIX ENVIADO', 'PESSOA A TESTE', '-50,00', '02'),
    linha('PIX ENVIADO', 'PESSOA A TESTE', '-60,00', '03'),
    linha('PIX ENVIADO', 'PESSOA A TESTE', '-70,00', '04'),
    linha('PIX ENVIADO', 'PESSOA B TESTE', '-800,00', '05'),
    linha('PIX ENVIADO', 'PESSOA B TESTE', '-900,00', '06'),
    linha('MERCADO TESTE', '', '-30,00', '07'),
    linha('MERCADO TESTE', '', '-31,00', '08')
  ])
  await criarProcessadorComPersistencia(opened.db)(bytes)
  await promoverItensElegiveis(opened.db)
}

/** Mês seguinte, pelo caminho de produção (classifica na promoção, inclusive por regra aprendida). */
async function importarAbril(linhas: ReadonlyArray<ReadonlyArray<string>>) {
  const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ...linhas])
  await criarProcessadorComPromocaoAutomatica(opened.db)(bytes)
}

async function ler(): Promise<Extract<RevisaoLoteIpc, { estado: 'ok' }>> {
  const r = await obterRevisaoLote(opened.db)
  if (r.estado !== 'ok') throw new Error('revisão indisponível')
  return r
}
const grupoPor = (r: Awaited<ReturnType<typeof ler>>, rotuloContem: string, quantidade?: number): GrupoRevisaoLoteIpc => {
  const g = r.grupos.find((x) => x.rotulo.toUpperCase().includes(rotuloContem) && (quantidade === undefined || x.quantidade === quantidade))
  if (!g) throw new Error(`grupo ${rotuloContem} não encontrado`)
  return g
}
const ALVO = { categoria: 'Casa', subcategoria: 'Reforma', tipoEconomico: null }
const corpo = (g: GrupoRevisaoLoteIpc, extra: Partial<{ alvo: typeof ALVO; excluirMembros: string[]; lembrar: boolean }> = {}) => ({ grupoRef: g.ref, impressao: g.impressao, alvo: ALVO, excluirMembros: [] as string[], ...extra })
const regras = () => opened.db.selectFrom('regra_aprendida_classificacao_transacao').selectAll().execute()
const evidencias = () => opened.db.selectFrom('regra_aprendida_classificacao_transacao_evidencia').selectAll().execute()

describe('prioridade: impacto na cobertura, nunca o valor', () => {
  it('a ordem é por nº de movimentos; no empate o que continua rendendo (padrão aprendível N1) vem antes — o valor financeiro NÃO decide', async () => {
    await cenario()
    const r = await ler()
    expect(r.grupos.map((g) => g.quantidade)).toEqual([3, 2, 2])
    expect(r.grupos[0]!.rotulo).toContain('PESSOA A')
    // PESSOA B soma 10x o valor do MERCADO, mas o MERCADO (padrão exato, aprendível na hora) vem antes no empate
    expect(r.grupos[1]!.rotulo).toContain('MERCADO')
    expect(r.grupos[2]!.rotulo).toContain('PESSOA B')
    expect(r.grupos[1]!.ensina).toEqual({ nivel: 'N1', ativaNaHora: true, regraExistente: null })
    expect(r.grupos[2]!.ensina).toMatchObject({ nivel: 'N2', ativaNaHora: false })
  })

  it('grupos seguros trazem seguro=true; a quantidade afetada vem na prévia ANTES de gravar', async () => {
    await cenario()
    const g = grupoPor(await ler(), 'MERCADO')
    expect(g.seguro).toBe(true)
    expect(await previaDecisaoLote(opened.db, corpo(g))).toMatchObject({ resultado: 'ok', quantidade: 2, ensinaDepois: null })
    expect(await opened.db.selectFrom('classificacao_lote').selectAll().execute()).toHaveLength(0)
  })
})

describe('"lembrar esta escolha": opt-in, uma única decisão, reversível', () => {
  it('sem lembrar o lote NÃO ensina (regra anterior preservada): nenhuma regra, nenhuma evidência', async () => {
    await cenario()
    expect(await aplicarDecisaoLote(opened.db, { ...corpo(grupoPor(await ler(), 'MERCADO')), chaveSolicitacao: chave() })).toMatchObject({ resultado: 'aplicado', aplicados: 2 })
    expect(await regras()).toHaveLength(0)
    expect(await evidencias()).toHaveLength(0)
  })

  it('N1 (texto exato): a prévia avisa, o exemplo vira UMA evidência (não duas) e a regra fica ATIVA; um movimento novo igual é classificado sozinho', async () => {
    await cenario()
    const g = grupoPor(await ler(), 'MERCADO')
    expect((await previaDecisaoLote(opened.db, corpo(g, { lembrar: true }))) as { ensinaDepois: unknown }).toMatchObject({ ensinaDepois: { nivel: 'N1', ativaNaHora: true } })
    expect(await aplicarDecisaoLote(opened.db, { ...corpo(g, { lembrar: true }), chaveSolicitacao: chave() })).toMatchObject({ resultado: 'aplicado', aplicados: 2 })
    const rs = await regras()
    expect(rs).toHaveLength(1)
    expect(rs[0]).toMatchObject({ nivel: 'N1', status: 'ativa', categoria: 'Casa', subcategoria: 'Reforma' })
    expect(await evidencias()).toHaveLength(1) // UMA decisão, não uma por movimento

    await importarAbril([linha('MERCADO TESTE', '', '-33,00', '10', '04')])
    const novo = (await listarTransacoesConfirmadas(opened.db)).filter((t) => t.descricao === 'MERCADO TESTE' && String(t.data ?? '').includes('04'))
    expect(novo.length).toBeGreaterThan(0)
    const c = await obterClassificacao(opened.db, novo[0]!.id)
    expect(c).toMatchObject({ categoria: 'Casa', subcategoria: 'Reforma' })
  })

  it('N2 (PIX com contraparte): vira candidata; o movimento novo NÃO é classificado sozinho; a 2ª decisão (outro mês) ativa a regra', async () => {
    await cenario()
    const g = grupoPor(await ler(), 'PESSOA A', 3)
    expect((await previaDecisaoLote(opened.db, corpo(g, { lembrar: true }))) as { ensinaDepois: unknown }).toMatchObject({ ensinaDepois: { nivel: 'N2', ativaNaHora: false } })
    await aplicarDecisaoLote(opened.db, { ...corpo(g, { lembrar: true }), chaveSolicitacao: chave() })
    expect(await regras()).toMatchObject([{ nivel: 'N2', status: 'candidata' }])

    await importarAbril([linha('PIX ENVIADO', 'PESSOA A TESTE', '-55,00', '10', '04')])
    const abril = (await listarTransacoesConfirmadas(opened.db)).filter((t) => t.descricao === 'PIX ENVIADO' && t.categoria === null)
    expect(abril.length).toBeGreaterThan(0) // candidata nunca classifica sozinha

    const g2 = grupoPor(await ler(), 'PESSOA A', 1)
    await aplicarDecisaoLote(opened.db, { ...corpo(g2, { lembrar: true }), chaveSolicitacao: chave() })
    expect(await regras()).toMatchObject([{ nivel: 'N2', status: 'ativa' }]) // segunda decisão compatível, de outro momento
  })

  it('alvo que não se aprende (natureza estrutural) ou grupo que não ensina: lembrar é ignorado e o lote só classifica', async () => {
    await cenario()
    const g = grupoPor(await ler(), 'MERCADO')
    const natureza = { categoria: null, subcategoria: null, tipoEconomico: 'TransferenciaInterna' }
    const p = await previaDecisaoLote(opened.db, corpo(g, { alvo: natureza as never, lembrar: true }))
    expect(p).toMatchObject({ resultado: 'ok', ensinaDepois: null })
    await aplicarDecisaoLote(opened.db, { ...corpo(g, { alvo: natureza as never, lembrar: true }), chaveSolicitacao: chave() })
    expect(await regras()).toHaveLength(0)
  })

  it('desfazer o lote DESATIVA a regra que ele ensinou (nada apagado) e devolve os movimentos', async () => {
    await cenario()
    const g = grupoPor(await ler(), 'MERCADO')
    const ap = await aplicarDecisaoLote(opened.db, { ...corpo(g, { lembrar: true }), chaveSolicitacao: chave() })
    if (ap.resultado !== 'aplicado') throw new Error('aplicação esperada')
    const r = await desfazerDecisaoLote(opened.db, { loteRef: ap.loteRef, chaveSolicitacao: chave() })
    expect(r).toMatchObject({ resultado: 'revertido', revertidos: 2, naoRevertidos: 0, regraDesativada: true })
    expect(await regras()).toMatchObject([{ status: 'desativada' }])
    expect((await listarTransacoesConfirmadas(opened.db)).filter((t) => t.descricao === 'MERCADO TESTE' && t.categoria === null)).toHaveLength(2)
    // movimento novo igual NÃO é mais classificado sozinho
    await importarAbril([linha('MERCADO TESTE', '', '-33,00', '10', '04')])
    expect((await listarTransacoesConfirmadas(opened.db)).filter((t) => t.descricao === 'MERCADO TESTE' && t.categoria === null).length).toBe(3)
  })

  it('desfazer um lote que NÃO ensinou não mexe em regra de outra decisão; e se a regra foi alterada depois por outra decisão sua, ela é mantida', async () => {
    await cenario()
    const g = grupoPor(await ler(), 'MERCADO')
    const ap = await aplicarDecisaoLote(opened.db, { ...corpo(g, { lembrar: true }), chaveSolicitacao: chave() })
    if (ap.resultado !== 'aplicado') throw new Error('aplicação esperada')
    // decisão posterior sua, noutro movimento do mesmo padrão, para OUTRO alvo (a regra muda por decisão posterior)
    await importarAbril([linha('MERCADO TESTE', '', '-33,00', '10', '04')])
    const novo = (await listarTransacoesConfirmadas(opened.db)).find((t) => t.descricao === 'MERCADO TESTE' && String(t.data ?? '').includes('04'))!
    const c = await obterClassificacao(opened.db, novo.id)
    await corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: novo.id, versaoEsperada: c.versao, categoria: { acao: 'definir', valor: 'Casa' }, subcategoria: { acao: 'definir', valor: 'Limpeza' } })
    const antes = await regras()
    const r = await desfazerDecisaoLote(opened.db, { loteRef: ap.loteRef, chaveSolicitacao: chave() })
    expect(r).toMatchObject({ resultado: 'revertido' })
    expect((r as { regraDesativada?: boolean }).regraDesativada).toBeUndefined() // a regra já era de uma decisão posterior
    expect((await regras())[0]!.status).toBe(antes[0]!.status)
  })

  it('a entrada valida "lembrar" como booleano', () => {
    const base = { grupoRef: 'g' + 'a'.repeat(12), impressao: 'a'.repeat(32), alvo: ALVO, excluirMembros: [] }
    expect(validarPreviaLoteInput({ ...base, lembrar: true }).lembrar).toBe(true)
    expect(validarPreviaLoteInput(base).lembrar).toBe(false)
    expect(() => validarPreviaLoteInput({ ...base, lembrar: 'sim' })).toThrow()
  })
})

describe('grupo não seguro nunca ensina; exceções são preservadas', () => {
  it('contraparte possivelmente cortada pelo emissor (Santander, 25 caracteres): seguro=false e sem opção de lembrar', async () => {
    const { ensinoPossivelParaTeste } = await import('../../app/domain/revisao-lote-classificacao.js').then((m) => ({ ensinoPossivelParaTeste: m.grupoEhSeguro }))
    expect(ensinoPossivelParaTeste({ sentido: 'saida', possivelmenteTruncado: true, creditoContaSalario: false })).toBe(false)
    expect(ensinoPossivelParaTeste({ sentido: 'saida', possivelmenteTruncado: false, creditoContaSalario: true })).toBe(false)
    expect(ensinoPossivelParaTeste({ sentido: 'indefinido', possivelmenteTruncado: false, creditoContaSalario: false })).toBe(false)
    expect(ensinoPossivelParaTeste({ sentido: 'saida', possivelmenteTruncado: false, creditoContaSalario: false })).toBe(true)
  })

  it('movimento que você recusou antes (exceção) chega marcado no grupo; os outros não', async () => {
    await cenario()
    const antes = grupoPor(await ler(), 'MERCADO')
    expect(antes.membros.every((m) => !m.excecao)).toBe(true)
    const id = (await listarTransacoesConfirmadas(opened.db)).find((t) => t.descricao === 'MERCADO TESTE')!.id
    await opened.db.transaction().execute((trx) => registrarExcecaoNaTransacao(trx, { entidadeDefinitivaId: id }))
    const depois = grupoPor(await ler(), 'MERCADO')
    expect(depois.membros.filter((m) => m.excecao)).toHaveLength(1)
  })
})

describe('sugestão do histórico do usuário com UMA compra (preservada, mas fraca para classificar sozinha)', () => {
  it('regra do pacote em revisão só por suporte insuficiente pré-seleciona a categoria no grupo; texto de transferência (PIX) nunca recebe', async () => {
    await cenario()
    const { conteudo, resumo } = montarBaseConhecimento({
      despesas: {
        planoDeContas: [{ categoria: 'Casa', subcategoria: 'Limpeza' }],
        tabRegras: [],
        historico: [{ palavraChave: 'MERCADO TESTE', categoria: 'Casa', subcategoria: 'Limpeza', sentido: 'saida', ancora: 'compra-unica' }, { palavraChave: 'PESSOA A TESTE', categoria: 'Casa', subcategoria: 'Limpeza', sentido: 'saida', ancora: 'compra-unica-2' }],
        regrasComplementares: [],
        extensoesTaxonomia: [],
        mapeamentoCategoriaEmissor: []
      },
      patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
    })
    expect(conteudo.despesas.regras.every((r) => r.motivos.length === 1 && r.motivos[0] === 'suporte_insuficiente')).toBe(true)
    await instalarVersaoBase(opened.db, { versao: 1, hashConteudo: hashConteudoBase(conteudo), conteudo, resumo })
    const r = await ler()
    expect(grupoPor(r, 'MERCADO').sugestao).toMatchObject({ categoria: 'Casa', subcategoria: 'Limpeza', fonte: 'historico-do-cliente', baseadaEm: 1 })
    expect(grupoPor(r, 'PESSOA A', 3).sugestao).toBeNull() // PIX com contraparte: mesma pessoa não implica mesma finalidade
    // a regra fraca NÃO classifica sozinha: os movimentos seguem pendentes
    expect((await listarTransacoesConfirmadas(opened.db)).filter((t) => t.categoria !== null)).toHaveLength(0)
  })
})

describe('Sugestões de um clique (plataforma de intermediação e classe de comerciante): só pré-seleção, nunca classificação silenciosa', () => {
  const compras = (n: number, nome: (i: number) => string, sub: string) => Array.from({ length: n }, (_, i) => ({ palavraChave: nome(i), categoria: 'Casa', subcategoria: sub, sentido: 'saida' as const, ancora: `${sub}-${i}` }))
  async function instalar(historico: ReturnType<typeof compras>) {
    const { conteudo, resumo } = montarBaseConhecimento({
      despesas: { planoDeContas: [{ categoria: 'Casa', subcategoria: 'Reforma' }, { categoria: 'Casa', subcategoria: 'Limpeza' }], tabRegras: [], historico, regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [] },
      patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
    })
    await instalarVersaoBase(opened.db, { versao: 1, hashConteudo: hashConteudoBase(conteudo), conteudo, resumo })
    return conteudo
  }

  it('histórico de PLATAFORMA (intermediário) com várias compras continua sem classificar sozinho, mas pré-seleciona no grupo', async () => {
    await importarTaxonomia(opened.db, [{ categoria: 'Casa', subcategoria: 'Reforma' }, { categoria: 'Casa', subcategoria: 'Limpeza' }])
    const conteudo = await instalar(compras(3, () => 'MERCADOLIVRE*TESTE', 'Reforma').map((c, i) => ({ ...c, ancora: `m${i}` })))
    expect(conteudo.despesas.regras.find((r) => r.chave === 'mercadolivre*teste')).toMatchObject({ estado: 'necessita_revisao', motivos: ['intermediario'] })
    await criarProcessadorComPersistencia(opened.db)(await construirBancoASintetico([LINHA_SALDO_ANTERIOR, linha('MERCADOLIVRE*TESTE', '', '-40,00', '02'), linha('MERCADOLIVRE*TESTE', '', '-41,00', '03')]))
    await promoverItensElegiveis(opened.db)
    const r = await ler()
    expect(grupoPor(r, 'MERCADOLIVRE').sugestao).toMatchObject({ categoria: 'Casa', subcategoria: 'Reforma', fonte: 'historico-do-cliente' })
    expect((await listarTransacoesConfirmadas(opened.db)).filter((t) => t.categoria !== null)).toHaveLength(0)
  })

  it('classe com 80% no mesmo destino vira sugestão (nunca regra ativa); PIX com o mesmo termo não recebe', async () => {
    await importarTaxonomia(opened.db, [{ categoria: 'Casa', subcategoria: 'Reforma' }, { categoria: 'Casa', subcategoria: 'Limpeza' }])
    const conteudo = await instalar([...compras(8, (i) => `estacionamento loja ${i}`, 'Limpeza'), ...compras(2, (i) => `estacionamento filial ${i}`, 'Reforma')])
    expect(conteudo.despesas.regras.filter((r) => r.origens.includes('classe') && r.estado === 'ativa')).toHaveLength(0)
    expect(conteudo.despesas.regras.find((r) => r.chave === 'estacionamento' && r.origens.includes('classe'))).toMatchObject({ estado: 'necessita_revisao', motivos: ['pureza_insuficiente'] })
    await criarProcessadorComPersistencia(opened.db)(
      await construirBancoASintetico([LINHA_SALDO_ANTERIOR, linha('ESTACIONAMENTO CENTRAL', '', '-20,00', '02'), linha('ESTACIONAMENTO CENTRAL', '', '-21,00', '03'), linha('PIX ENVIADO', 'ESTACIONAMENTO PESSOA', '-22,00', '04')])
    )
    await promoverItensElegiveis(opened.db)
    const r = await ler()
    expect(grupoPor(r, 'ESTACIONAMENTO CENTRAL').sugestao).toMatchObject({ categoria: 'Casa', subcategoria: 'Limpeza', fonte: 'classe-do-comerciante' })
    expect(grupoPor(r, 'PIX').sugestao).toBeNull()
    expect((await listarTransacoesConfirmadas(opened.db)).filter((t) => t.categoria !== null)).toHaveLength(0) // nada classificado sem a decisão da pessoa
  })
})
