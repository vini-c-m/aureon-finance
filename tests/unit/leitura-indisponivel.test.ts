import { describe, expect, it, vi } from 'vitest'
import { CODIGO_LEITURA_INDISPONIVEL, lendoOuIndisponivel } from '../../app/application/leitura-indisponivel'
import { rejeitandoBancoOcupado } from '../../app/application/rejeitar-banco-ocupado'
import { CODIGO_BANCO_OCUPADO } from '../../app/application/banco-ocupado'
import { BancoOcupadoError } from '../../app/persistence/protecao-sqlite'

/** O handler IPC de leitura nunca troca uma falha por lista vazia. */
describe('lendoOuIndisponivel', () => {
  it('consulta bem-sucedida sem registros continua chegando como lista vazia', async () => {
    await expect(lendoOuIndisponivel('listar movimentações', async () => [])).resolves.toEqual([])
  })

  it('consulta bem-sucedida com registros passa intacta', async () => {
    const linhas = [{ id: 1 }, { id: 2 }]
    await expect(lendoOuIndisponivel('listar movimentações', async () => linhas)).resolves.toBe(linhas)
  })

  it('falha de leitura rejeita com código estável, sem repassar a mensagem original nem resolver como []', async () => {
    const erroLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    const leitura = lendoOuIndisponivel('listar movimentações', async () => {
      throw new Error('qa-read-fault SELECT payload_json FROM entidade_definitiva')
    })
    await expect(leitura).rejects.toThrow(CODIGO_LEITURA_INDISPONIVEL)
    await leitura.catch((erro: Error) => expect(erro.message).not.toContain('payload_json'))
    // O log registra só o tipo do erro, nunca a mensagem (que pode carregar SQL).
    expect(JSON.stringify(erroLog.mock.calls)).not.toContain('payload_json')
    erroLog.mockRestore()
  })

  it('falha síncrona também é rejeitada (nunca escapa como valor)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(lendoOuIndisponivel('listar posições', () => { throw new TypeError('x') })).rejects.toThrow(CODIGO_LEITURA_INDISPONIVEL)
    vi.restoreAllMocks()
  })

  it('banco ocupado mantém o contrato próprio através de rejeitandoBancoOcupado', async () => {
    const chamada = rejeitandoBancoOcupado(() => lendoOuIndisponivel('listar receitas', async () => { throw new BancoOcupadoError() }))
    await expect(chamada).rejects.toThrow(CODIGO_BANCO_OCUPADO)
  })

  it('nova tentativa após a falha volta a ler normalmente (sem estado preso)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const ler = vi.fn().mockRejectedValueOnce(new Error('falha')).mockResolvedValueOnce([{ id: 7 }])
    await expect(lendoOuIndisponivel('listar movimentações', ler)).rejects.toThrow(CODIGO_LEITURA_INDISPONIVEL)
    await expect(lendoOuIndisponivel('listar movimentações', ler)).resolves.toEqual([{ id: 7 }])
    vi.restoreAllMocks()
  })
})
