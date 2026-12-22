import path from 'node:path'
import type { OpenedDatabase } from '../persistence/database.js'
import { prepararChaveRotacionada, type CofreSegredos } from '../secrets/chave-identidade-conta.js'
import { substituirReferenciaEmCopia } from './continuidade-btg-em-copia.js'
import { exigirCopia } from './recuperar-santander-em-copia.js'

/** Duas etapas recuperáveis: preparar/validar arquivo cifrado novo; depois
 * comitar referência/auditoria. Não apaga nem renomeia arquivos anteriores.
 * Uma falha antes do commit deixa preparação inativa; após commit o boot
 * seleciona exclusivamente o arquivo novo. Nunca há fallback para chave velha. */
export async function rotacionarComCofreEmCopia(banco: OpenedDatabase, cofre: CofreSegredos) {
  exigirCopia(banco)
  const chave = prepararChaveRotacionada({ diretorioDoBanco: path.dirname(banco.path), cofre })
  try { return await substituirReferenciaEmCopia(banco, chave, 'perda-confirmada') } finally { chave.fill(0) }
}
