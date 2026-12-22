import { MENSAGEM_BANCO_OCUPADO } from './importacao-store'

/**
 * Avisos de documentos que NÃO entraram (ou só entraram em parte) nos resultados. Cada aviso responde, em linguagem simples:
 * por que não entrou nos resultados, o que aconteceu com os dados e o que o usuário pode fazer. Nada aqui afirma o que o Aureon não comprova:
 * só descreve o efeito real (nenhum valor deste arquivo entrou nos totais; o original no computador do usuário nunca é alterado).
 */
export interface Orientacao {
  porQue: string
  seusDados: string
  proximoPasso: string
}

const ARQUIVO_ORIGINAL_INTACTO = 'o arquivo original no seu computador não foi alterado'

/** Mensagens que o backend já devolve (texto exato) → orientação. Mensagem desconhecida não ganha orientação inventada. */
const POR_MENSAGEM: ReadonlyArray<{ mensagem: string; orientacao: Orientacao }> = [
  {
    mensagem: 'Este tipo de documento ainda não é suportado pelo Aureon.',
    orientacao: {
      porQue: 'O Aureon não reconheceu a estrutura deste arquivo como um dos formatos que sabe ler.',
      seusDados: `Nenhum valor dele entrou nos resultados e ${ARQUIVO_ORIGINAL_INTACTO}.`,
      proximoPasso: 'Confira se é o extrato, a fatura ou o relatório correto (e não uma foto ou outro tipo de arquivo). Se for de uma instituição que você usa, este formato ainda não é aceito.'
    }
  },
  {
    mensagem: 'Não foi possível concluir o processamento deste documento.',
    orientacao: {
      porQue: 'Houve uma falha ao ler este documento, então o Aureon não confirma nenhum valor dele.',
      seusDados: `Nenhum valor dele entrou nos totais e ${ARQUIVO_ORIGINAL_INTACTO}.`,
      proximoPasso: 'Envie o arquivo novamente. Se o aviso se repetir, o arquivo pode estar incompleto, danificado ou ser de um formato diferente do esperado.'
    }
  },
  {
    mensagem: 'Não foi possível conferir este extrato com os saldos impressos nele, então o Aureon não o importou.',
    orientacao: {
      porQue: 'O extrato imprime o saldo de cada dia, mas o Aureon não conseguiu usar esses saldos para conferir a leitura. Quando a soma só não fecha em algum dia, o extrato é importado e o aviso aparece depois.',
      seusDados: `Nenhum lançamento dele entrou nos totais, para não esconder uma diferença; ${ARQUIVO_ORIGINAL_INTACTO}.`,
      proximoPasso: 'Envie o arquivo de novo. Se o aviso se repetir, guarde o arquivo original e peça a análise do documento: o formato pode ter mudado.'
    }
  },
  {
    mensagem: 'Não foi possível identificar com segurança o mês deste extrato, então o Aureon não o importou.',
    orientacao: {
      porQue: 'O Aureon leu as movimentações, mas o mês e o ano impressos no topo do extrato estão ausentes, repetidos com valores diferentes ou não batem com as datas dos lançamentos. Sem isso ele não sabe a que mês o extrato pertence e não adivinha.',
      seusDados: `Nenhum lançamento dele entrou nos totais e ${ARQUIVO_ORIGINAL_INTACTO}.`,
      proximoPasso: 'Confira se é o extrato mensal completo baixado do banco e envie de novo. Se o aviso se repetir, guarde o arquivo original e peça a análise do documento: o formato pode ter mudado.'
    }
  },
  {
    mensagem: 'Não foi possível abrir este documento protegido.',
    orientacao: {
      porQue: 'O Aureon não conseguiu abrir a proteção (senha) deste arquivo.',
      seusDados: `Nada dele entrou nos resultados e ${ARQUIVO_ORIGINAL_INTACTO}.`,
      proximoPasso: 'Confira a senha deste arquivo e tente de novo, informando-a no card do envio.'
    }
  },
  {
    mensagem: 'Não foi possível acessar a credencial necessária para abrir este documento.',
    orientacao: {
      porQue: 'Este arquivo é protegido por senha, e não há senha cadastrada que o abra.',
      seusDados: `Nada dele entrou nos resultados e ${ARQUIVO_ORIGINAL_INTACTO}.`,
      proximoPasso: 'Informe a senha no card do envio ou cadastre-a em Configurações › Credenciais de documentos protegidos.'
    }
  }
]

export function orientacaoDaMensagem(mensagem: string | undefined): Orientacao | null {
  if (!mensagem || mensagem === MENSAGEM_BANCO_OCUPADO) return null // a própria mensagem do banco ocupado já traz o porquê, o estado e o próximo passo
  return POR_MENSAGEM.find((p) => p.mensagem === mensagem)?.orientacao ?? null
}

export function orientacaoForaDosTotais(motivo: 'nao-confere-com-resumo' | 'resumo-nao-lido' | 'possivel-reapresentacao', revisaoDisponivel = false): Orientacao {
  if (motivo === 'possivel-reapresentacao') {
    return {
      porQue: 'Esta fatura parece ser uma nova apresentação de outra que você já revisou e incorporou, mas o Aureon não tem prova suficiente de que seja a mesma. Para não duplicar lançamentos, ele não criou nenhum.',
      seusDados: 'Os lançamentos foram guardados como evidência; a fatura já incorporada continua exatamente como estava e nada foi apagado.',
      proximoPasso: 'Nenhum ajuste seu resolve isto agora. Se for outra fatura de fato, guarde o arquivo original e peça a análise do documento.'
    }
  }
  return {
    porQue:
      motivo === 'nao-confere-com-resumo'
        ? 'A soma dos lançamentos lidos não confere com o resumo impresso na própria fatura, então o Aureon não os usa nos totais.'
        : 'O resumo impresso desta fatura não pôde ser lido, então o Aureon não consegue conferir os lançamentos e não os usa nos totais.',
    seusDados: 'Os lançamentos foram guardados como evidência; nada foi estimado, corrigido nem apagado.',
    proximoPasso: revisaoDisponivel
      ? 'Abra Pendências e revise esta fatura: você confere cada linha incerta (com o recorte da própria fatura) e decide o cartão. Ela só entra nos totais depois que todas as linhas estiverem decididas e a soma bater com o resumo impresso.'
      : 'Nenhum ajuste seu resolve isto agora. Os valores desta fatura não aparecem em Financeiro nem nos totais; se ela for importante para o mês, guarde o arquivo original e peça a análise do documento.'
  }
}

export const ORIENTACAO_PROCESSAMENTO_PENDENTE: Orientacao = {
  porQue: 'A leitura terminou, mas o último passo para incluir estes itens nos totais não foi concluído.',
  seusDados: 'Os itens extraídos estão guardados; nada foi perdido nem duplicado.',
  proximoPasso: 'Abra a Home ou o Financeiro e toque em “Retomar processamento”. Não é uma decisão sua.'
}

export function OrientacaoDocumento({ orientacao }: { orientacao: Orientacao }) {
  return (
    <ul className="documento-orientacao" data-testid="documento-orientacao">
      <li>
        <b>Por que não entrou nos resultados:</b> {orientacao.porQue}
      </li>
      <li>
        <b>Seus dados:</b> {orientacao.seusDados}
      </li>
      <li>
        <b>O que fazer:</b> {orientacao.proximoPasso}
      </li>
    </ul>
  )
}
