import { describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import officeCrypto from 'officecrypto-tool'
import { desbloquearComSenha, pareceProtegido } from '../../../../app/ingestion/c6/desbloquear.js'
import { carregarWorkbook } from '../../../../app/ingestion/shared/workbook.js'

/**
 * Nenhuma senha real é usada aqui — só uma senha de teste sintética,
 * aplicada a uma planilha sintética cifrada em memória com a mesma
 * biblioteca usada em produção. Nunca imprime a senha de teste.
 */
const SENHA_TESTE = 'senha-de-teste-sintetica-000'

async function construirXlsxProtegidoSintetico(): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  const ws = workbook.addWorksheet('Qualquer')
  ws.getCell(1, 1).value = 'conteudo sintetico'
  const buffer = await workbook.xlsx.writeBuffer()
  const protegido = officeCrypto.encrypt(Buffer.from(buffer), { password: SENHA_TESTE })
  return new Uint8Array(protegido)
}

async function construirXlsxNaoProtegido(): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  workbook.addWorksheet('Qualquer')
  const buffer = await workbook.xlsx.writeBuffer()
  return new Uint8Array(buffer)
}

describe('pareceProtegido', () => {
  it('identifica um xlsx cifrado como protegido', async () => {
    const bytes = await construirXlsxProtegidoSintetico()
    expect(pareceProtegido(bytes)).toBe(true)
  })

  it('identifica um xlsx comum como não protegido', async () => {
    const bytes = await construirXlsxNaoProtegido()
    expect(pareceProtegido(bytes)).toBe(false)
  })

  it('nunca lança para bytes arbitrários', () => {
    expect(() => pareceProtegido(new Uint8Array([1, 2, 3]))).not.toThrow()
  })
})

describe('desbloquearComSenha', () => {
  it('desbloqueia corretamente com a senha certa (desbloqueio real via officecrypto-tool)', async () => {
    const bytes = await construirXlsxProtegidoSintetico()
    const resultado = await desbloquearComSenha(bytes, SENHA_TESTE)
    expect(resultado.desbloqueado).toBe(true)
    if (resultado.desbloqueado) {
      expect(resultado.bytes.length).toBeGreaterThan(0)
      const workbook = await carregarWorkbook(resultado.bytes)
      expect(workbook.getWorksheet('Qualquer')).toBeDefined()
    }
  })

  it('falha de forma segura com senha incorreta, sem expor detalhe técnico', async () => {
    const bytes = await construirXlsxProtegidoSintetico()
    const resultado = await desbloquearComSenha(bytes, 'senha-errada-obviamente')
    expect(resultado).toEqual({ desbloqueado: false, motivo: 'senha_incorreta_ou_falha' })
  })

  it('reporta "não protegido" para um arquivo que não está cifrado', async () => {
    const bytes = await construirXlsxNaoProtegido()
    const resultado = await desbloquearComSenha(bytes, 'qualquer-coisa')
    expect(resultado).toEqual({ desbloqueado: false, motivo: 'nao_protegido' })
  })
})
