// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ExtratoSobrepostoIpc } from '../../../application/ipc-contract'
import { comporDecisoes, NIVEL_DA_FONTE, type FontesDecisao } from '../home/useDecisoesPendentes'
import { ExtratosSobrepostos } from './ExtratosSobrepostos'

const extrato = (id: number, motivo: ExtratoSobrepostoIpc['motivo'], linhasRetidas = 1): ExtratoSobrepostoIpc => ({ id, nomeArquivo: `extrato-${id}.xlsx`, motivo, dataInicio: '2026-03-02', dataFim: '2026-03-10', diasDivergentes: ['2026-03-04'], linhasRetidas })
const fontes = (extra: Partial<FontesDecisao>): FontesDecisao => ({
  itens: { necessitaDecisao: 0, prontas: 0, grupos: [] } as unknown as FontesDecisao['itens'],
  santander: { estado: 'ok', grupos: [], filtroAtivo: false, santanderIndeterminado: false },
  itau: { estado: 'ok', grupos: [], semResolucao: [], correspondenciasOcr: [], filtroAtivo: false, itauIndeterminado: false },
  c6: { estado: 'ok', pendentes: [], decisoesAtivas: [] },
  ...extra
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('Extratos sobrepostos', () => {
  it('entra em "Precisa de você" e impede "Tudo certo"', () => {
    const d = comporDecisoes(fontes({ extratosSobrepostos: { estado: 'ok', extratos: [extrato(1, 'dia-divergente', 2), extrato(2, 'sem-dia-compativel', 3)] } }))
    expect(NIVEL_DA_FONTE.extratosSobrepostos).toBe('precisa-de-voce')
    expect(d.total).toBe(2)
    expect(d.decisoes[0]).toMatchObject({ fonte: 'extratosSobrepostos', quantidade: 2 })
    expect(d.decisoes[0]!.detalhe).toContain('5 linhas diferentes')
  })

  it('falha de leitura nunca vira "nenhum extrato"', () => {
    expect(comporDecisoes(fontes({ extratosSobrepostos: { estado: 'erro' } })).incompleto).toBe(true)
    expect(comporDecisoes(fontes({ extratosSobrepostos: 'erro' })).incompleto).toBe(true)
    render(<ExtratosSobrepostos dados={{ estado: 'erro' }} />)
    expect(screen.getByTestId('extratos-sobrepostos-erro')).toBeTruthy()
  })

  it('mostra o motivo e registra a decisão escolhida', async () => {
    const decidir = vi.fn().mockResolvedValue({ aplicado: true })
    vi.stubGlobal('aureon', { documentos: { decidirExtratoSobreposto: decidir } })
    const atualizar = vi.fn()
    render(<ExtratosSobrepostos dados={{ estado: 'ok', extratos: [extrato(7, 'sem-dia-compativel', 2)] }} onAtualizar={atualizar} />)
    expect(screen.getByText('Este extrato cobre o mesmo período, mas nenhum dia confere')).toBeTruthy()
    fireEvent.click(screen.getByTestId('extrato-sobreposto-manter-7'))
    await waitFor(() => expect(atualizar).toHaveBeenCalled())
    expect(decidir).toHaveBeenCalledWith(7, 'manter')
  })

  it('sem linha retida não oferece incluir', () => {
    render(<ExtratosSobrepostos dados={{ estado: 'ok', extratos: [extrato(3, 'dia-divergente', 0)] }} />)
    expect(screen.queryByTestId('extrato-sobreposto-incluir-3')).toBeNull()
    expect(screen.getByTestId('extrato-sobreposto-manter-3')).toBeTruthy()
  })
})
