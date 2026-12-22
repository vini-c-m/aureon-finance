import { statSync } from 'node:fs'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { identificarDocumentoFisico } from '../domain/documento-fisico.js'
import { formatosDistintosDoDocumento } from '../persistence/repositorio-processamento.js'
import { desbloquearComSenha } from '../ingestion/c6/desbloquear.js'
import { abrirPdfComSenha } from '../ingestion/itau-fatura/pdf-texto.js'
import {
  caminhoCredencialC6ExtratoDev,
  caminhoCredencialC6FaturaDev,
  caminhoCredencialItauFaturaDev,
  definirCredencialDpapi,
  lerCredencialDpapi,
  removerCredencialDpapi
} from '../secrets/credencial-dpapi-dev.js'
import type {
  CredenciaisDocumentoIpc,
  CredencialDocumentoResultadoIpc,
  DefinirCredencialDocumentoInput,
  RemoverCredencialDocumentoInput,
  SlotCredencialDocumento
} from './ipc-contract.js'

/**
 * IPC de Configurações — credenciais dos documentos protegidos já suportados (C6 Extrato, C6 Fatura,
 * Itaú Fatura), correção "senha não pode depender de script/terminal". Read/write direto sobre o MESMO
 * arquivo DPAPI local que o pipeline de importação já lê (`app/secrets/credencial-dpapi-dev.ts`) —
 * nenhum armazenamento novo. `AUREON_TEST_MODE`/variável de ambiente nunca entram aqui diretamente — o
 * isolamento por banco descartável já vive dentro de `caminhoCredencialXDev()`.
 */

const ROTULOS: Record<SlotCredencialDocumento, string> = {
  c6Extrato: 'C6 — Extrato de conta',
  c6Fatura: 'C6 — Fatura de cartão',
  itauFatura: 'Itaú — Fatura de cartão'
}

function caminhoDoSlot(slot: SlotCredencialDocumento): string | null {
  switch (slot) {
    case 'c6Extrato':
      return caminhoCredencialC6ExtratoDev()
    case 'c6Fatura':
      return caminhoCredencialC6FaturaDev()
    case 'itauFatura':
      return caminhoCredencialItauFaturaDev()
  }
}

export function validarDefinirCredencialDocumentoInput(raw: unknown): DefinirCredencialDocumentoInput {
  if (typeof raw !== 'object' || raw === null) throw new Error('Payload inválido.')
  const { slot, senha } = raw as Record<string, unknown>
  if (slot !== 'c6Extrato' && slot !== 'c6Fatura' && slot !== 'itauFatura') throw new Error('Slot de credencial inválido.')
  if (typeof senha !== 'string' || senha.length === 0) throw new Error('Senha inválida.')
  return { slot, senha }
}

export function validarRemoverCredencialDocumentoInput(raw: unknown): RemoverCredencialDocumentoInput {
  if (typeof raw !== 'object' || raw === null) throw new Error('Payload inválido.')
  const { slot } = raw as Record<string, unknown>
  if (slot !== 'c6Extrato' && slot !== 'c6Fatura' && slot !== 'itauFatura') throw new Error('Slot de credencial inválido.')
  return { slot }
}

/** Data da última gravação da senha guardada (só o carimbo do arquivo). `{}` quando não dá para saber. */
function gravadaEm(caminho: string): { atualizadaEm?: string } {
  try {
    return { atualizadaEm: statSync(caminho).mtime.toISOString() }
  } catch {
    return {}
  }
}

/** Leitura que nunca lança: falha de decrypt/plataforma vira `estado: 'erro'` NO SLOT (nunca "ausente" por engano). */
export async function listarCredenciaisDocumentoIpc(): Promise<CredenciaisDocumentoIpc> {
  try {
    const slots: SlotCredencialDocumento[] = ['c6Extrato', 'c6Fatura', 'itauFatura']
    const credenciais = slots.map((slot) => {
      const caminho = caminhoDoSlot(slot)
      if (!caminho) return { slot, rotulo: ROTULOS[slot], estado: 'erro' as const }
      const leitura = lerCredencialDpapi(caminho)
      if (leitura.presente) return { slot, rotulo: ROTULOS[slot], estado: 'cadastrada' as const, ...gravadaEm(caminho) }
      if (leitura.motivo === 'arquivo_ausente') return { slot, rotulo: ROTULOS[slot], estado: 'ausente' as const }
      return { slot, rotulo: ROTULOS[slot], estado: 'erro' as const }
    })
    return { estado: 'ok', credenciais }
  } catch {
    return { estado: 'erro' }
  }
}

export async function definirCredencialDocumentoIpc(input: DefinirCredencialDocumentoInput): Promise<CredencialDocumentoResultadoIpc> {
  const caminho = caminhoDoSlot(input.slot)
  if (!caminho) {
    return { salvo: false, mensagem: 'Não foi possível localizar o armazenamento local seguro deste computador.' }
  }
  try {
    definirCredencialDpapi(caminho, input.senha)
    return { salvo: true }
  } catch {
    return { salvo: false, mensagem: 'Não foi possível salvar — o armazenamento seguro do sistema pode estar indisponível.' }
  }
}

export async function removerCredencialDocumentoIpc(input: RemoverCredencialDocumentoInput): Promise<CredencialDocumentoResultadoIpc> {
  const caminho = caminhoDoSlot(input.slot)
  if (!caminho) {
    return { salvo: false, mensagem: 'Não foi possível localizar o armazenamento local seguro deste computador.' }
  }
  try {
    removerCredencialDpapi(caminho)
    return { salvo: true }
  } catch {
    return { salvo: false, mensagem: 'Não foi possível remover — o armazenamento seguro do sistema pode estar indisponível.' }
  }
}

/**
 * "Lembrar neste computador". Só grava a senha que a pessoa digitou na importação se (1) ela pediu, (2) o documento foi importado e (3) ESTA senha
 * realmente abre o arquivo (nunca grava a que não abriu). O espaço (C6 extrato, C6 fatura ou Itaú fatura) vem do formato que o documento teve ao ser reconhecido
 * (persistido), nunca do nome do arquivo. NUNCA substitui uma senha já guardada (o card só pede senha quando a guardada não serve — por exemplo, o arquivo de outra pessoa,
 * com outra senha): trocar é uma ação explícita em Configurações. Usa o mesmo cofre protegido pelo Windows de Configurações. Nunca registra nem devolve a senha.
 */
const SLOT_POR_FORMATO: Readonly<Record<string, SlotCredencialDocumento>> = { 'c6-extrato': 'c6Extrato', 'c6-fatura': 'c6Fatura', 'itau-fatura': 'itauFatura' }

/**
 * `lembrada`: guardada agora (ou já estava guardada, igual). `outra-ja-guardada`: já havia outra (ou uma ilegível) — mantida. `nao-abre`: a digitada não abre este arquivo.
 * `nao-aplicavel`: o tipo de documento não tem espaço de senha. `falhou`: o cofre não aceitou.
 */
export type ResultadoLembrarSenha = 'lembrada' | 'outra-ja-guardada' | 'nao-abre' | 'nao-aplicavel' | 'falhou'

export async function lembrarSenhaDoDocumento(db: Kysely<Database>, bytes: Uint8Array, senha: string): Promise<ResultadoLembrarSenha> {
  try {
    const documentoFisicoId = identificarDocumentoFisico(bytes).id
    const formatos = await formatosDistintosDoDocumento(db, documentoFisicoId)
    const slot = formatos.length === 1 ? SLOT_POR_FORMATO[formatos[0]!] : undefined
    if (slot === undefined) return 'nao-aplicavel'
    const abre = slot === 'itauFatura' ? (await abrirPdfComSenha(bytes, senha)).aberto : (await desbloquearComSenha(bytes, senha)).desbloqueado
    if (!abre) return 'nao-abre'
    const caminho = caminhoDoSlot(slot)
    if (!caminho) return 'falhou'
    const atual = lerCredencialDpapi(caminho)
    if (atual.presente) return atual.senha === senha ? 'lembrada' : 'outra-ja-guardada' // comparação só em memória; nunca registrada nem devolvida
    if (atual.motivo !== 'arquivo_ausente') return atual.motivo === 'decrypt_failed' ? 'outra-ja-guardada' : 'falhou' // o que não se consegue ler nunca é sobrescrito
    const r = await definirCredencialDocumentoIpc({ slot, senha })
    return r.salvo ? 'lembrada' : 'falhou'
  } catch {
    return 'falhou'
  }
}
