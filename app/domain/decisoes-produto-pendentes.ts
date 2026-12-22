/**
 * Mudanças de regra financeira que dependem da confirmação expressa do responsável pelo produto.
 *
 * CONFIRMADA em 25/11/2026: `RENDIMENTOS - À VISTA s/ <ação>` (não FII) é provento, natureza `RendimentoAcao`, apresentado na
 * rubrica própria "Rendimentos de ações" (grupo `RendimentosAcoes`, separado de Dividendos).
 * AMPLIADA em 26/11/2026, por decisão do responsável pelo produto com base na comprovação documental da auditoria pós-H1–H5: `RENDIMENTOS - ALUGUEL s/ <ação>` (não FII)
 * também é `RendimentoAcao` (é o provento da própria ação emprestada, não a remuneração do empréstimo). `RENDIMENTOS - ALUGUEL s/ FII …` continua fora.
 * Os extratos BTG já importados são relidos pela versão de processamento de `btg:renda-recebida`.
 */
export const D9_RENDIMENTO_ACAO_EM_PROVENTOS = true
