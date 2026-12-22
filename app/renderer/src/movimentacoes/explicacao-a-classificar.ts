import type { MovimentacaoIpc } from '../../../application/ipc-contract'

/**
 * "Por que está a classificar?" — explicação de UMA movimentação sem finalidade explicada, montada só com campos que o backend já
 * entrega no DTO (`finalidadeNaoIdentificada`, `fluxoFinanceiro`, `sugestaoAprendida`, `apresentacaoAusente`, `documentoNome`).
 * Nunca sugere categoria, nunca adivinha a causa: o DTO não diz se o motor viu conflito entre decisões ou falta de evidência, então
 * esse caso usa a mensagem genérica, que nomeia as duas possibilidades sem afirmar qual delas ocorreu.
 */
export type MotivoAClassificar = 'decisao-obrigatoria' | 'sem-finalidade' | 'natureza-indefinida' | 'sugestao' | 'credito' | 'sem-regra-segura'

export interface ExplicacaoAClassificar {
  motivo: MotivoAClassificar
  porque: string
  /** O que o Aureon afirma com segurança sobre esta linha. */
  afirma: string[]
  acao: string
}

const MEIO: Record<string, string> = { pix: 'PIX', ted: 'TED', cartao: 'cartão', boleto: 'boleto' }

function oQueAfirma(item: MovimentacaoIpc): string[] {
  const afirma = [item.documentoNome ? `Data, valor e descrição lidos do documento “${item.documentoNome}”.` : 'Data, valor e descrição lidos do documento de origem.']
  const meio = item.apresentacaoAusente?.meio
  if (meio) afirma.push(`Meio de pagamento: ${MEIO[meio] ?? meio}.`)
  const f = item.fluxoFinanceiro.tipo
  if (f === 'saida') afirma.push('O valor já conta nas Saídas do mês; só não entra em nenhuma categoria de despesa.')
  else if (f === 'entrada') afirma.push('O valor já conta nas Entradas do mês, sem virar receita identificada.')
  else afirma.push('O valor fica fora de Entradas e Saídas enquanto a natureza não for definida.')
  return afirma
}

export function explicarAClassificar(item: MovimentacaoIpc): ExplicacaoAClassificar {
  const afirma = oQueAfirma(item)
  if (item.finalidadeNaoIdentificada === 'obrigatoria') {
    return {
      motivo: 'decisao-obrigatoria',
      porque: 'O documento não diz para que serviu este PIX/TED. Pela regra já registrada, um PIX/TED de R$ 5 mil ou mais sem finalidade é decisão sua: o Aureon não presume a finalidade.',
      afirma,
      acao: 'Informe a finalidade em “Classificar”. A decisão também aparece em Pendências.'
    }
  }
  if (item.finalidadeNaoIdentificada === 'sem-finalidade') {
    return {
      motivo: 'sem-finalidade',
      porque: 'O documento não diz para que serviu este PIX/TED. Abaixo de R$ 5 mil ele fica como “sem finalidade”, sem ser pendência obrigatória.',
      afirma,
      acao: 'Classifique em “Classificar” quando quiser; nada fica bloqueado enquanto isso.'
    }
  }
  if (item.fluxoFinanceiro.tipo === 'ambiguo') {
    return {
      motivo: 'natureza-indefinida',
      porque:
        item.fluxoFinanceiro.motivo === 'credito-fatura-sem-contrato'
          ? 'O documento não diz se este crédito na fatura é pagamento, estorno ou ajuste, e nenhum vínculo com uma compra está comprovado.'
          : 'O documento não define se esta movimentação é entrada ou saída.',
      afirma,
      acao: 'Se você souber o que é, informe em “Classificar”.'
    }
  }
  if (item.sugestaoAprendida) {
    return {
      motivo: 'sugestao',
      porque: 'Existe uma regra aprendida com decisões suas que combina com esta linha, mas ela ainda não foi confirmada. O Aureon só classifica sozinho com regra confirmada.',
      afirma,
      acao: 'Abra “Classificar” para aplicar a sugestão, usá-la só desta vez ou recusá-la.'
    }
  }
  if (item.fluxoFinanceiro.tipo === 'entrada') {
    return {
      motivo: 'credito',
      porque: 'Nenhuma regra de receita, transferência ou investimento se aplicou com segurança. Créditos nunca recebem categoria de despesa automaticamente.',
      afirma,
      acao: 'Informe a natureza em “Classificar”.'
    }
  }
  return {
    motivo: 'sem-regra-segura',
    porque:
      'Nenhuma regra, decisão aprovada ou evidência do documento definiu a categoria sem ambiguidade. Isso acontece quando falta evidência ou quando decisões anteriores apontam destinos diferentes; o Aureon não escolhe entre elas nem deduz pela loja.',
    afirma,
    acao: 'Escolha a categoria em “Classificar”. Para lançamentos equivalentes, use “Classificar em lote”, no topo da aba A classificar.'
  }
}
