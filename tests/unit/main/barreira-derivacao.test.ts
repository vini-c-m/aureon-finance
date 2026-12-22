import { describe, expect, it, vi } from 'vitest'
import { criarBarreiraDerivacao, type MarcadorPersistente } from '../../../app/application/barreira-derivacao'
import { CODIGO_BANCO_OCUPADO } from '../../../app/application/banco-ocupado'
import { IPC_CHANNELS } from '../../../app/application/ipc-contract'
import { CANAIS_EM_CACHE, CANAIS_QUE_DERIVAM, CANAIS_QUE_PUBLICAM_VALORES, CANAIS_SOMENTE_LEITURA, CANAIS_SOMENTE_LEITURA_COM_VALOR, CANAIS_SOMENTE_LEITURA_SEM_VALOR } from '../../../app/main/canais-leitura'

/** Marcador "durável" em memória: sobrevive à barreira (simula a tabela `derivacao_pendente`). */
function marcadorEmMemoria() {
  const linhas = new Map<number, { origem: string; etapa: string; tentativas: number }>()
  let seq = 0
  const m: MarcadorPersistente = {
    abrir: async (origem) => { linhas.set(++seq, { origem, etapa: 'iniciada', tentativas: 0 }); return seq },
    atualizar: async (id, etapa, tentativas) => { const l = linhas.get(id); if (l) { l.etapa = etapa; l.tentativas = tentativas } },
    fechar: async (id) => { linhas.delete(id) },
    listar: async () => [...linhas.entries()].map(([id, l]) => ({ id, origem: l.origem }))
  }
  return { m, linhas }
}
const portao = () => { let abrir!: () => void; const p = new Promise<void>((r) => { abrir = r }); return { p, abrir } }
const ceder = () => new Promise<void>((r) => setImmediate(r))

/** Estado "financeiro" do teste: a decisão grava um valor intermediário (provas velhas); o derivado leva ao final. */
function cenario(opcoes: { falhasNoDerivar?: number; esperaMaximaMs?: number } = {}) {
  const estado = { total: 'anterior' as string }
  let falhas = opcoes.falhasNoDerivar ?? 0
  const gate = { derivar: null as null | ReturnType<typeof portao> }
  const { m, linhas } = marcadorEmMemoria()
  const barreira = criarBarreiraDerivacao({
    marcador: m,
    esperaMaximaMs: opcoes.esperaMaximaMs,
    derivar: async () => {
      if (gate.derivar) await gate.derivar.p
      await ceder()
      if (falhas > 0) { falhas -= 1; throw new Error('falha-injetada') }
      estado.total = 'final'
    }
  })
  const gravar = async () => { await ceder(); estado.total = 'intermediario'; await ceder(); return 'decisao' }
  const ler = async () => { await ceder(); const v = estado.total; await ceder(); return v }
  return { estado, barreira, gravar, ler, linhas, gate }
}

describe('barreira de derivação (S3)', () => {
  it('leituras de todos os canais que publicam valores ficam pendentes durante a derivação e devolvem só o valor final', async () => {
    const c = cenario()
    c.gate.derivar = portao()
    const op = c.barreira.executar('teste', c.gravar)
    await ceder(); await ceder()
    const resultados: string[] = []
    const leituras = [...CANAIS_QUE_PUBLICAM_VALORES].map((canal) => c.barreira.ler(c.ler).then((v) => { resultados.push(`${canal}=${v}`) }))
    for (let i = 0; i < 10; i++) await ceder()
    expect(resultados).toEqual([]) // nenhuma devolveu nada com a derivação pausada (inclusive com a decisão já gravada)
    expect(c.estado.total).toBe('intermediario')
    c.gate.derivar.abrir()
    await Promise.all([op, ...leituras])
    expect(resultados.length).toBe(CANAIS_QUE_PUBLICAM_VALORES.size)
    expect(new Set(resultados.map((r) => r.split('=')[1]))).toEqual(new Set(['final']))
    expect(c.linhas.size).toBe(0) // marcador apagado
  })

  it('leitura que cruza a abertura da derivação é descartada e refeita: nunca devolve o valor misto', async () => {
    const c = cenario()
    const lentaGate = portao()
    let chamadas = 0
    const lerLenta = async () => { chamadas += 1; const v0 = c.estado.total; if (chamadas === 1) await lentaGate.p; return `${v0}->${c.estado.total}` }
    const leitura = c.barreira.ler(lerLenta)
    await ceder()
    const op = c.barreira.executar('teste', c.gravar)
    await op // a derivação inteira acontece com a leitura parada no meio
    lentaGate.abrir()
    const v = await leitura
    expect(chamadas).toBe(2)
    expect(v).toBe('final->final')
  })

  it('durante a operação, o conjunto de valores observados é subconjunto de {anterior, final}', async () => {
    const c = cenario()
    const vistos = new Set<string>()
    let acabou = false
    const op = c.barreira.executar('teste', c.gravar).then(() => { acabou = true })
    const leitores = (async () => { while (!acabou) { try { vistos.add(await c.barreira.ler(c.ler)) } catch { /* ocupado: nunca valor parcial */ } await ceder() } vistos.add(await c.barreira.ler(c.ler)) })()
    await Promise.all([op, leitores])
    expect([...vistos].every((v) => v === 'anterior' || v === 'final')).toBe(true)
    expect(vistos.has('final')).toBe(true)
    expect(vistos.has('intermediario')).toBe(false)
  })

  it('espera máxima: sem concluir a derivação, a leitura é rejeitada com o código de banco ocupado (nunca valor)', async () => {
    vi.useFakeTimers()
    try {
      const c = cenario({ esperaMaximaMs: 10_000 })
      c.gate.derivar = portao()
      void c.barreira.executar('teste', c.gravar).catch(() => undefined)
      await vi.advanceTimersByTimeAsync(50)
      const leitura = c.barreira.ler(c.ler).then(() => 'valor', (e: Error) => e.message)
      await vi.advanceTimersByTimeAsync(10_001)
      expect(await leitura).toBe(CODIGO_BANCO_OCUPADO)
    } finally { vi.useRealTimers() }
  })

  it('derivações concorrentes são serializadas (FIFO) e sem reentrância', async () => {
    const c = cenario()
    const ordem: string[] = []
    const a = c.barreira.executar('a', async () => { ordem.push('a:grava'); await ceder(); return 1 }, async () => { ordem.push('a:deriva'); await ceder() })
    const b = c.barreira.executar('b', async () => { ordem.push('b:grava'); return 2 }, async () => { ordem.push('b:deriva') })
    await Promise.all([a, b])
    expect(ordem).toEqual(['a:grava', 'a:deriva', 'b:grava', 'b:deriva'])
  })

  it('decisão não gravada (erro na gravação): nada a recalcular, marcador apagado, barreira aberta', async () => {
    const c = cenario()
    await expect(c.barreira.executar('teste', async () => { throw new Error('recusada') })).rejects.toThrow('recusada')
    expect(c.linhas.size).toBe(0)
    expect(c.barreira.estado().aberta).toBe(true)
    expect(await c.barreira.ler(c.ler)).toBe('anterior')
  })

  it('falha no recálculo: tenta de novo sozinha; com uma falha o resultado é derivado e o valor final', async () => {
    const c = cenario({ falhasNoDerivar: 1 })
    const r = await c.barreira.executar('teste', c.gravar)
    expect(r.derivado).toBe(true)
    expect(await c.barreira.ler(c.ler)).toBe('final')
  })

  it('falha persistente: a barreira continua fechada (nada parcial), o marcador permanece e o próximo recálculo conclui', async () => {
    const c = cenario({ falhasNoDerivar: 2, esperaMaximaMs: 200 })
    const r = await c.barreira.executar('teste', c.gravar)
    expect(r.derivado).toBe(false)
    expect(c.linhas.size).toBe(1)
    expect([...c.linhas.values()][0]!.etapa).toBe('derivacao-falhou')
    expect(c.estado.total).toBe('intermediario')
    // a leitura seguinte tenta reparar (as falhas injetadas acabaram) e só então devolve — o valor final, nunca o intermediário
    expect(await c.barreira.ler(c.ler)).toBe('final')
    expect(c.linhas.size).toBe(0)
    expect(c.barreira.estado().bloqueada).toBe(false)
  })

  it('falha persistente que não se resolve: leitura rejeitada como ocupado, jamais o valor intermediário', async () => {
    const c = cenario({ falhasNoDerivar: 99, esperaMaximaMs: 100 })
    const r = await c.barreira.executar('teste', c.gravar)
    expect(r.derivado).toBe(false)
    await expect(c.barreira.ler(c.ler)).rejects.toThrow(CODIGO_BANCO_OCUPADO)
  })

  it('interrupção depois da escrita parcial: o marcador sobrevive; o boot refaz o derivado antes de qualquer leitura', async () => {
    const { m, linhas } = marcadorEmMemoria()
    const estado = { total: 'anterior' }
    // "Processo 1": grava a decisão e morre (o derivado nunca conclui).
    const morto = criarBarreiraDerivacao({ marcador: m, derivar: () => new Promise<void>(() => undefined) })
    void morto.executar('decisao', async () => { estado.total = 'intermediario' })
    for (let i = 0; i < 5; i++) await ceder()
    expect(linhas.size).toBe(1)
    expect(estado.total).toBe('intermediario')
    // "Processo 2": nova barreira sobre o mesmo marcador durável.
    const vivo = criarBarreiraDerivacao({ marcador: m, derivar: async () => { estado.total = 'final' } })
    const retomada = vivo.retomar()
    const leitura = vivo.ler(async () => estado.total) // chega durante a retomada: espera
    const r = await retomada
    expect(r).toEqual({ marcadores: 1, concluida: true })
    expect(await leitura).toBe('final')
    expect(linhas.size).toBe(0)
  })

  it('sem marcador no boot: nada a fazer e a barreira abre', async () => {
    const c = cenario()
    expect(await c.barreira.retomar()).toEqual({ marcadores: 0, concluida: true })
    expect(c.barreira.estado().aberta).toBe(true)
  })
})

describe('cobertura dos canais', () => {
  const todos = new Set<string>(Object.values(IPC_CHANNELS))
  it('canais que publicam valores e canais que derivam existem de verdade e não se misturam', () => {
    for (const c of [...CANAIS_QUE_PUBLICAM_VALORES, ...CANAIS_QUE_DERIVAM]) expect(todos.has(c)).toBe(true)
    for (const c of CANAIS_QUE_DERIVAM) { expect(CANAIS_EM_CACHE.has(c)).toBe(false); expect(CANAIS_SOMENTE_LEITURA.has(c)).toBe(false) }
    for (const c of CANAIS_SOMENTE_LEITURA_COM_VALOR) expect(CANAIS_SOMENTE_LEITURA.has(c)).toBe(true)
  })
  it('todo canal de leitura está em exatamente uma classe: publica valores (em cache ou não) ou é explicitamente "sem valor"', () => {
    for (const c of CANAIS_SOMENTE_LEITURA) expect([CANAIS_SOMENTE_LEITURA_COM_VALOR.has(c), CANAIS_SOMENTE_LEITURA_SEM_VALOR.has(c)].filter(Boolean)).toHaveLength(1)
    for (const c of CANAIS_EM_CACHE) expect(CANAIS_QUE_PUBLICAM_VALORES.has(c)).toBe(true)
  })
  it('lista fixa dos canais de leitura SEM valor: um canal novo de leitura obriga a decidir, aqui, se ele publica valores', () => {
    expect([...CANAIS_SOMENTE_LEITURA_SEM_VALOR].sort()).toEqual([
      'backup:estado', 'base:historicoAtivacoes', 'baseConhecimento:estado', 'bensManuais:listar', 'carteiras:listar', 'categorias:listar', 'categoriasGestao:aliases', 'credenciaisDocumento:listar',
      'db:health', 'exclusaoDocumento:listar', 'movimentacoesManuais:listar', 'ocrAssistido:interrompidos', 'ocrAssistido:listar', 'ocrAssistido:pendentes', 'patrimonio:competenciaDocumento',
      'patrimonio:competenciasDeclaradas', 'patrimonio:taxonomiaListar', 'patrimonio:titularesDisponiveis', 'patrimonio:titularidadeHistorico', 'patrimonio:titularidadeListar',
      'receitasManuais:listar', 'referenciaClassificacao:estado', 'regras:listarNecessitamRevisao', 'regrasAprendidas:listar', 'taxonomia:listar', 'terceiros:nomes'
    ])
  })
})
