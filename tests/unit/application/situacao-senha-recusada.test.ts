import { describe, expect, it } from 'vitest'
import { situacaoSenhaRecusada, type CredencialConhecida } from '../../../app/application/situacao-senha-recusada.js'
import type { ProtecaoDocumentoIpc, SlotCredencialDocumento } from '../../../app/application/ipc-contract.js'

/** Três situações distintas — sem senha, cadastrada não testada, cadastrada que não abriu — e neutralidade em qualquer dúvida. */
const TENTATIVA = '2026-11-29T10:00:00.000Z'
const ANTES = '2026-11-29T09:00:00.000Z'
const DEPOIS = '2026-11-29T11:00:00.000Z'
const ausente: CredencialConhecida = { estado: 'ausente' }
const erro: CredencialConhecida = { estado: 'erro' }
const gravada = (atualizadaEm?: string): CredencialConhecida => ({ estado: 'cadastrada', ...(atualizadaEm === undefined ? {} : { atualizadaEm }) })
const C6 = (guardada: ProtecaoDocumentoIpc['guardada']): ProtecaoDocumentoIpc => ({ slots: ['c6Extrato', 'c6Fatura'], guardada, digitada: false })
const ITAU = (guardada: ProtecaoDocumentoIpc['guardada']): ProtecaoDocumentoIpc => ({ slots: ['itauFatura'], guardada, digitada: false })
const creds = (extrato: CredencialConhecida, fatura: CredencialConhecida, itau: CredencialConhecida = ausente) =>
  new Map<SlotCredencialDocumento, CredencialConhecida>([['c6Extrato', extrato], ['c6Fatura', fatura], ['itauFatura', itau]])
const de = (senha: ProtecaoDocumentoIpc | undefined, c: ReturnType<typeof creds> | null, ultimaTentativaEm = TENTATIVA) => situacaoSenhaRecusada({ ...(senha ? { senha } : {}), ultimaTentativaEm }, c)

describe('situacaoSenhaRecusada', () => {
  it('nenhuma credencial no escopo — mesmo havendo senha de OUTRO escopo', () => {
    expect(de(C6('nenhuma'), creds(ausente, ausente, gravada(ANTES)))).toBe('nenhuma-cadastrada')
    expect(de(ITAU('nenhuma'), creds(gravada(ANTES), gravada(ANTES), ausente))).toBe('nenhuma-cadastrada')
    expect(de(ITAU('nao-abriu'), creds(ausente, ausente, ausente))).toBe('nenhuma-cadastrada') // removida depois
  })
  it('cadastrada ou trocada depois da tentativa: ainda não testada neste arquivo', () => {
    expect(de(ITAU('nenhuma'), creds(ausente, ausente, gravada(DEPOIS)))).toBe('cadastrada-nao-testada')
    expect(de(ITAU('nao-abriu'), creds(ausente, ausente, gravada(DEPOIS)))).toBe('cadastrada-nao-testada') // trocada
    expect(de(C6('nao-abriu'), creds(gravada(ANTES), gravada(DEPOIS)))).toBe('cadastrada-nao-testada') // uma das duas nunca foi testada
    expect(de(C6('ilegivel'), creds(gravada(DEPOIS), ausente))).toBe('cadastrada-nao-testada')
  })
  it('já estava gravada e a tentativa registrou que não abriu', () => {
    expect(de(ITAU('nao-abriu'), creds(ausente, ausente, gravada(ANTES)))).toBe('cadastrada-nao-abriu')
    expect(de(C6('nao-abriu'), creds(gravada(ANTES), ausente))).toBe('cadastrada-nao-abriu')
  })
  it('guardada ilegível no escopo', () => {
    expect(de(ITAU('ilegivel'), creds(ausente, ausente, erro))).toBe('ilegivel')
    expect(de(C6('nenhuma'), creds(erro, ausente))).toBe('ilegivel')
  })
  it.each<[string, Parameters<typeof de>]>([
    ['registro antigo, sem os fatos da tentativa', [undefined, creds(ausente, ausente)]],
    ['credenciais não lidas', [C6('nenhuma'), null]],
    ['escopo vazio', [{ slots: [], guardada: 'nenhuma', digitada: false }, creds(ausente, ausente)]],
    ['espaço do escopo ausente da leitura', [ITAU('nao-abriu'), new Map()]],
    ['uma legível e outra com erro', [C6('nao-abriu'), creds(gravada(ANTES), erro)]],
    ['sem horário da credencial', [ITAU('nao-abriu'), creds(ausente, ausente, gravada())]],
    ['horário da credencial inválido', [ITAU('nao-abriu'), creds(ausente, ausente, gravada('ontem'))]],
    ['horário da tentativa inválido', [ITAU('nao-abriu'), creds(ausente, ausente, gravada(ANTES)), '']],
    ['mesmo instante', [ITAU('nao-abriu'), creds(ausente, ausente, gravada(TENTATIVA))]],
    ['gravada antes, mas a tentativa não viu nenhuma (contraditório)', [ITAU('nenhuma'), creds(ausente, ausente, gravada(ANTES))]],
    ['gravada antes, mas a tentativa a achou ilegível', [ITAU('ilegivel'), creds(ausente, ausente, gravada(ANTES))]]
  ])('na dúvida é indeterminada: %s', (_caso, args) => {
    expect(de(...args)).toBe('indeterminada')
  })
})
