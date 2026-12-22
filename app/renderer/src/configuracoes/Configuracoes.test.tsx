// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Configuracoes } from './Configuracoes'
import { AjudaConceitos } from '../AjudaConceitos'

/** Seis seções em abas; nenhum componente anterior some; a manutenção avançada segue recolhida. */
function api(real: Record<string, unknown> = {}) {
  // Qualquer leitura não informada fica pendente: só interessa a estrutura das seções.
  const falha = (): unknown => new Proxy(() => new Promise(() => {}), { get: (_t, k) => (k === 'then' ? undefined : falha()) })
  ;(window as unknown as { aureon: unknown }).aureon = new Proxy(real, { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : falha()) })
}
const abas = () => screen.getAllByRole('tab').map((a) => a.querySelector('.config-aba__nome')?.textContent)

describe('Configuracoes — seções', () => {
  it('seis seções, nesta ordem; abre em Categorias', () => {
    api()
    render(<Configuracoes />)
    expect(abas()).toEqual(['Categorias', 'Senhas', 'Segurança e PIN', 'Backup', 'Regras', 'Geral'])
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Categorias')
    expect(screen.getByTestId('configuracoes-categorias')).toBeInTheDocument()
  })

  it('todas as funcionalidades anteriores continuam, cada uma na sua seção', async () => {
    api()
    render(<Configuracoes />)
    const partes: Array<[string, string[]]> = [
      ['senhas', ['configuracoes-credenciais-documento']],
      ['seguranca', ['configuracoes-pin']],
      ['backup', ['configuracoes-backup']],
      ['regras', ['configuracoes-regras-aprendidas', 'reavaliar-classificacoes']],
      ['geral', ['configuracoes-manutencao-avancada']]
    ]
    for (const [id, testIds] of partes) {
      await userEvent.click(screen.getByTestId(`config-aba-${id}`))
      for (const t of testIds) expect(within(screen.getByTestId(`config-grupo-${id}`)).getByTestId(t), t).toBeInTheDocument()
    }
    expect((screen.getByTestId('configuracoes-manutencao-avancada') as HTMLDetailsElement).open).toBe(false)
    expect(screen.getByTestId('configuracoes-categorias')).not.toBeVisible() // continua montada, escondida: nada do que foi digitado se perde
  })

  it('o atalho abre a seção pedida, e pedir a mesma de novo volta a abri-la', async () => {
    api()
    const { rerender } = render(<Configuracoes pedido={{ secaoConfiguracoes: 'senhas' }} />)
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Senhas')
    await userEvent.click(screen.getByTestId('config-aba-backup'))
    rerender(<Configuracoes pedido={{ secaoConfiguracoes: 'senhas' }} />)
    expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Senhas')
  })

  it('o que foi digitado numa seção continua ao trocar de seção e voltar', async () => {
    api()
    render(<Configuracoes pedido={{ secaoConfiguracoes: 'backup' }} />)
    fireEvent.change(screen.getByTestId('backup-senha'), { target: { value: 'rascunho' } })
    await userEvent.click(screen.getByTestId('config-aba-categorias'))
    expect(screen.getByTestId('configuracoes-backup')).toHaveAttribute('data-navegacao-rapida-bloqueada', 'true')
    await userEvent.click(screen.getByTestId('config-aba-backup'))
    expect(screen.getByTestId('backup-senha')).toHaveValue('rascunho')
  })

  it('teclado: setas, Home e End percorrem as abas', () => {
    api()
    render(<Configuracoes />)
    screen.getByTestId('config-aba-categorias').focus()
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect(screen.getByTestId('config-aba-senhas')).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'End' })
    expect(screen.getByTestId('config-aba-geral')).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect(screen.getByTestId('config-aba-categorias')).toHaveFocus()
  })

  it('o estado de cada aba vem de leitura real; o que não foi lido não vira número', async () => {
    api()
    const { unmount } = render(<Configuracoes />)
    expect(screen.getByTestId('config-aba-senhas')).not.toHaveTextContent(/\d/)
    expect(screen.getByTestId('config-aba-seguranca')).toHaveTextContent('PIN de acesso')
    unmount()
    api({
      privacidade: { estado: async () => ({ pinAtivo: false, bloqueado: false, esperaMs: 0, indisponivel: false }) },
      backup: { estado: async () => ({ ultimoBackupEm: null, lembrete: 'nunca', ocupado: false }) },
      credenciaisDocumento: { listar: async () => ({ estado: 'ok', credenciais: [{ slot: 'c6Extrato', rotulo: 'a', estado: 'cadastrada' }, { slot: 'c6Fatura', rotulo: 'b', estado: 'ausente' }, { slot: 'itauFatura', rotulo: 'c', estado: 'ausente' }] }) }
    })
    render(<Configuracoes />)
    await waitFor(() => expect(screen.getByTestId('config-aba-senhas')).toHaveTextContent('1 de 3 cadastradas'))
    await waitFor(() => expect(screen.getByTestId('config-aba-seguranca')).toHaveTextContent('PIN desativado'))
    await waitFor(() => expect(screen.getByTestId('config-aba-backup')).toHaveTextContent('Nenhum ainda'))
  })
})

describe('AjudaConceitos', () => {
  it('explica movimentação, entrada e saída, despesa e investimento — e que aporte não é despesa', () => {
    render(<AjudaConceitos />)
    const ajuda = screen.getByTestId('ajuda-conceitos')
    for (const termo of ['Movimentação', 'Entrada e saída', 'Despesa', 'Investimento']) expect(ajuda).toHaveTextContent(termo)
    expect(ajuda).toHaveTextContent('não é despesa')
  })
})
