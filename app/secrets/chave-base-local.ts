import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { caminhoSegredo } from './caminhos-segredos.js'
import { PROTETOR_DPAPI, type ProtetorLocal } from './chaves-base-conhecimento-dev.js'
import { TAMANHO_CHAVE_CIFRA, type ChaveCifraBase } from './pacote-base-conhecimento.js'

/**
 * Chave de cifra da base de conhecimento NESTE computador. Entra uma única vez, pelo código de ativação entregue por canal separado do
 * pacote (opção B), e só é gravada DEPOIS que um pacote foi verificado e instalado com ela — uma chave errada nunca é guardada. Fica protegida
 * pelo sistema (DPAPI, escopo do usuário) na mesma pasta das demais credenciais locais; serve para instalar as versões seguintes sem pedir o
 * código de novo. Nunca é devolvida por IPC, logada ou copiada para backup em claro. Só estados: presente/ausente, decrypt_failed.
 */
export interface ArmazemChaveBase {
  ler(): { estado: 'presente'; chave: ChaveCifraBase } | { estado: 'ausente' } | { estado: 'decrypt_failed' }
  gravar(chave: ChaveCifraBase): void
  apagar(): void
}

export function caminhoChaveBaseLocal(env: NodeJS.ProcessEnv = process.env): string | null {
  return caminhoSegredo('base-conhecimento-chave.dpapi', env)
}

export function criarArmazemChaveBaseLocal(env: NodeJS.ProcessEnv = process.env, protetor: ProtetorLocal = PROTETOR_DPAPI): ArmazemChaveBase {
  const caminho = caminhoChaveBaseLocal(env)
  return {
    ler() {
      if (caminho === null || !existsSync(caminho)) return { estado: 'ausente' }
      let claro: Uint8Array
      try {
        claro = protetor.desproteger(new Uint8Array(readFileSync(caminho)))
      } catch {
        return { estado: 'decrypt_failed' }
      }
      try {
        const j = JSON.parse(Buffer.from(claro).toString('utf8')) as { id?: unknown; chave?: unknown }
        const chave = typeof j.chave === 'string' ? new Uint8Array(Buffer.from(j.chave, 'base64')) : null
        if (typeof j.id !== 'string' || !/^[0-9a-f]{32}$/.test(j.id) || chave === null || chave.length !== TAMANHO_CHAVE_CIFRA) return { estado: 'decrypt_failed' }
        return { estado: 'presente', chave: { id: j.id, chave } }
      } catch {
        return { estado: 'decrypt_failed' }
      } finally {
        claro.fill(0)
      }
    },
    gravar(chave) {
      if (caminho === null) throw new Error('sem-localappdata')
      mkdirSync(path.dirname(caminho), { recursive: true })
      const conteudo = Buffer.from(JSON.stringify({ id: chave.id, chave: Buffer.from(chave.chave).toString('base64') }), 'utf8')
      // Escrita ATÔMICA: temporário + rename. Uma queda no meio nunca deixa um arquivo de chave truncado no lugar do bom; no Estado D
      // (cópia ilegível) a regravação substitui a cópia antiga de uma vez.
      const temporario = `${caminho}.gravando`
      try {
        writeFileSync(temporario, protetor.proteger(conteudo))
        renameSync(temporario, caminho)
      } catch (e) {
        try { if (existsSync(temporario)) unlinkSync(temporario) } catch { /* melhor esforço */ }
        throw e
      } finally {
        conteudo.fill(0)
      }
    },
    apagar() {
      if (caminho !== null && existsSync(caminho)) unlinkSync(caminho)
    }
  }
}
