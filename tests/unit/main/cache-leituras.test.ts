import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { criarCacheLeituras, geracaoSqlite, type GeracaoDados } from '../../../app/main/cache-leituras.js'
import { CANAIS_EM_CACHE, CANAIS_SOMENTE_LEITURA, resultadoCompleto } from '../../../app/main/canais-leitura.js'
import { CODIGO_BANCO_OCUPADO } from '../../../app/application/banco-ocupado.js'
import { IPC_CHANNELS } from '../../../app/application/ipc-contract.js'

/** Regras do cache de leituras por geração: nunca servir dado de geração, conexão, perfil ou estado de acesso anterior. */
function ambiente(opcoes: { limite?: number; desligado?: boolean } = {}) {
  const estado: GeracaoDados & { fechado: boolean } = { estrutura: 'conexao-1|liberado', dados: '0', emTransacao: false, fechado: false }
  const cache = criarCacheLeituras({ ...opcoes, esperaMaximaEscritaMs: 200, geracao: () => (estado.fechado ? null : { estrutura: estado.estrutura, dados: estado.dados, emTransacao: estado.emTransacao }) })
  let contador = 0
  const fonte = vi.fn(async () => ({ valor: ++contador }))
  const ler = (canal = 'a', argumentos: unknown[] = [], extra: Partial<Parameters<typeof cache.ler>[0]> = {}) =>
    cache.ler({ canal, argumentos, ler: fonte, ...extra }) as Promise<{ valor: number }>
  return { estado, cache, fonte, ler }
}
const adiado = <T>() => { let soltar!: (v: T) => void; const promessa = new Promise<T>((r) => { soltar = r }); return { promessa, soltar } }

describe('cache de leituras — acerto e invalidação', () => {
  it('repete do cache enquanto a geração é a mesma, separando por canal e argumentos', async () => {
    const a = ambiente()
    expect((await a.ler('a', [{ ano: 2026, mes: 3 }])).valor).toBe(1)
    expect((await a.ler('a', [{ ano: 2026, mes: 3 }])).valor).toBe(1)
    expect((await a.ler('a', [{ ano: 2026, mes: 4 }])).valor).toBe(2)
    expect((await a.ler('b', [{ ano: 2026, mes: 3 }])).valor).toBe(3)
    expect(a.fonte).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['dados gravados (total_changes/data_version/data)', (a: ReturnType<typeof ambiente>) => { a.estado.dados = '1' }],
    ['outra conexão: banco reaberto, substituído ou outro perfil', (a: ReturnType<typeof ambiente>) => { a.estado.estrutura = 'conexao-2|liberado' }],
    ['PIN bloqueado', (a: ReturnType<typeof ambiente>) => { a.estado.estrutura = 'conexao-1|bloqueado' }],
    ['época: restauração, canal de escrita, escrita de fundo', (a: ReturnType<typeof ambiente>) => { a.cache.invalidar() }],
    ['início e fim de uma escrita', (a: ReturnType<typeof ambiente>) => { a.cache.iniciarEscrita()() }]
  ])('%s descarta o que estava guardado', async (_nome, mudar) => {
    const a = ambiente()
    await a.ler()
    mudar(a)
    expect((await a.ler()).valor).toBe(2)
  })

  it('a guarda (PIN/continuidade) roda antes do cache: bloqueado, nada guardado é servido', async () => {
    const a = ambiente()
    await a.ler()
    await expect(a.ler('a', [], { guarda: () => { throw new Error('app-bloqueado') } })).rejects.toThrow('app-bloqueado')
  })

  it('banco fechado (restauração em andamento): nada é servido nem lido', async () => {
    const a = ambiente()
    await a.ler()
    a.estado.fechado = true
    await expect(a.ler()).rejects.toThrow(CODIGO_BANCO_OCUPADO)
    expect(a.fonte).toHaveBeenCalledTimes(1)
  })

  it('desligado: toda leitura vai à fonte', async () => {
    const a = ambiente({ desligado: true })
    await a.ler(); await a.ler()
    expect(a.fonte).toHaveBeenCalledTimes(2)
    expect(a.cache.tamanho()).toBe(0)
  })

  it('limite de entradas: nunca cresce além dele', async () => {
    const a = ambiente({ limite: 3 })
    for (let i = 0; i < 10; i++) await a.ler('a', [i])
    expect(a.cache.tamanho()).toBeLessThanOrEqual(3)
  })
})

describe('cache de leituras — leitura que atravessa gerações', () => {
  it('mudou no meio: o resultado velho não é devolvido nem guardado; refaz uma vez na geração nova', async () => {
    const a = ambiente()
    let vez = 0
    const fonte = async () => { vez += 1; if (vez === 1) a.estado.dados = 'nova'; return { valor: vez } }
    expect(await a.cache.ler({ canal: 'x', argumentos: [], ler: fonte })).toEqual({ valor: 2 })
    expect(await a.cache.ler({ canal: 'x', argumentos: [], ler: fonte })).toEqual({ valor: 2 })
    expect(vez).toBe(2)
  })

  it('mudou duas vezes: rejeita com o código de banco ocupado (nunca vazio, zero ou dado velho)', async () => {
    const a = ambiente()
    let vez = 0
    await expect(a.cache.ler({ canal: 'x', argumentos: [], ler: async () => { a.estado.dados = String(++vez); return { valor: vez } } })).rejects.toThrow(CODIGO_BANCO_OCUPADO)
    expect(vez).toBe(2)
    expect(a.cache.tamanho()).toBe(0)
  })

  it.each([
    ['outra conexão/perfil', (a: ReturnType<typeof ambiente>) => { a.estado.estrutura = 'conexao-2|liberado' }],
    ['época (restauração)', (a: ReturnType<typeof ambiente>) => { a.cache.invalidar() }]
  ])('troca de %s durante a leitura: o resultado anterior nunca chega a quem pediu', async (_n, mudar) => {
    const a = ambiente()
    const portao = adiado<void>()
    let vez = 0
    const pedido = a.cache.ler({ canal: 'x', argumentos: [], ler: async () => { const minha = ++vez; if (minha === 1) await portao.promessa; return { geracao: minha } } })
    await Promise.resolve()
    mudar(a)
    portao.soltar()
    await expect(pedido).resolves.toEqual({ geracao: 2 })
  })

  it('PIN bloqueado durante a leitura: a guarda recusa a nova tentativa; nada sai', async () => {
    const a = ambiente()
    let bloqueado = false
    await expect(a.cache.ler({
      canal: 'x', argumentos: [],
      guarda: () => { if (bloqueado) throw new Error('app-bloqueado') },
      ler: async () => { bloqueado = true; a.estado.estrutura = 'conexao-1|bloqueado'; return { segredo: 1 } }
    })).rejects.toThrow('app-bloqueado')
  })

  it('espera a escrita em andamento terminar antes de refazer a leitura', async () => {
    const a = ambiente()
    const ordem: string[] = []
    let fim: (() => void) | null = null
    let vez = 0
    const pedido = a.cache.ler({ canal: 'x', argumentos: [], ler: async () => { vez += 1; ordem.push(`leitura-${vez}`); if (vez === 1) { fim = a.cache.iniciarEscrita(); setTimeout(() => { ordem.push('escrita-terminou'); fim!() }, 20) } return vez } })
    await expect(pedido).resolves.toBe(2)
    expect(ordem).toEqual(['leitura-1', 'escrita-terminou', 'leitura-2'])
  })

  it('transação aberta: o resultado é entregue, mas nunca guardado', async () => {
    const a = ambiente()
    a.estado.emTransacao = true
    await a.ler(); await a.ler()
    expect(a.fonte).toHaveBeenCalledTimes(2)
    expect(a.cache.tamanho()).toBe(0)
  })

  it('pedidos iguais em voo compartilham uma única leitura', async () => {
    const a = ambiente()
    const portao = adiado<{ valor: number }>()
    const fonte = vi.fn(() => portao.promessa)
    const p = [1, 2, 3].map(() => a.cache.ler({ canal: 'x', argumentos: [], ler: fonte }))
    await Promise.resolve()
    portao.soltar({ valor: 7 })
    await expect(Promise.all(p)).resolves.toEqual([{ valor: 7 }, { valor: 7 }, { valor: 7 }])
    expect(fonte).toHaveBeenCalledTimes(1)
  })

  it('erro da fonte não é guardado; leitura comprometida (banco ocupado engolido) não é entregue a ninguém', async () => {
    const a = ambiente()
    await expect(a.cache.ler({ canal: 'x', argumentos: [], ler: async () => { throw new Error('falhou') } })).rejects.toThrow('falhou')
    await expect(a.cache.ler({ canal: 'x', argumentos: [], ler: async () => [], comprometida: () => true })).rejects.toThrow(CODIGO_BANCO_OCUPADO)
    expect(a.cache.tamanho()).toBe(0)
    expect((await a.ler('x')).valor).toBe(1)
  })

  it('resultado degradado é entregue, nunca guardado', async () => {
    const a = ambiente()
    await a.ler('a', [], { aceitar: () => false }); await a.ler('a', [], { aceitar: () => false })
    expect(a.fonte).toHaveBeenCalledTimes(2)
  })

  it('geracaoSqlite: conexão fechada = sem geração', () => {
    expect(geracaoSqlite({ open: false, inTransaction: false, prepare: () => { throw new Error('não deve consultar') } }, 'e')).toBeNull()
  })
})

describe('classificação dos canais', () => {
  const todos = new Set<string>(Object.values(IPC_CHANNELS))

  it('as listas só têm canais que existem e não se sobrepõem', () => {
    for (const c of [...CANAIS_EM_CACHE, ...CANAIS_SOMENTE_LEITURA]) expect(todos.has(c), c).toBe(true)
    expect([...CANAIS_EM_CACHE].filter((c) => CANAIS_SOMENTE_LEITURA.has(c))).toEqual([])
  })

  it('nenhum canal de escrita, credencial, backup ou OCR está no cache', () => {
    const verbos = /(Aplicar|Criar|Definir|Remover|Excluir|Reverter|Desfazer|Decidir|Declarar|Vincular|Revogar|Cadastrar|Editar|Cancelar|Executar|Confirmar|Renomear|Corrigir|Esquecer|Reativar|Adiar|Retomar|Escolher|Dispensar|Incorporar|Aceitar|Processar|Selecionar|Classificar|Informar|Resolver|Atualizar)([A-Z]|$)/
    const nomes = Object.entries(IPC_CHANNELS)
    for (const [nome, canal] of nomes) {
      if (!CANAIS_EM_CACHE.has(canal) && !CANAIS_SOMENTE_LEITURA.has(canal)) continue
      expect(nome, nome).not.toMatch(verbos)
      if (CANAIS_EM_CACHE.has(canal)) expect(nome).not.toMatch(/credencia|backup|ocr|perfil|privacidade/i)
    }
    expect(CANAIS_EM_CACHE.has(IPC_CHANNELS.financeiroComprasSemCompetencia)).toBe(false)
  })

  it('todo canal em cache é registrado pelo wrapper protegido do processo principal', () => {
    const fonte = readFileSync(path.resolve(process.cwd(), 'app/main/index.ts'), 'utf8')
    const registrados = new Set([...fonte.matchAll(/^\s+handle\(IPC_CHANNELS\.(\w+)/gm)].map((m) => (IPC_CHANNELS as Record<string, string>)[m[1]!]))
    for (const c of CANAIS_EM_CACHE) expect(registrados.has(c), c).toBe(true)
  })

  it('resultadoCompleto: falhas declaradas e dados não verificados nunca são guardados', () => {
    const mes = { integridadePromocao: { estado: 'completa' }, vigenciaSantander: { estado: 'ok' }, integridadeCartao: { estado: 'ok' }, competenciaC6Indeterminada: false, competenciaItauIndeterminada: false, documentosRecusados: 0, situacaoDocumental: {}, fontesDoMes: {}, cartoesForaDosTotais: { itens: [], indisponivel: false } }
    const canal = IPC_CHANNELS.financeiroResumoMensal
    expect(resultadoCompleto(canal, mes)).toBe(true)
    for (const ruim of [
      { integridadePromocao: { estado: 'indeterminada' } }, { vigenciaSantander: { estado: 'indeterminada' } }, { integridadeCartao: { estado: 'erro' } },
      { competenciaC6Indeterminada: true }, { competenciaItauIndeterminada: true }, { documentosRecusados: null }, { situacaoDocumental: null }, { fontesDoMes: undefined },
      { cartoesForaDosTotais: { itens: [], indisponivel: true } }
    ]) expect(resultadoCompleto(canal, { ...mes, ...ruim }), JSON.stringify(ruim)).toBe(false)
    expect(resultadoCompleto(IPC_CHANNELS.documentosRecusados, { estado: 'erro' })).toBe(false)
    expect(resultadoCompleto(IPC_CHANNELS.financeiroMesesDisponiveis, { periodos: [], c6MesesIndeterminados: true })).toBe(false)
    expect(resultadoCompleto(IPC_CHANNELS.pendenciasAdiadasResumo, { ativas: 0, itens: [], incompleto: true })).toBe(false)
    expect(resultadoCompleto(IPC_CHANNELS.homeResumo, { integridadePromocao: { estado: 'completa' }, vigenciaSantander: { estado: 'ok' }, competenciaC6Indeterminada: false, itauIndeterminado: true })).toBe(false)
    expect(resultadoCompleto(IPC_CHANNELS.movimentacoesListar, [])).toBe(true)
    expect(resultadoCompleto(IPC_CHANNELS.movimentacoesListar, undefined)).toBe(false)
  })
})
