import type { RegistroExtraidoContaCorrenteC6 } from './registro-extraido.js'

/**
 * Estágio 2 do pipeline
 * em preparação, mutável, por domínio. Autorizado na F1-D só na forma
 * mínima determinística — sem Categoria, Tipo Econômico, Titular,
 * recorrência, transferência interna, conciliação ou aprendizado.
 *
 * `dataPrincipal` = Data Lançamento (decisão de produto aprovada);
 * `dataContabil` continua preservada como evidência/rastreabilidade, nunca
 * vira a data principal.
 */
export interface LancamentoPropostoC6 {
  documentoFisicoId: string
  dataPrincipal: string
  dataContabil: string
  titulo: string
  descricao: string | null
  valor: number
  direcao: 'Entrada' | 'Saida'
}

export function paraLancamentoProposto(registro: RegistroExtraidoContaCorrenteC6): LancamentoPropostoC6 {
  return {
    documentoFisicoId: registro.documentoFisicoId,
    dataPrincipal: registro.dataLancamento,
    dataContabil: registro.dataContabil,
    titulo: registro.titulo,
    descricao: registro.descricao,
    valor: registro.valorNormalizado,
    direcao: registro.direcao
  }
}
