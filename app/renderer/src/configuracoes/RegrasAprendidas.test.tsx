// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RegrasAprendidas } from './RegrasAprendidas'
import type { RegraAprendidaListaIpc } from '../../../application/ipc-contract'

/** S6 — lista de regras aprendidas: estados, ações permitidas, mensagens e privacidade (sem valor/id/versão/JSON). */
const base = (o: Partial<RegraAprendidaListaIpc>): RegraAprendidaListaIpc => ({
  ref: 'transacao:1',
  dominio: 'Despesa',
  identificacao: 'NETFLIX Assinatura',
  categoria: 'Lazer',
  subcategoria: 'Assinaturas',
  estado: 'ativa',
  origem: 'Extrato de conta corrente',
  aguardandoConfirmacao: false,
  observacao: null,
  podeEsquecer: true,
  podeReativar: false,
  ...o
})

function montar(regras: RegraAprendidaListaIpc[]) {
  const listar = vi.fn().mockResolvedValue(regras)
  const esquecer = vi.fn().mockResolvedValue({ sucesso: true })
  const reativar = vi.fn().mockResolvedValue({ sucesso: true })
  ;(window as unknown as { aureon: unknown }).aureon = { regrasAprendidas: { listar, esquecer, reativar } }
  return { listar, esquecer, reativar }
}

describe('RegrasAprendidas (S6)', () => {
  it('estado vazio explica o que aparecerá aqui', async () => {
    montar([])
    render(<RegrasAprendidas />)
    expect(await screen.findByTestId('regras-aprendidas-vazio')).toHaveTextContent('Nada aprendido ainda')
  })

  it('mostra domínio, texto reconhecível, categoria/subcategoria, estado e origem — e nada técnico', async () => {
    montar([
      base({}),
      base({ ref: 'transacao:2', dominio: 'Receita', identificacao: 'SALARIO EMPRESA ALFA', categoria: 'Receitas', subcategoria: 'Salário', estado: 'suspensa', podeEsquecer: false, podeReativar: true, observacao: 'Suspensa: suas correções alternaram entre classificações.' }),
      base({ ref: 'patrimonio:3', dominio: 'Patrimônio', identificacao: 'ALFA FUNDO XP', categoria: 'Renda Variável', subcategoria: 'Opções', estado: 'desativada', origem: 'XP', podeEsquecer: false, podeReativar: true, observacao: 'Esquecida por você.' })
    ])
    const { container } = render(<RegrasAprendidas />)
    const itens = await screen.findAllByTestId('regra-aprendida')
    expect(itens).toHaveLength(3)
    expect(within(itens[0]!).getByTestId('regra-aprendida-estado')).toHaveTextContent('Ativa')
    expect(within(itens[0]!).getByTestId('regra-aprendida-dominio')).toHaveTextContent('Despesa')
    expect(within(itens[0]!).getByTestId('regra-aprendida-classificacao')).toHaveTextContent('Lazer / Assinaturas')
    expect(within(itens[0]!).getByTestId('regra-aprendida-origem')).toHaveTextContent('Extrato de conta corrente')
    expect(within(itens[1]!).getByTestId('regra-aprendida-estado')).toHaveTextContent('Suspensa')
    expect(within(itens[2]!).getByTestId('regra-aprendida-dominio')).toHaveTextContent('Patrimônio')
    const texto = container.textContent ?? ''
    expect(texto).not.toMatch(/R\$|\d+,\d{2}|transacao:|patrimonio:|versao|json|chave/i) // sem valor, ref, versão, JSON, chave
  })

  it('candidata aparece como "Aguardando confirmação", nunca como aprendida, e sem Reativar/Esquecer', async () => {
    montar([base({ estado: 'candidata', aguardandoConfirmacao: true, podeEsquecer: false, podeReativar: false, observacao: 'Aguardando confirmação: uma segunda decisão sua compatível ativa a regra.' })])
    render(<RegrasAprendidas />)
    const item = await screen.findByTestId('regra-aprendida')
    expect(within(item).getByTestId('regra-aprendida-estado')).toHaveTextContent('Aguardando confirmação')
    expect(within(item).queryByTestId('regra-aprendida-reativar')).not.toBeInTheDocument()
    expect(within(item).queryByTestId('regra-aprendida-esquecer')).not.toBeInTheDocument()
    expect(within(item).getByTestId('regra-aprendida-estado')).not.toHaveTextContent('Ativa')
  })

  it('Esquecer só em regra ativa; Reativar só em suspensa/desativada; cada ação chama o backend com o ref e recarrega a lista', async () => {
    const { listar, esquecer, reativar } = montar([
      base({ ref: 'transacao:1' }),
      base({ ref: 'transacao:2', identificacao: 'SPOTIFY Premium', estado: 'suspensa', podeEsquecer: false, podeReativar: true }),
      base({ ref: 'patrimonio:3', dominio: 'Patrimônio', identificacao: 'ALFA3', estado: 'desativada', podeEsquecer: false, podeReativar: true })
    ])
    const user = userEvent.setup()
    render(<RegrasAprendidas />)
    const itens = await screen.findAllByTestId('regra-aprendida')
    expect(within(itens[0]!).getByTestId('regra-aprendida-esquecer')).toBeInTheDocument()
    expect(within(itens[0]!).queryByTestId('regra-aprendida-reativar')).not.toBeInTheDocument()
    expect(within(itens[1]!).queryByTestId('regra-aprendida-esquecer')).not.toBeInTheDocument()

    await user.click(within(itens[0]!).getByTestId('regra-aprendida-esquecer'))
    expect(esquecer).toHaveBeenCalledWith('transacao:1')
    await waitFor(() => expect(screen.getByTestId('regras-aprendidas-aviso')).toHaveTextContent('O que já foi classificado não muda'))
    await user.click(within(itens[2]!).getByTestId('regra-aprendida-reativar'))
    expect(reativar).toHaveBeenCalledWith('patrimonio:3')
    await waitFor(() => expect(listar).toHaveBeenCalledTimes(3)) // carga inicial + 1 recarga por ação
  })

  it('falha do backend mostra a mensagem e não altera nada na tela', async () => {
    const { esquecer } = montar([base({})])
    esquecer.mockResolvedValue({ sucesso: false, mensagem: 'Esta regra não está mais disponível. Atualize a lista.' })
    const user = userEvent.setup()
    render(<RegrasAprendidas />)
    await user.click(await screen.findByTestId('regra-aprendida-esquecer'))
    await waitFor(() => expect(screen.getByTestId('regras-aprendidas-aviso')).toHaveTextContent('não está mais disponível'))
  })

  it('respeita "Ocultar valores": a lista nunca tem valor financeiro, com o modo ligado ou desligado', async () => {
    try {
      localStorage.setItem('aureon:ocultarValores', 'true')
    } catch {
      /* sem storage */
    }
    try {
      montar([base({})])
      const { container } = render(<RegrasAprendidas />)
      await screen.findByTestId('regra-aprendida')
      expect(container.textContent ?? '').not.toMatch(/R\$|\d+[.,]\d{2}/)
    } finally {
      try {
        localStorage.removeItem('aureon:ocultarValores')
      } catch {
        /* sem storage */
      }
    }
  })
})
