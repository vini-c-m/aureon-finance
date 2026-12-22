import type { ResultadoExtracaoContaCorrenteC6, ResultadoExtracaoFaturaC6 } from '../../domain/registro-extraido.js'
import { detectarFormatoFaturaC6 } from '../c6-fatura/detectar.js'
import { CampoInesperadoErrorFaturaC6, FormatoNaoReconhecidoErrorFaturaC6 } from '../c6-fatura/estrutura.js'
import { extrairFaturaC6 } from '../c6-fatura/extrair.js'
import { detectarFormatoC6Extrato } from './detectar.js'
import { CampoInesperadoErrorC6, FormatoNaoReconhecidoErrorC6 } from './estrutura.js'
import { extrairRegistrosC6Extrato } from './extrair.js'

/** Leitura de um documento C6 já aberto. Só dados simples: atravessa a fronteira do worker sem perda. Contém PII financeira — nunca logar. */
export type LeituraC6 =
  | { tipo: 'extrato'; resultado: ResultadoExtracaoContaCorrenteC6 }
  | { tipo: 'fatura'; resultado: ResultadoExtracaoFaturaC6; aba: string }
  | { tipo: 'nao-reconhecido' }
  | { tipo: 'campo-inesperado' }

type LeitorC6 = (bytesProtegidos: Uint8Array, bytesDecifrados: Uint8Array) => Promise<LeituraC6>
let leitorExterno: LeitorC6 | null = null
/** O processo principal registra aqui a leitura em worker: carregar o `exceljs` nele trava a janela. Sem registro (testes, scripts), lê no próprio processo. */
export function definirLeitorC6(leitor: LeitorC6 | null): void {
  leitorExterno = leitor
}

/** Extrato ou fatura, decidido só pela estrutura dos bytes decifrados. A MESMA função roda no worker e, se ele falhar, no processo principal. */
export async function lerC6NoProprioProcesso(bytesProtegidos: Uint8Array, bytesDecifrados: Uint8Array): Promise<LeituraC6> {
  try {
    if ((await detectarFormatoC6Extrato(bytesDecifrados)).reconhecido) {
      return { tipo: 'extrato', resultado: await extrairRegistrosC6Extrato(bytesProtegidos, bytesDecifrados) }
    }
    const fatura = await detectarFormatoFaturaC6(bytesDecifrados)
    if (fatura.reconhecido) {
      return { tipo: 'fatura', resultado: await extrairFaturaC6(bytesProtegidos, bytesDecifrados), aba: fatura.aba }
    }
    return { tipo: 'nao-reconhecido' }
  } catch (error) {
    if (error instanceof FormatoNaoReconhecidoErrorC6 || error instanceof FormatoNaoReconhecidoErrorFaturaC6) return { tipo: 'nao-reconhecido' }
    if (error instanceof CampoInesperadoErrorC6 || error instanceof CampoInesperadoErrorFaturaC6) return { tipo: 'campo-inesperado' }
    throw error
  }
}

export async function lerC6Desbloqueado(bytesProtegidos: Uint8Array, bytesDecifrados: Uint8Array): Promise<LeituraC6> {
  if (leitorExterno) {
    try {
      return await leitorExterno(bytesProtegidos, bytesDecifrados)
    } catch {
      console.error('[aureon] a leitura do documento C6 fora do processo principal falhou; repetindo no próprio processo.')
    }
  }
  return lerC6NoProprioProcesso(bytesProtegidos, bytesDecifrados)
}
