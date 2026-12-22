/**
 * Um DocumentoFisico pode oferecer zero, uma ou várias capacidades
 * Documentais, semanticamente independentes entre si. Cada
 * capacidade tem detecção, extração, resultado e erro próprios — falha em
 * uma nunca invalida ou se mistura ao resultado de outra.
 *
 * Introduzido especificamente para o caso real BTG (posição + receita no
 * mesmo arquivo). Não é um framework genérico de capacidades — só o
 * suficiente para este caso comprovado.
 *
 * `posicao-renda-fixa`/`posicao-fundos` (Fase 3 — BTG Renda Fixa + Fundos):
 * abas próprias do BTG, estruturalmente distintas de "Posição > Ações"
 * (Renda Variavel) — nunca fundidas na mesma capacidade `posicao`, mesmo
 * princípio de nunca somar/misturar fontes estruturalmente diferentes.
 *
 * `posicao-previdencia`: abas "Previdência Externa/Individual" do BTG — só registro extraído (`proposta: null`)
 * nunca vira posição do patrimônio informado nem entra em soma; serve à cobertura documental (Sumário × planos) e à prova de classe.
 *
 * `posicao-opcoes`: bloco "Posição > Opções" da aba Renda Variavel do BTG (o "Derivativos" do Sumário) — só registro extraído, fonte INDEPENDENTE de
 * conferência: nunca vira posição do patrimônio informado, nunca é somada e não classifica nada.
 *
 * `conferencia-sumario`: Sumário completo (colunas históricas), Valores em Trânsito (fluxo a liquidar), saldo da Conta Corrente e resultado acumulado do
 * aluguel — só registros extraídos de CONFERÊNCIA, com a natureza de cada componente separada; nunca entram no patrimônio informado nem em soma alguma.
 *
 * `renda-recebida` (rendas de investimentos)
 * proventos EFETIVAMENTE CREDITADOS na aba "Conta Corrente" — independente de
 * `receita` ("Valores em Trânsito" = pendência), nunca fundida com ela.
 */
export type CapacidadeDocumental =
  | 'posicao'
  | 'receita'
  | 'posicao-renda-fixa'
  | 'posicao-fundos'
  | 'posicao-previdencia'
  | 'posicao-opcoes'
  | 'conferencia-sumario'
  | 'renda-recebida'
  | 'retorno-fundos'
  | 'fluxos-conta'
