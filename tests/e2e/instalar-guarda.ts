/**
 * Instala as barreiras do runner E2E (carregado pelas configurações do Playwright, que o Playwright importa em cada worker):
 *  1. `_electron.launch` passa por `prepararLancamento` (isolamento de perfil, banco, APPDATA/LOCALAPPDATA e referências; seleção de executável empacotado);
 *  2. o `fs` do processo recusa qualquer leitura de `documentos-reais/**` (guarda de corpus) — a menos que o runner AUTORIZADO tenha sido escolhido.
 * Chamada explícita por configuração (`instalarGuarda({ corpus })`), para que uma configuração nova não herde a liberação por engano.
 */
import { _electron } from '@playwright/test'
import path from 'node:path'
import { instalarGuardaCorpus } from '../helpers/guarda-corpus.js'
import { prepararLancamento, type OpcoesLancamento } from '../helpers/isolamento-e2e.js'

const MARCA = Symbol.for('aureon.e2e.guarda-instalada')

export function instalarGuarda(opcoes: { corpus: 'bloqueado' | 'autorizado' }): void {
  const raizProjeto = path.resolve(__dirname, '..', '..')
  instalarGuardaCorpus({ raizProjeto, modo: opcoes.corpus })
  const alvo = _electron as unknown as Record<symbol, unknown> & { launch: (o?: OpcoesLancamento) => Promise<unknown> }
  if (alvo[MARCA]) return
  const original = alvo.launch.bind(_electron)
  alvo.launch = (o?: OpcoesLancamento) => {
    try {
      return original(prepararLancamento(o ?? {}, { corpusAutorizado: opcoes.corpus === 'autorizado', raizProjeto }))
    } catch (erro) {
      return Promise.reject(erro)
    }
  }
  alvo[MARCA] = true
}
