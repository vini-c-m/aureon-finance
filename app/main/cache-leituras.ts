import { CODIGO_BANCO_OCUPADO } from '../application/banco-ocupado.js'
import type { CompartilharLeitura } from '../application/leitura-compartilhada.js'

/**
 * Cache de leituras do processo principal por GERAÇÃO dos dados. Só apresentação mais rápida: nenhum cálculo muda e o cache pode ser
 * desligado (`AUREON_CACHE_LEITURAS=desligado`).
 *
 * Geração = parte ESTRUTURAL (época própria, conexão aberta, estado do PIN) + parte de DADOS (`total_changes()`, `data_version`, data local).
 * Qualquer diferença descarta o cache inteiro. A época sobe em tudo o que o SQLite não enxerga: restauração, perfil, fechar/trocar o banco, PIN, qualquer canal
 * que não seja leitura e o fim das escritas de fundo.
 *
 * Uma leitura que COMEÇOU numa geração e TERMINOU em outra nunca alimenta o cache nem é devolvida: é refeita uma vez, depois de esperar as escritas em andamento;
 * se mudar de novo, a chamada é rejeitada com o código de banco ocupado ("tente de novo" — nunca vazio nem zero).
 */
export interface GeracaoDados {
  /** Conexão aberta + estado do PIN: mudança aqui significa outro banco, outro perfil ou outro estado de acesso. */
  estrutura: string
  /** `total_changes()` + `data_version` + data local. */
  dados: string
  /** Há transação aberta na conexão: o resultado pode ser usado, mas nunca é guardado. */
  emTransacao: boolean
}

/** A geração vista pela conexão do aplicativo. `estrutura` identifica o que o SQLite não informa (conexão e estado de acesso). `null` = conexão fechada. */
export function geracaoSqlite(
  sqlite: { open: boolean; inTransaction: boolean; prepare: (sql: string) => { pluck: () => { get: () => unknown } } },
  estrutura: string,
  agora: Date = new Date()
): GeracaoDados | null {
  if (!sqlite.open) return null
  const alteracoes = sqlite.prepare('SELECT total_changes()').pluck().get() // o que ESTA conexão gravou (inclusive gatilhos e cascatas)
  const versaoExterna = sqlite.prepare('PRAGMA data_version').pluck().get() // o que OUTRA conexão gravou no arquivo
  return { estrutura, dados: `${String(alteracoes)}|${String(versaoExterna)}|${agora.toDateString()}`, emTransacao: sqlite.inTransaction }
}

export interface OpcoesCacheLeituras {
  /** `null` = a geração não pode ser lida (banco fechado ou trocando): nada é servido do cache nem guardado. */
  geracao: () => GeracaoDados | null
  desligado?: boolean
  limite?: number
  /** Espera máxima pelas escritas em andamento antes de refazer uma leitura que mudou de geração. */
  esperaMaximaEscritaMs?: number
}

export interface PedidoDeLeitura<T> {
  canal: string
  argumentos: readonly unknown[]
  ler: () => Promise<T>
  /** Relançar o motivo quando o acesso deixou de ser permitido (PIN, continuidade). Chamado antes de cada tentativa. */
  guarda?: () => void
  /** `true` = o resultado veio de uma falha engolida (banco ocupado): ninguém o recebe. */
  comprometida?: () => boolean
  /** `false` = resultado degradado (falha declarada, dado indeterminado): é devolvido, nunca guardado. */
  aceitar?: (resultado: T) => boolean
}

export interface CacheLeituras {
  ler<T>(pedido: PedidoDeLeitura<T>): Promise<T>
  /** Sobe a época e descarta tudo. */
  invalidar(): void
  /** Uma escrita (ou qualquer operação que não seja leitura) começou: invalida agora e de novo quando a função devolvida for chamada. */
  iniciarEscrita(): () => void
  tamanho(): number
}

const LIMITE_PADRAO = 300
const ESPERA_ESCRITA_PADRAO_MS = 10_000

const chaveDe = (canal: string, argumentos: readonly unknown[]): string => `${canal}|${JSON.stringify(argumentos.map((a) => (a === undefined ? null : a)))}`

export function criarCacheLeituras(opcoes: OpcoesCacheLeituras): CacheLeituras {
  const limite = opcoes.limite ?? LIMITE_PADRAO
  const esperaMaxima = opcoes.esperaMaximaEscritaMs ?? ESPERA_ESCRITA_PADRAO_MS
  let epoca = 0
  let escritas = 0
  let aguardando: Array<() => void> = []
  let geracaoGuardada: string | null = null
  const guardados = new Map<string, unknown>()
  const emVoo = new Map<string, Promise<{ mudou: boolean; valor: unknown }>>()

  const invalidar = () => {
    epoca += 1
    guardados.clear()
    emVoo.clear()
    geracaoGuardada = null
  }

  const ler = (): { texto: string; emTransacao: boolean } | null => {
    let g: GeracaoDados | null
    try {
      g = opcoes.geracao()
    } catch (erro) {
      // Banco ocupado por outro processo tem contrato próprio e precisa chegar ao chamador; qualquer outra falha = geração desconhecida.
      if ((erro as { code?: unknown } | null)?.code === 'SQLITE_BUSY') throw erro
      return null
    }
    return g === null ? null : { texto: `${epoca}|${g.estrutura}|${g.dados}`, emTransacao: g.emTransacao }
  }

  const esperarEscritas = (): Promise<void> => {
    if (escritas === 0) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const fim = () => { clearTimeout(temporizador); resolve() }
      const temporizador = setTimeout(fim, esperaMaxima)
      aguardando.push(fim)
    })
  }

  return {
    invalidar,
    tamanho: () => guardados.size,
    iniciarEscrita() {
      escritas += 1
      invalidar()
      let encerrada = false
      return () => {
        if (encerrada) return
        encerrada = true
        escritas -= 1
        invalidar()
        if (escritas === 0) {
          const prontos = aguardando
          aguardando = []
          for (const pronto of prontos) pronto()
        }
      }
    },
    async ler<T>(pedido: PedidoDeLeitura<T>): Promise<T> {
      if (opcoes.desligado === true) {
        pedido.guarda?.()
        return pedido.ler()
      }
      const chave = chaveDe(pedido.canal, pedido.argumentos)
      for (let tentativa = 0; tentativa < 2; tentativa++) {
        pedido.guarda?.()
        const antes = ler()
        if (antes === null) break
        if (antes.texto !== geracaoGuardada) {
          guardados.clear()
          geracaoGuardada = antes.texto
        }
        if (guardados.has(chave)) return guardados.get(chave) as T
        const chaveEmVoo = `${antes.texto}|${chave}`
        let voo = emVoo.get(chaveEmVoo)
        if (!voo) {
          voo = (async () => {
            const valor = await pedido.ler()
            if (pedido.comprometida?.() === true) throw new Error(CODIGO_BANCO_OCUPADO)
            const depois = ler()
            if (depois === null || depois.texto !== antes.texto) return { mudou: true, valor: undefined }
            if (!antes.emTransacao && !depois.emTransacao && (pedido.aceitar?.(valor) ?? true) && geracaoGuardada === antes.texto) {
              if (guardados.size >= limite) guardados.clear()
              guardados.set(chave, valor)
            }
            return { mudou: false, valor }
          })()
          emVoo.set(chaveEmVoo, voo)
          const meu = voo
          void meu.then(() => undefined, () => undefined).finally(() => {
            if (emVoo.get(chaveEmVoo) === meu) emVoo.delete(chaveEmVoo)
          })
        }
        const resultado = await voo
        // Quem COMPARTILHOU a leitura também confere: a geração pode ter mudado entre o fim dela e esta retomada.
        const agora = ler()
        if (!resultado.mudou && agora !== null && agora.texto === antes.texto) return resultado.valor as T
        if (tentativa === 0) await esperarEscritas()
      }
      pedido.guarda?.()
      throw new Error(CODIGO_BANCO_OCUPADO)
    }
  }
}

/**
 * Partes do resumo mensal que não dependem do mês, guardadas no MESMO cache das leituras inteiras: a mesma geração as descarta (importação, vigência, recálculo, retomada, troca de
 * banco, PIN). Não existe invalidação própria que possa ser esquecida.
 */
export function compartilharPorGeracao(cache: CacheLeituras, comprometida?: () => boolean): CompartilharLeitura {
  return (parte, regime, ler, falhou) => cache.ler({ canal: `parte:${parte}`, argumentos: [regime], ler, comprometida, aceitar: (v) => falhou?.(v) !== true })
}
