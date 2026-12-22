import { normalizarPalavraChave } from './taxonomia.js'

/**
 * Crédito de conta-salário. O extrato Santander grava "TED CONTA SALARIO <nome>": uma TED saída de uma CONTA-SALÁRIO — que, por regra
 * bancária, só transfere para outra conta do MESMO titular (portabilidade). Isso NÃO prova, sozinho, que é salário NEM que é transferência interna:
 *  - se a conta-salário de origem NÃO está no Aureon, este crédito é a única aparição do salário → receita (Receitas/Salário);
 *  - se a conta-salário de origem TAMBÉM está no Aureon, o salário já entrou lá → classificar de novo como receita contaria duas vezes; é
 *    transferência entre contas.
 * Como as duas leituras são plausíveis e mudam os totais, o Aureon NÃO decide: reconhece a natureza, nunca classifica sozinho e pede a decisão do
 * usuário (revisão em lote, com prévia e desfazer). Uma regra do próprio usuário (decisão humana importada) continua valendo, como qualquer regra.
 *
 * Reconhecimento: só o rótulo institucional no INÍCIO do texto, só crédito, só na origem onde foi observado (extrato Santander). "TED" comum, TED de
 * terceiro e TED recebida nunca casam aqui.
 */
export const PREFIXO_CREDITO_CONTA_SALARIO = 'ted conta salario'
const ORIGENS_COM_ROTULO: readonly string[] = ['lancamento-santander']

export function ehCreditoContaSalario(origemTipo: string, textoObservado: string, centavos: number): boolean {
  return centavos > 0 && ORIGENS_COM_ROTULO.includes(origemTipo) && normalizarPalavraChave(textoObservado).startsWith(PREFIXO_CREDITO_CONTA_SALARIO)
}
