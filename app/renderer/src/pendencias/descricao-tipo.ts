/** Copy humana derivada na aplicação — nunca persistida no domínio (mesmo princípio de FORMATO_EXIBICAO na F2-A). */
const DESCRICAO_TIPO_DECISAO: Record<string, string> = {
  'btg-receita-data-liquidacao-ausente': 'Data de liquidação não identificada nesta receita'
}

export function descricaoTipo(tipo: string): string {
  return DESCRICAO_TIPO_DECISAO[tipo] ?? 'Decisão necessária'
}
