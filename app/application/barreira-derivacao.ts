import { CODIGO_BANCO_OCUPADO } from './banco-ocupado.js'

/**
 * Barreira de derivação (pós-homologação 2027, S3). Uma operação que muda o que os totais enxergam (decisão de vigência, escolha de versão, exclusão, fase derivada
 * da importação) grava a decisão e DEPOIS recalcula o derivado (provas de transferência, finalidade). Entre as duas coisas há cessões ao laço; uma leitura que
 * caísse ali publicaria total intermediário. Enquanto há derivação aberta:
 *  - leituras de canais que publicam valores ESPERAM (no máximo `esperaMaximaMs`; depois: código de banco ocupado — nunca valor parcial);
 *  - uma leitura que já estava em andamento e cruzou a abertura/fechamento é DESCARTADA e refeita uma vez;
 *  - derivações são serializadas (FIFO).
 * Roll-forward: a decisão é durável e o derivado é determinístico e substitutivo; refazer sempre converge. Um marcador persistente (`derivacao_pendente`) sobrevive à
 * queda do processo; no boot, `retomar` refaz o derivado ANTES de qualquer tela. Falha persistente mantém a barreira fechada (nada parcial) e a próxima derivação,
 * leitura ou o boot tentam de novo.
 */
export interface MarcadorPersistente {
  abrir(origem: string): Promise<number>
  atualizar(id: number, etapa: string, tentativas: number): Promise<void>
  fechar(id: number): Promise<void>
  listar(): Promise<readonly { id: number; origem: string }[]>
}

export interface OpcoesBarreira {
  marcador: MarcadorPersistente
  /** Recálculo derivado padrão (idempotente e substitutivo). */
  derivar: () => Promise<void>
  esperaMaximaMs?: number
  /** Gancho de teste/telemetria: chamado entre as etapas da operação. Nunca recebe valores. */
  aoPassar?: (momento: 'marcador-gravado' | 'decisao-gravada' | 'derivacao-concluida' | 'derivacao-falhou') => Promise<void> | void
}

export class ErroDerivacaoPendente extends Error {
  constructor() {
    super('derivacao-pendente')
    this.name = 'ErroDerivacaoPendente'
  }
}

export interface ResultadoDerivacao<T> {
  valor: T
  /** `false`: a decisão foi gravada, mas o recálculo falhou duas vezes; a barreira segue fechada até o próximo recálculo (a leitura de valores fica indisponível, nunca parcial). */
  derivado: boolean
}

export interface BarreiraDerivacao {
  executar<T>(origem: string, gravar: () => Promise<T>, derivar?: () => Promise<void>): Promise<ResultadoDerivacao<T>>
  ler<T>(ler: () => Promise<T>): Promise<T>
  retomar(derivarNoBoot?: () => Promise<void>): Promise<{ marcadores: number; concluida: boolean }>
  estado(): { aberta: boolean; bloqueada: boolean; epoca: number; emFila: number }
}

const ocupado = (): Error => new Error(CODIGO_BANCO_OCUPADO)

export function criarBarreiraDerivacao(opcoes: OpcoesBarreira): BarreiraDerivacao {
  const esperaMaxima = opcoes.esperaMaximaMs ?? 10_000
  let abertas = 0 // derivação em curso (0 ou 1: são serializadas)
  let epoca = 0
  let bloqueada = false // recálculo falhou: nada que publique valor até o próximo recálculo bem-sucedido
  let reparando: Promise<boolean> | null = null
  let fila: Promise<void> = Promise.resolve()
  let emFila = 0
  let aguardando: Array<() => void> = []

  const liberar = () => {
    const prontos = aguardando
    aguardando = []
    for (const p of prontos) p()
  }
  const fechada = () => abertas > 0 || bloqueada
  const esperarAbrir = (): Promise<void> => {
    if (!fechada()) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => { aguardando = aguardando.filter((x) => x !== pronto); reject(ocupado()) }, esperaMaxima)
      const pronto = () => { clearTimeout(t); resolve() }
      aguardando.push(pronto)
    })
  }
  const passo = async (m: Parameters<NonNullable<OpcoesBarreira['aoPassar']>>[0]) => { await opcoes.aoPassar?.(m) }

  /** Roda o derivado até 2 vezes. Sucesso: apaga o marcador. */
  const derivarComRetentativa = async (id: number | null, derivar: () => Promise<void>): Promise<boolean> => {
    for (let tentativa = 1; tentativa <= 2; tentativa++) {
      try {
        if (id !== null) await opcoes.marcador.atualizar(id, 'derivando', tentativa)
        await derivar()
        if (id !== null) await opcoes.marcador.fechar(id)
        return true
      } catch {
        await passo('derivacao-falhou')
      }
    }
    if (id !== null) { try { await opcoes.marcador.atualizar(id, 'derivacao-falhou', 2) } catch { /* o marcador já existe; o boot refaz */ } }
    return false
  }

  const tentarReparar = (): Promise<boolean> => {
    if (reparando) return reparando
    reparando = (async () => {
      // Entra na mesma fila das derivações: nunca duas ao mesmo tempo.
      const anterior = fila
      let fim!: () => void
      fila = new Promise<void>((r) => { fim = r })
      await anterior
      abertas += 1; epoca += 1
      try {
        const marcadores = await opcoes.marcador.listar().catch(() => [])
        const ok = await derivarComRetentativa(null, opcoes.derivar)
        if (ok) { for (const m of marcadores) await opcoes.marcador.fechar(m.id).catch(() => undefined); bloqueada = false }
        return ok
      } finally {
        abertas -= 1; epoca += 1; fim(); if (!fechada()) liberar()
      }
    })().finally(() => { reparando = null })
    return reparando
  }

  return {
    estado: () => ({ aberta: !fechada(), bloqueada, epoca, emFila }),

    async executar<T>(origem: string, gravar: () => Promise<T>, derivar: () => Promise<void> = opcoes.derivar): Promise<ResultadoDerivacao<T>> {
      // Fecha JÁ (síncrono): nenhuma leitura que comece depois enxerga o estado intermediário.
      emFila += 1
      abertas += 1; epoca += 1
      const anterior = fila
      let fim!: () => void
      fila = new Promise<void>((r) => { fim = r })
      try {
        await anterior
        emFila -= 1
        let id: number
        try {
          id = await opcoes.marcador.abrir(origem)
        } catch (erro) {
          // Nada foi escrito: abre de novo e devolve o erro.
          throw erro
        }
        await passo('marcador-gravado')
        let valor: T
        try {
          valor = await gravar()
        } catch (erro) {
          // A decisão não foi gravada (cada gravação é atômica): nada a recalcular.
          await opcoes.marcador.fechar(id).catch(() => undefined)
          throw erro
        }
        await passo('decisao-gravada')
        const ok = await derivarComRetentativa(id, derivar)
        if (ok) { bloqueada = false; await passo('derivacao-concluida') } else bloqueada = true
        return { valor, derivado: ok }
      } finally {
        abertas -= 1; epoca += 1; fim()
        if (!fechada()) liberar()
      }
    },

    async ler<T>(ler: () => Promise<T>): Promise<T> {
      for (let tentativa = 0; tentativa < 2; tentativa++) {
        if (bloqueada && abertas === 0) await tentarReparar().catch(() => false)
        await esperarAbrir()
        const e = epoca
        const valor = await ler()
        if (!fechada() && epoca === e) return valor
        // cruzou uma derivação: descarta e refaz depois de a barreira abrir
      }
      throw ocupado()
    },

    async retomar(derivarNoBoot: () => Promise<void> = opcoes.derivar) {
      // Fecha JÁ (síncrono): o aplicativo nasce com a barreira fechada até saber se há derivação interrompida.
      abertas += 1; epoca += 1
      try {
        const marcadores = await opcoes.marcador.listar()
        if (marcadores.length === 0) return { marcadores: 0, concluida: true }
        const ok = await derivarComRetentativa(null, derivarNoBoot)
        if (ok) { for (const m of marcadores) await opcoes.marcador.fechar(m.id); bloqueada = false } else bloqueada = true
        return { marcadores: marcadores.length, concluida: ok }
      } finally {
        abertas -= 1; epoca += 1
        if (!fechada()) liberar()
      }
    }
  }
}
