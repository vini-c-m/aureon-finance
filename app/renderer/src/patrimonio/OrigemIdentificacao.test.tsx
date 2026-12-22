// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { CompetenciasDeclaradas } from './CompetenciasDeclaradas'
import { VinculoTitularidade } from './VinculoTitularidade'
import type { CompetenciaDeclaradaIpc, FonteVinculavelIpc } from '../../../application/ipc-contract'

/**
 * "Fontes e documentos" não atribui à pessoa o que o Aureon identificou (S3). A origem vem do backend (leitura das tabelas de identificação)
 * a tela só a apresenta. Dados inventados.
 */
const mes = (id: string, origem?: 'identificada-pelo-xp' | 'pessoa'): CompetenciaDeclaradaIpc => ({
  documentoFisicoId: id, nomeArquivoOriginal: `Ativos Teste ${id}.xls`, periodo: { ano: 2026, mes: 2 }, versao: 1,
  ...(origem ? { origem } : {}), historico: [{ anterior: null, novo: { ano: 2026, mes: 2 }, alteradoEm: '2026-11-02T22:01:02.001Z' }]
})
const fonte = (id: string, origem: FonteVinculavelIpc['origem'], titular: string | null, titularOrigem?: FonteVinculavelIpc['titularOrigem']): FonteVinculavelIpc => ({
  referenciaDocumentoId: id, origem, rotulo: origem === 'Ativos' ? 'Carteira Ativos' : 'Conta BTG 1', documentos: [{ documentoFisicoId: id, nomeArquivoOriginal: `${id}.xlsx` }], quantidadePosicoes: 10,
  titular, ...(titularOrigem !== undefined ? { titularOrigem } : {}), versao: titular ? 1 : 0
})

describe('Meses declarados — origem', () => {
  it('mês identificado pelo XP não é apresentado como "informado por você"', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = { patrimonio: { competenciasDeclaradas: vi.fn().mockResolvedValue([mes('a', 'identificada-pelo-xp'), mes('b', 'pessoa')]) } }
    render(<CompetenciasDeclaradas />)
    expect(await screen.findByTestId('competencia-declarada-a-origem')).toHaveTextContent('Identificado pelo Aureon pela posição XP do mesmo titular')
    expect(screen.getByTestId('competencia-declarada-b-origem')).toHaveTextContent('Informado por você')
    const nota = screen.getByTestId('competencias-declaradas-nota')
    expect(nota.textContent).not.toMatch(/Mês que você informou para cada documento/)
    expect(nota).toHaveTextContent('Corrija aqui')
  })
  it('contrato sem o campo de origem (leitor antigo): não afirma origem nenhuma', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = { patrimonio: { competenciasDeclaradas: vi.fn().mockResolvedValue([mes('c')]) } }
    render(<CompetenciasDeclaradas />)
    await screen.findByTestId('competencia-declarada-c')
    expect(screen.queryByTestId('competencia-declarada-c-origem')).not.toBeInTheDocument()
  })
})

describe('Titularidade das fontes — origem', () => {
  const montar = (fontes: FonteVinculavelIpc[]) => {
    ;(window as unknown as { aureon: unknown }).aureon = { patrimonio: { titularidadeListar: vi.fn().mockResolvedValue({ fontes, titularesConhecidos: [] }), titularidadeHistorico: vi.fn().mockResolvedValue([]) } }
    render(<VinculoTitularidade />)
  }
  it('cada fonte mostra quem definiu o titular; a nota não diz "é decisão sua" nem "declarado" para o que foi identificado', async () => {
    montar([fonte('x', 'Ativos', 'Titular Um', 'identificado-pelo-xp'), fonte('y', 'BTG', 'Titular Dois', 'identificado-pela-capa'), fonte('z', 'Ativos', 'Titular Tres', 'pessoa')])
    expect(await screen.findByTestId('titularidade-origem-x')).toHaveTextContent('identificado pelo Aureon pela posição XP')
    expect(screen.getByTestId('titularidade-origem-y')).toHaveTextContent('identificado pelo Aureon pela Capa do extrato')
    expect(screen.getByTestId('titularidade-origem-z')).toHaveTextContent('declarado por você')
    const nota = screen.getByTestId('titularidade-nota')
    expect(nota.textContent).not.toMatch(/Todas as fontes têm titular declarado|é decisão sua e fica registrada/)
    expect(nota).toHaveTextContent('Todas as fontes têm titular (2 identificados automaticamente, 1 declarado por você)')
  })
  it('fonte sem titular continua dizendo "sem titular comprovado" (texto que os E2E já fixam)', async () => {
    montar([fonte('w', 'Ativos', null), fonte('v', 'Ativos', 'Titular Um', 'identificado-pelo-xp')])
    expect(await screen.findByTestId('titularidade-nota')).toHaveTextContent('1 fonte está sem titular comprovado')
    expect(screen.queryByTestId('titularidade-origem-w')).not.toBeInTheDocument()
  })
  it('contrato sem origem (leitor antigo): mantém o texto neutro, sem afirmar quem decidiu', async () => {
    montar([fonte('u', 'Ativos', 'Titular Um')])
    await screen.findByTestId('titularidade-fonte-u')
    expect(screen.queryByTestId('titularidade-origem-u')).not.toBeInTheDocument()
    expect(screen.getByTestId('titularidade-nota')).toHaveTextContent('Todas as fontes têm titular')
  })
})
