/**
 * Registro central de versionamento por formato+capacidade. Cada
 * chave versiona o CONTRATO INTEIRO que produz o resultado persistido
 * (detecção + parsing + normalização + transformação para Proposta) — não
 * só "a versão do parser". Bump só quando esse contrato mudar de forma
 * incompatível com resultados já persistidos daquela chave; nunca invalida
 * as outras chaves (ex.: mudar `btg:receita` nunca invalida `btg:posicao`).
 *
 * Uma linha de `documento_processamento` só é lida como reaproveitável
 * quando sua `processamento_versao` bate com o valor atual aqui. Versões
 * antigas nunca são apagadas — só deixam de ser candidatas a reuso.
 */
export const VERSOES_PROCESSAMENTO: Readonly<Record<string, number>> = {
  'ativos:posicao': 1,
  'banco-a:unica': 1,
  'btg:posicao': 2,
  'btg:receita': 1,
  'btg:posicao-renda-fixa': 1,
  'btg:posicao-fundos': 1,
  // Só registro extraído das abas Previdência Externa/Individual; capacidade OPCIONAL (documento sem plano não a tem — ver `capacidadeOpcionalAusente`).
  'btg:posicao-previdencia': 1,
  // Só registro extraído do bloco "Posição > Opções" (Derivativos do Sumário); capacidade OPCIONAL (conta sem opções não tem o bloco).
  'btg:posicao-opcoes': 1,
  // Só registros extraídos de conferência do Sumário (Sumário completo, Valores em Trânsito, saldo da Conta Corrente, resultado acumulado do aluguel); capacidade OPCIONAL.
  'btg:conferencia-sumario': 1,
  // 3: Pacote 4 F13/F14/ETAPA 3 — passa a extrair tambem pendentesQualificacao (JUROS S/ CAPITAL -
  // ALUGUEL sem forma qualificada vai para Pendencias) e aluguelAcoes (5 componentes de Aluguel de
  // Acoes) do mesmo extrato Conta Corrente BTG; documentos processados na versao 2 nao tem esses fatos.
  // 4: — "JUROS S/ CAPITAL S/ {ativo}" sem qualificação comprovado pelo razão "Renda Variavel > Movimentação > Ações" do mesmo
  // extrato passa a ser registro de JCP (subtipo nao-informada), não pendência. Reapresentar um extrato antigo reprocessa só esta
  // capacidade; a versão 3 fica preservada e a leitura usa a mais recente (nunca soma as duas).
  // 5: D9 — "RENDIMENTOS - À VISTA s/ <ação>" passa a ser renda recebida (natureza RendimentoAcao); a versão 4 fica preservada, a leitura usa a mais recente.
  // 6: D9 — "RENDIMENTOS - ALUGUEL s/ <ação>" (não FII) também é RendimentoAcao; quem já tem a versão 5 relê o extrato.
  'btg:renda-recebida': 6,
  'btg:retorno-fundos': 1,
  // 2: S10 — cada transferência passa a guardar o fingerprint (HMAC) da contraparte, base da prova entre titulares. Extratos importados na versão 1 são reprocessados SÓ nesta capacidade
  // quando reapresentados; a versão 1 fica preservada (nunca apagada) e a leitura vigente usa a mais recente.
  'btg:fluxos-conta': 2,
  'c6-extrato:unica': 1,
  'c6-fatura:unica': 1,
  // 2: F02 — passa a registrar a evidência do emissor sobre a fatura (total, vencimento, pagamento anterior) em 'itau-fatura-documento'.
  'itau-fatura:unica': 3,
  // Movimentação manual — cada lançamento é a sua própria cadeia registro→item→lançamento (não é um documento do usuário).
  'manual:unica': 1,
  'operacoes-finalizadas:operacoes': 1,
  // 2: F01 — leitura de linhas por proximidade vertical (antes perdia lançamentos na fronteira de arredondamento) + conferência com saldos impressos.
  'santander:unica': 2,
  'santander-fatura:unica': 1,
  'xp-posicao:posicao': 2
}

/**
 * Conjunto de capacidades que a versão ATUAL do Aureon espera para cada
 * formato — não apenas o que já está persistido no banco. Isso é o que
 * permite ao preflight perceber uma capacidade nova (ex.: uma futura
 * terceira capacidade do BTG) como ausente, mesmo quando o documento já
 * tem outras capacidades concluídas e persistidas.
 */
export const CAPACIDADES_ATUAIS_POR_FORMATO: Readonly<Record<string, readonly string[]>> = {
  'ativos': ['posicao'],
  'banco-a': ['unica'],
  'btg': ['posicao', 'receita', 'posicao-renda-fixa', 'posicao-fundos', 'posicao-previdencia', 'posicao-opcoes', 'conferencia-sumario', 'renda-recebida', 'retorno-fundos', 'fluxos-conta'],
  'c6-extrato': ['unica'],
  'c6-fatura': ['unica'],
  'itau-fatura': ['unica'],
  'operacoes-finalizadas': ['operacoes'],
  'santander': ['unica'],
  'santander-fatura': ['unica'],
  'xp-posicao': ['posicao']
}

/** Capacidades que só existem quando o documento traz a aba correspondente (conta sem plano de previdência não tem a aba). Ausência declarada ≠ pendência. */
export const CAPACIDADES_OPCIONAIS_POR_FORMATO: Readonly<Record<string, readonly string[]>> = { btg: ['posicao-previdencia', 'posicao-opcoes', 'conferencia-sumario'] }

export function chaveProcessamento(formato: string, capacidade: string): string {
  return `${formato}:${capacidade}`
}

export function versaoAtual(formato: string, capacidade: string): number {
  const chave = chaveProcessamento(formato, capacidade)
  const versao = VERSOES_PROCESSAMENTO[chave]
  if (versao === undefined) {
    throw new Error(`versão de processamento não registrada para a chave "${chave}"`)
  }
  return versao
}
