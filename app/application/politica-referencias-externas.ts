/**
 * Referências EXTERNAS de classificação = qualquer conhecimento que não vem do pacote aprovado (v9) nem de uma decisão da própria pessoa no aplicativo:
 * o arquivo JSON de regras complementares (Configurações), a carga automática de abertura (`AUREON_REFERENCIAS_LOCAIS`, `referencias-locais.json` em
 * userData, `.aureon-local/`) e a carga das planilhas históricas de referência.
 *
 * No aplicativo DISTRIBUÍDO (empacotado) elas são sempre recusadas: nenhuma variável de ambiente as libera. Só o ambiente de desenvolvimento/testes
 * (app NÃO empacotado, rodado a partir do código-fonte, com banco descartável) mantém essas ferramentas de manutenção. A variável de teste
 * `AUREON_TEST_SIMULAR_EMPACOTADO` só pode APERTAR a regra (simular o distribuído nos E2E), nunca afrouxá-la.
 */
export function referenciasExternasPermitidas(contexto: { empacotado: boolean; ambiente: NodeJS.ProcessEnv }): boolean {
  if (contexto.empacotado) return false
  if (contexto.ambiente['AUREON_TEST_MODE'] === 'true' && contexto.ambiente['AUREON_TEST_SIMULAR_EMPACOTADO'] === 'true') return false
  return true
}
