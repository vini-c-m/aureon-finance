import type { IntegridadeImportacaoIpc, ProcessarArquivoResult } from './ipc-contract.js'
import { ehLeituraItauNaoConferida } from '../domain/registro-extraido.js'

/**
 * Desfecho de integridade de um documento importado. Função pura sobre o resultado já produzido pelo backend: não lê banco, não decide
 * nada financeiro e nunca converte falha em sucesso. Regras:
 * - não reconhecido → `rejeitado` (nada foi importado);
 * - a inclusão nos totais falhou → `parcial` (o documento está gravado, mas não entra nos totais; reenviar não duplica);
 * - menos movimentações incluídas do que extraídas → `parcial`;
 * - capacidade de um documento multi-capacidade com falha → `parcial` (todas falharam → `rejeitado`);
 * - fatura Santander retida / divergente, OCR com linhas pendentes → `exige-conferencia`;
 * - fatura Itaú cuja leitura não fecha com o total impresso (ou com indício de linha não lida) → `parcial` / `exige-conferencia`;
 * - documento reconhecido sem nenhuma movimentação → `exige-conferencia` (nunca "importado com sucesso" com zero linhas);
 * - o resto → `integral`.
 * Resultados de OCR em andamento não têm desfecho ainda: `integridade` fica indefinida (a UI mostra o progresso).
 */
const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`

export function avaliarIntegridadeImportacao(resultado: ProcessarArquivoResult): IntegridadeImportacaoIpc | undefined {
  if (!resultado.reconhecido) return { nivel: 'rejeitado', mensagem: 'Nada deste documento foi importado.' }
  const linhas = resultado.contagemLinhas
  const comLinhas = linhas ? { linhas } : {}

  if (resultado.promocaoFalhou === true) {
    return {
      nivel: 'parcial',
      mensagem: 'O documento foi guardado, mas não conseguimos incluí-lo nos totais agora. Nada foi perdido: envie o arquivo de novo para concluir (o Aureon não duplica).',
      ...comLinhas
    }
  }

  switch (resultado.modelo) {
    case 'capacidade-unica': {
      const { movimentacoesPreparadas: extraidas, movimentacoesPromovidas: incluidas } = resultado
      const jaNosTotais = resultado.movimentacoesJaNosTotais ?? 0
      const aguardandoDecisao = resultado.movimentacoesAguardandoDecisao ?? 0
      const emProcessamento = incluidas === undefined ? 0 : extraidas - incluidas - jaNosTotais - aguardandoDecisao
      if (incluidas !== undefined && emProcessamento > 0) {
        return {
          nivel: 'parcial',
          mensagem: `${plural(incluidas, 'movimentação foi incluída', 'movimentações foram incluídas')} nos totais de ${extraidas}; ${plural(emProcessamento, 'ainda aguarda', 'ainda aguardam')} processamento.`,
          ...comLinhas
        }
      }
      if (aguardandoDecisao > 0) {
        return { nivel: 'exige-conferencia', mensagem: `${plural(aguardandoDecisao, 'movimentação aguarda', 'movimentações aguardam')} a sua decisão em Pendências antes de entrar nos totais.`, ...comLinhas }
      }
      if (extraidas === 0) {
        return { nivel: 'exige-conferencia', mensagem: 'O documento foi reconhecido, mas nenhuma movimentação foi encontrada nele. Confira se é o arquivo certo.', ...comLinhas }
      }
      if (resultado.diasComSaldoDivergente !== undefined && resultado.diasComSaldoDivergente > 0) {
        // As movimentações legíveis entraram; o saldo impresso não fecha em alguns dias (pode haver movimentação que o documento não mostra). Informativo.
        return { nivel: 'integral', mensagem: `${plural(extraidas, 'movimentação importada', 'movimentações importadas')}. O saldo impresso não fecha em ${plural(resultado.diasComSaldoDivergente, 'dia', 'dias')}; se faltar algo, você pode adicionar a movimentação manualmente.`, ...comLinhas }
      }
      if (resultado.saldosNaoConferiveis === true) {
        return { nivel: 'integral', mensagem: `${plural(extraidas, 'movimentação importada', 'movimentações importadas')}. Este extrato não traz saldos suficientes para conferência; se faltar algo, você pode adicionar a movimentação manualmente.`, ...comLinhas }
      }
      if (incluidas !== undefined && jaNosTotais > 0) {
        // arquivo reapresentado: nada é novo; o que ele próprio já tinha nos totais conta como contabilizado
        const novas = resultado.reaproveitado ? 0 : incluidas
        const contabilizadas = jaNosTotais + (resultado.reaproveitado ? incluidas : 0)
        return { nivel: 'integral', mensagem: `${plural(novas, 'movimentação nova incluída', 'movimentações novas incluídas')}; ${plural(contabilizadas, 'já estava', 'já estavam')} nos totais e não ${contabilizadas === 1 ? 'foi somada' : 'foram somadas'} de novo.`, ...comLinhas }
      }
      return { nivel: 'integral', mensagem: `${plural(extraidas, 'movimentação importada', 'movimentações importadas')} integralmente.`, ...comLinhas }
    }
    case 'multi-capacidade': {
      const falhas = resultado.capacidades.filter((c) => !c.sucesso).length
      if (resultado.capacidades.length === 0 || falhas === resultado.capacidades.length) {
        return { nivel: 'rejeitado', mensagem: 'Nenhuma parte deste documento pôde ser importada.' }
      }
      if (falhas > 0) {
        return { nivel: 'parcial', mensagem: `${plural(resultado.capacidades.length - falhas, 'parte foi importada', 'partes foram importadas')} e ${plural(falhas, 'parte não pôde ser importada', 'partes não puderam ser importadas')}; veja abaixo qual.` }
      }
      return { nivel: 'integral', mensagem: 'Todas as partes do documento foram importadas.' }
    }
    case 'fatura-santander': {
      if (resultado.retidaPorPossivelReapresentacao === true) {
        return { nivel: 'exige-conferencia', mensagem: 'Esta fatura parece uma nova versão de uma já conferida por você. Foi guardada sem lançamentos novos.' }
      }
      if (resultado.mesmosLancamentosOutroVencimento === true) {
        // Ambíguo — nada foi somado de novo, e a fatura não é dita "conferida".
        return { nivel: 'exige-conferencia', mensagem: 'Os lançamentos desta fatura são iguais aos de outra já importada, mas o vencimento impresso é de outro mês. Nada foi somado de novo. Se for mesmo outra fatura, adicione os lançamentos manualmente.' }
      }
      // A diferença com o resumo impresso é só informativa. Só as linhas de leitura incerta (ainda fora dos totais) pedem uma conferência opcional.
      const n = resultado.lancamentosRetidosPorDivergencia
      const diferenca = resultado.diferencaDespesasCentavos ?? null
      const textoDiferenca = diferenca !== null && diferenca !== 0 ? ` A soma lida ficou R$ ${(Math.abs(diferenca) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${diferenca > 0 ? 'abaixo' : 'acima'} do total impresso na fatura.` : ''
      if (n > 0) {
        return { nivel: 'exige-conferencia', mensagem: `${plural(n, 'lançamento aguarda', 'lançamentos aguardam')} a sua conferência em Pendências antes de entrar nos totais.${textoDiferenca}` }
      }
      if (resultado.reconciliacao === 'divergente') {
        return { nivel: 'integral', mensagem: `Fatura importada.${textoDiferenca} Você pode conferir quando quiser.` }
      }
      return { nivel: 'integral', mensagem: 'Fatura importada e conferida com o resumo impresso.' }
    }
    case 'fatura-itau': {
      // Leitura que não fecha com o documento nunca é integral. Nada é compensado nem bloqueado; a diferença é declarada.
      const c = resultado.conferencia
      if (!c || !ehLeituraItauNaoConferida(c)) return { nivel: 'integral', mensagem: 'Documento importado integralmente.' }
      if (c.diferencaCentavos !== null) {
        const valor = (Math.abs(c.diferencaCentavos) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        return c.diferencaCentavos > 0
          ? { nivel: 'parcial', mensagem: `A soma lida ficou R$ ${valor} abaixo do total de lançamentos impresso na fatura: pode faltar lançamento. O que foi lido entrou nos totais; confira com a fatura e adicione o que faltar.` }
          : { nivel: 'exige-conferencia', mensagem: `A soma lida ficou R$ ${valor} acima do total de lançamentos impresso na fatura. Confira com a fatura antes de usar os totais.` }
      }
      const n = c.linhasNaoInterpretadas
      const motivo =
        n > 0
          ? plural(n, 'linha parece ser lançamento e não foi lida', 'linhas parecem ser lançamentos e não foram lidas')
          : c.subtotaisDivergentes > 0
            ? 'O subtotal impresso de um cartão não fecha com as linhas lidas'
            : 'Os totais impressos se contradizem'
      return { nivel: 'parcial', mensagem: `${motivo}, e a fatura não traz um total que permita conferir. O que foi lido entrou nos totais; confira com a fatura e adicione o que faltar.` }
    }
    case 'ocr-assistido': {
      if (resultado.estado === 'processando') return undefined
      const pendentes = resultado.resumo?.pendentes ?? 0
      return pendentes > 0
        ? { nivel: 'exige-conferencia', mensagem: `${plural(pendentes, 'linha aguarda', 'linhas aguardam')} a sua revisão antes de entrar nos totais.` }
        : { nivel: 'integral', mensagem: 'Revisão concluída.' }
    }
    default:
      return { nivel: 'integral', mensagem: 'Documento importado integralmente.' }
  }
}

/** Anexa a integridade ao resultado (sem alterar nenhum outro campo). */
export function comIntegridade(resultado: ProcessarArquivoResult): ProcessarArquivoResult {
  const integridade = avaliarIntegridadeImportacao(resultado)
  return integridade === undefined ? resultado : { ...resultado, integridade }
}
