import { randomBytes } from 'node:crypto'
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from 'node:fs'
import path from 'node:path'
import type { CofreSegredos } from './chave-identidade-conta.js'

/**
 * Chave de dados da retenção documental ("Segredos" e "Retenção documental"): 32 bytes aleatórios, CIFRADOS pelo
 * cofre do SO (safeStorage/DPAPI) em arquivo ao lado do banco — nunca em claro, nunca no banco de domínio, nunca logada.
 * O cofre é injetado, o que mantém esta lógica testável sem Electron. O plaintext só existe no retorno desta função; quem
 * chama o usa e o descarta (não há cache neste módulo).
 *
 * Premissa: instalação local, uma instância do app por vez (`requestSingleInstanceLock` em produção). Sem trava entre processos.
 *
 * Fail-safe (trocar a chave tornaria TODOS os documentos retidos ilegíveis, então nada é substituído):
 * - arquivo existe e decifra para 32 bytes → `ok`;
 * - arquivo existe mas NÃO decifra (perfil novo, corrupção, gravação interrompida) → `ilegivel`; o arquivo nunca é sobrescrito;
 * - arquivo ausente → só gera chave nova quando `permitirGerar`; com documentos já retidos a ausência é perda
 *   (`ausente-com-documentos`) e nada é regravado;
 * - qualquer dúvida sobre a existência do arquivo (erro diferente de "não existe") → `armazenamento`, nada é gerado;
 * - cofre indisponível → `cofre-indisponivel`, nada é gravado.
 *
 * Publicação da chave nova: temporário → gravação COMPLETA (laço até o último byte) + fsync → releitura e abertura pelo cofre
 * (prova que o que está no disco decifra para a chave gerada) → `link` atômico para o nome definitivo, que FALHA se o destino já
 * existe (nunca sobrescreve; ao contrário de `rename`, que no Windows substitui). Se alguém publicou antes, a chave existente
 * é preservada e é ela que se lê. O temporário (próprio) é sempre removido; o definitivo nunca é apagado por este módulo.
 * Estados e códigos nunca contêm a chave, o texto cifrado ou o caminho.
 */
export const NOME_ARQUIVO_CHAVE_RETENCAO = 'retencao.chave'
const TAMANHO_CHAVE = 32

export type ResultadoChaveRetencao =
  | { estado: 'ok'; chave: Uint8Array }
  | { estado: 'indisponivel'; motivo: 'cofre-indisponivel' | 'ilegivel' | 'ausente-com-documentos' | 'armazenamento' }

/** Pontos de injeção só para testes (precedente: `aposCopiar` de backup-banco). Nunca usados em produção. */
export interface GanchosChaveRetencao {
  /** Chamado com o caminho do temporário já gravado e sincronizado, antes da verificação e da publicação. */
  antesDePublicar?(temporario: string): void
}

function existeArquivo(caminho: string): boolean {
  try {
    statSync(caminho)
    return true
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw e // permissão/E/S: não sabemos se existe → nunca presumir "ausente"
  }
}

function escreverTudo(fd: number, conteudo: Buffer): void {
  let escrito = 0
  while (escrito < conteudo.length) {
    const n = writeSync(fd, conteudo, escrito, conteudo.length - escrito)
    if (n <= 0) throw new Error('escrita-interrompida')
    escrito += n
  }
}

function lerExistente(caminho: string, cofre: CofreSegredos): ResultadoChaveRetencao {
  const selado = readFileSync(caminho)
  let chave: Uint8Array
  try {
    chave = new Uint8Array(Buffer.from(cofre.abrir(selado), 'base64'))
  } catch {
    return { estado: 'indisponivel', motivo: 'ilegivel' }
  }
  return chave.length === TAMANHO_CHAVE ? { estado: 'ok', chave } : { estado: 'indisponivel', motivo: 'ilegivel' }
}

/** Devolve 'publicada' ou 'ja-existia'; qualquer inconsistência na gravação lança (nada definitivo é criado). */
function publicarSemSobrescrever(destino: string, conteudo: Buffer, esperadoBase64: string, cofre: CofreSegredos, ganchos?: GanchosChaveRetencao): 'publicada' | 'ja-existia' {
  const temporario = `${destino}.tmp-${randomBytes(6).toString('hex')}`
  const fd = openSync(temporario, 'wx')
  try {
    try {
      escreverTudo(fd, conteudo)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    ganchos?.antesDePublicar?.(temporario)
    const gravado = readFileSync(temporario)
    if (!gravado.equals(conteudo) || cofre.abrir(gravado) !== esperadoBase64) throw new Error('gravacao-incompleta')
    try {
      linkSync(temporario, destino)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return 'ja-existia'
      throw e
    }
    return 'publicada'
  } finally {
    try { unlinkSync(temporario) } catch { /* temporário próprio já removido */ }
  }
}

export function resolverChaveRetencao(opcoes: { diretorioDoBanco: string; permitirGerar: boolean; cofre: CofreSegredos; ganchos?: GanchosChaveRetencao }): ResultadoChaveRetencao {
  try {
    if (!opcoes.cofre.disponivel()) return { estado: 'indisponivel', motivo: 'cofre-indisponivel' }
    const caminho = path.join(opcoes.diretorioDoBanco, NOME_ARQUIVO_CHAVE_RETENCAO)
    if (existeArquivo(caminho)) return lerExistente(caminho, opcoes.cofre)
    if (!opcoes.permitirGerar) return { estado: 'indisponivel', motivo: 'ausente-com-documentos' }

    const chave = randomBytes(TAMANHO_CHAVE)
    const base64 = chave.toString('base64')
    mkdirSync(opcoes.diretorioDoBanco, { recursive: true })
    const resultado = publicarSemSobrescrever(caminho, opcoes.cofre.selar(base64), base64, opcoes.cofre, opcoes.ganchos)
    // Alguém publicou antes de nós: a chave existente prevalece e é a que se usa.
    return resultado === 'ja-existia' ? lerExistente(caminho, opcoes.cofre) : { estado: 'ok', chave: new Uint8Array(chave) }
  } catch {
    return { estado: 'indisponivel', motivo: 'armazenamento' }
  }
}

/**
 * Grava uma chave de 32 bytes JÁ EXISTENTE (restauração de backup) selada pelo cofre local, com a mesma publicação segura da chave
 * gerada: temporário completo, verificado e `link` que não sobrescreve. O destino precisa estar livre (a restauração guarda o
 * estado anterior antes). Serve às chaves `retencao.chave` e `identidade-conta.chave`, que têm o mesmo formato (base64 selado).
 */
export function gravarChaveSelada(destino: string, chave: Uint8Array, cofre: CofreSegredos): void {
  if (chave.length !== TAMANHO_CHAVE) throw new Error('chave-invalida')
  if (!cofre.disponivel()) throw new Error('cofre-indisponivel')
  const base64 = Buffer.from(chave).toString('base64')
  mkdirSync(path.dirname(destino), { recursive: true })
  if (publicarSemSobrescrever(destino, cofre.selar(base64), base64, cofre) !== 'publicada') throw new Error('destino-ja-existe')
}
