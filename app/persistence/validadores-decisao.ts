/**
 * Validadores mínimos e específicos por tipo de decisão, mesmo
 * princípio de `validadores-payload.ts`: `resposta_json` tem
 * `CHECK(json_valid(...))` no banco (sintaxe), mas a FORMA esperada é
 * validada aqui antes de qualquer leitura confiar no conteúdo.
 */

const RE_DATA_ISO = /^\d{4}-\d{2}-\d{2}$/

export class RespostaDecisaoInvalidaError extends Error {}

export const VALIDADORES_RESPOSTA_DECISAO: Readonly<Record<string, (v: unknown) => boolean>> = {
  'btg-receita-data-liquidacao-ausente': (v) =>
    typeof v === 'object' &&
    v !== null &&
    typeof (v as Record<string, unknown>)['dataLiquidacao'] === 'string' &&
    RE_DATA_ISO.test((v as Record<string, unknown>)['dataLiquidacao'] as string)
}

export function validarRespostaDecisao(tipo: string, resposta: unknown): void {
  const validador = VALIDADORES_RESPOSTA_DECISAO[tipo]
  if (!validador) {
    throw new RespostaDecisaoInvalidaError(`nenhum validador registrado para o tipo de decisão "${tipo}"`)
  }
  if (!validador(resposta)) {
    throw new RespostaDecisaoInvalidaError(`resposta não corresponde à forma esperada do tipo "${tipo}"`)
  }
}

export function lerRespostaDecisaoValidada<T>(json: string, tipo: string): T {
  let bruto: unknown
  try {
    bruto = JSON.parse(json)
  } catch {
    throw new RespostaDecisaoInvalidaError(`resposta_json não é JSON válido para tipo "${tipo}"`)
  }
  validarRespostaDecisao(tipo, bruto)
  return bruto as T
}
