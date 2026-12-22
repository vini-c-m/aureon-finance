/**
 * Banco que este aplicativo NÃO pode abrir com segurança: criado por versão mais nova, com histórico de migrations desconhecido, ilegível ou sem ser um banco do Aureon.
 * Lançado ANTES de qualquer escrita (a inspeção é somente leitura); o arquivo original fica intacto. Só o CÓDIGO viaja — nunca caminho nem conteúdo.
 */
export type CodigoSchemaIncompativel = 'versao-futura' | 'versao-desconhecida' | 'banco-ilegivel' | 'banco-nao-aureon'

export class ErroSchemaIncompativel extends Error {
  constructor(readonly codigo: CodigoSchemaIncompativel) {
    super(`schema incompatível (${codigo})`)
    this.name = 'ErroSchemaIncompativel'
  }
}
