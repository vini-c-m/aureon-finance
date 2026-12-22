import type { ContagemValorIpc, DespesasIdentificadasIpc } from '../../../application/ipc-contract'

const NENHUMA: ContagemValorIpc = { quantidade: 0, total: null }

/** Fixture de teste: bloco de despesas disponível e sem nenhuma transação com prova (nunca R$ 0,00). */
export const DESPESAS_SEM_PROVA: DespesasIdentificadasIpc = {
  situacao: 'disponivel',
  motivo: null,
  total: null,
  parcelas: { despesaExplicita: NENHUMA, compraFaturaC6: NENHUMA, compraFaturaItau: NENHUMA },
  foraDoSubtotal: { saidasExtratoSemTipo: NENHUMA, outrasSaidasSemProva: NENHUMA, parcelasFaturaCompetenciaNaoConfirmada: NENHUMA, estornos: NENHUMA, creditosFaturaAmbiguos: NENHUMA },
  naoContemplados: ['saidas-de-extrato-sem-natureza-confirmada', 'parcelas-de-fatura-competencia-nao-confirmada', 'compras-de-fatura-itau', 'estornos-nao-abatidos'],
  cobertura: { comprasFaturaItauSemCompetencia: 0, comprasFaturaC6SemDecisao: 0, pagamentosCartaoSemVinculoComprovado: NENHUMA }
}
