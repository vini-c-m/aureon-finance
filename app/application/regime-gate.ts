/**
 * Regra ÚNICA de ativação dos gates de leitura (filtro de vigência Santander, filtro de vigência Itaú, competência Itaú por
 * vencimento) — correção de paridade teste × produção (triagem do QA de aceitação).
 *
 * - **Produção** (sem `AUREON_TEST_MODE`): vale a constante de código de cada gate (`ATIVACAO_EM_PRODUCAO_LIBERADA*`); hoje as três
 *   estão `true` (gates LIGADOS). Variável de ambiente nunca altera a produção.
 * - **Modo de teste SEM override** (variável não definida): segue o MESMO padrão da produção — é o que um QA em banco descartável
 *   precisa ver, porque o modo de produção exige a pasta de dados real e não pode ser isolado.
 * - **Modo de teste COM override explícito**: `ativo` liga; QUALQUER outro valor definido (inclusive vazio, `desligado`) desliga, para
 *   exercitar o regime sem filtro (informativo) em cenários específicos.
 *
 * Antes desta regra o modo de teste sem override DESLIGAVA os gates (o oposto da produção), o que fazia um extrato equivalente
 * somar duas vezes só no teste.
 */
export function gateSolicitadoEmTeste(solicitacao: string | undefined, padraoDeProducao: boolean): boolean {
  if (solicitacao === undefined) return padraoDeProducao
  return solicitacao === 'ativo'
}
