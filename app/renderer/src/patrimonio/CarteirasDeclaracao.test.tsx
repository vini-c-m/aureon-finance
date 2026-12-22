// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Carteiras } from './Carteiras'
import { DeclaracaoAtivo } from './DeclaracaoAtivo'
import { VerDetalhes } from './VerDetalhes'
import type { ListagemCarteirasIpc, ResultadoCarteiraIpc } from '../../../application/ipc-contract'

const LISTA: ListagemCarteirasIpc = {
  carteiras: [
    { chave: 'c1', nome: 'Longo prazo', quantidadeAtivos: 2 },
    { chave: 'c2', nome: 'Reserva', quantidadeAtivos: 0 }
  ],
  declaracoes: []
}
const ok: ResultadoCarteiraIpc = { ok: true }
const instalar = (api: Record<string, unknown>) => {
  ;(window as unknown as { aureon: unknown }).aureon = { carteiras: api }
}

describe('Carteiras — cadastro do usuário', () => {
  it('estado vazio explícito e nota de que carteira não é Titular', () => {
    render(<Carteiras lista={{ carteiras: [], declaracoes: [] }} erro={false} onAlterado={async () => {}} />)
    expect(screen.getByTestId('carteiras-vazio')).toBeInTheDocument()
    expect(screen.getByTestId('carteiras-nota')).toHaveTextContent('Não são o titular do documento')
  })

  it('falha de leitura nunca vira "nenhuma carteira"', () => {
    render(<Carteiras lista={null} erro={true} onAlterado={async () => {}} />)
    expect(screen.getByTestId('carteiras-erro')).toBeInTheDocument()
    expect(screen.queryByTestId('carteiras-vazio')).toBeNull()
  })

  it('cria, relê e mostra a mensagem pronta do backend em caso de recusa', async () => {
    const criar = vi.fn().mockResolvedValueOnce(ok).mockResolvedValueOnce({ ok: false, codigo: 'ja-existe', mensagem: 'Já existe uma carteira com esse nome.' })
    const onAlterado = vi.fn(async () => {})
    instalar({ criar })
    render(<Carteiras lista={LISTA} erro={false} onAlterado={onAlterado} />)
    await userEvent.type(screen.getByTestId('carteiras-novo-nome'), 'Aposentadoria')
    await userEvent.click(screen.getByTestId('carteiras-criar'))
    await waitFor(() => expect(onAlterado).toHaveBeenCalledTimes(1))
    expect(criar).toHaveBeenCalledWith({ nome: 'Aposentadoria' })
    expect(screen.getByTestId('carteiras-novo-nome')).toHaveValue('')
    await userEvent.type(screen.getByTestId('carteiras-novo-nome'), 'Reserva')
    await userEvent.click(screen.getByTestId('carteiras-criar'))
    expect(await screen.findByTestId('carteiras-aviso')).toHaveTextContent('Já existe uma carteira com esse nome.')
    expect(screen.getByTestId('carteiras-novo-nome')).toHaveValue('Reserva') // não descarta o que foi digitado
  })

  it('renomeia e exige confirmação para excluir', async () => {
    const renomear = vi.fn().mockResolvedValue(ok)
    const excluir = vi.fn().mockResolvedValue(ok)
    instalar({ renomear, excluir })
    render(<Carteiras lista={LISTA} erro={false} onAlterado={async () => {}} />)
    await userEvent.click(screen.getByTestId('carteira-c1-renomear'))
    const campo = screen.getByTestId('carteira-c1-nome-campo')
    await userEvent.clear(campo)
    await userEvent.type(campo, 'Longo prazo 2')
    await userEvent.click(screen.getByTestId('carteira-c1-salvar'))
    await waitFor(() => expect(renomear).toHaveBeenCalledWith({ chave: 'c1', nome: 'Longo prazo 2' }))

    await userEvent.click(screen.getByTestId('carteira-c2-excluir'))
    expect(excluir).not.toHaveBeenCalled()
    await userEvent.click(screen.getByTestId('carteira-c2-confirmar-exclusao'))
    await waitFor(() => expect(excluir).toHaveBeenCalledWith({ chave: 'c2' }))
  })

  it('exclusão recusada (carteira em uso) mostra a mensagem do backend', async () => {
    instalar({ excluir: vi.fn().mockResolvedValue({ ok: false, codigo: 'em-uso', mensagem: 'Há ativos atribuídos a esta carteira.' }) })
    render(<Carteiras lista={LISTA} erro={false} onAlterado={async () => {}} />)
    await userEvent.click(screen.getByTestId('carteira-c1-excluir'))
    await userEvent.click(screen.getByTestId('carteira-c1-confirmar-exclusao'))
    expect(await screen.findByTestId('carteiras-aviso')).toHaveTextContent('Há ativos atribuídos')
  })
})

describe('DeclaracaoAtivo — carteira e participação declaradas', () => {
  it('sem declaração: "Sem carteira" e nenhum percentual inventado', () => {
    render(<DeclaracaoAtivo chaveAtivo="PETR4" rotulo="PETR4" carteiras={LISTA} declaracao={null} onSalvo={async () => {}} />)
    expect(screen.getByTestId('declaracao-PETR4-resumo')).toHaveTextContent('Sem carteira')
    expect(screen.getByTestId('declaracao-PETR4-resumo')).not.toHaveTextContent('Participação')
  })

  it('mostra a participação como DECLARADA, em vírgula decimal', () => {
    render(
      <DeclaracaoAtivo
        chaveAtivo="PETR4"
        rotulo="PETR4"
        carteiras={LISTA}
        declaracao={{ chaveAtivo: 'PETR4', carteiraChave: 'c1', participacaoPercentual: 12.5 }}
        onSalvo={async () => {}}
      />
    )
    expect(screen.getByTestId('declaracao-PETR4-resumo')).toHaveTextContent('Carteira: Longo prazo · Participação declarada: 12,50%')
  })

  it('salva carteira e percentual digitado como texto (o backend valida); erro vem pronto', async () => {
    const declararAtivo = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, codigo: 'invalido', mensagem: 'O percentual deve estar entre 0 e 100.' })
      .mockResolvedValueOnce(ok)
    instalar({ declararAtivo })
    const onSalvo = vi.fn(async () => {})
    render(<DeclaracaoAtivo chaveAtivo="PETR4" rotulo="PETR4" carteiras={LISTA} declaracao={null} onSalvo={onSalvo} />)
    await userEvent.click(screen.getByTestId('declaracao-PETR4-editar'))
    await userEvent.selectOptions(screen.getByTestId('declaracao-PETR4-carteira'), 'c2')
    await userEvent.type(screen.getByTestId('declaracao-PETR4-participacao'), '150')
    await userEvent.click(screen.getByTestId('declaracao-PETR4-salvar'))
    expect(await screen.findByTestId('declaracao-PETR4-erro')).toHaveTextContent('entre 0 e 100')
    expect(declararAtivo).toHaveBeenLastCalledWith({ chaveAtivo: 'PETR4', carteiraChave: 'c2', participacao: '150' })
    await userEvent.clear(screen.getByTestId('declaracao-PETR4-participacao'))
    await userEvent.type(screen.getByTestId('declaracao-PETR4-participacao'), '15')
    await userEvent.click(screen.getByTestId('declaracao-PETR4-salvar'))
    await waitFor(() => expect(screen.queryByTestId('declaracao-PETR4-salvar')).toBeNull())
    expect(declararAtivo).toHaveBeenLastCalledWith({ chaveAtivo: 'PETR4', carteiraChave: 'c2', participacao: '15' })
    expect(onSalvo).toHaveBeenCalledTimes(2)
  })

  it('campos vazios enviam null (limpar a declaração)', async () => {
    const declararAtivo = vi.fn().mockResolvedValue(ok)
    instalar({ declararAtivo })
    render(
      <DeclaracaoAtivo
        chaveAtivo="X"
        rotulo="X"
        carteiras={LISTA}
        declaracao={{ chaveAtivo: 'X', carteiraChave: 'c1', participacaoPercentual: 5 }}
        onSalvo={async () => {}}
      />
    )
    await userEvent.click(screen.getByTestId('declaracao-X-editar'))
    await userEvent.selectOptions(screen.getByTestId('declaracao-X-carteira'), '')
    await userEvent.clear(screen.getByTestId('declaracao-X-participacao'))
    await userEvent.click(screen.getByTestId('declaracao-X-salvar'))
    await waitFor(() => expect(declararAtivo).toHaveBeenCalledWith({ chaveAtivo: 'X', carteiraChave: null, participacao: null }))
  })
})

describe('VerDetalhes', () => {
  it('começa recolhido, alterna com aria-expanded e só monta o conteúdo quando aberto', async () => {
    render(
      <VerDetalhes testId="vd">
        <p>conteúdo</p>
      </VerDetalhes>
    )
    const botao = screen.getByRole('button', { name: 'Ver detalhes' })
    expect(botao).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('conteúdo')).toBeNull()
    await userEvent.click(botao)
    expect(screen.getByRole('button', { name: 'Ocultar detalhes' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('conteúdo')).toBeVisible()
  })
})

describe('chaveAtivoDeclarado — a declaração não mistura posições distintas', () => {
  const base = { codigoAtivo: 'PETR4', ativo: 'PETROBRAS PN', titular: null as string | null }
  it('o mesmo código em fontes diferentes ou em titulares diferentes gera chaves diferentes', async () => {
    const { chaveAtivoDeclarado } = await import('./useCarteiras')
    const chaves = new Set([
      chaveAtivoDeclarado({ ...base, fonte: 'BTG' }),
      chaveAtivoDeclarado({ ...base, fonte: 'XP' }),
      chaveAtivoDeclarado({ ...base, fonte: 'XP', titular: 'Ana' }),
      chaveAtivoDeclarado({ ...base, fonte: 'XP', titular: 'Beto' }),
      chaveAtivoDeclarado({ ...base, fonte: 'Ativos' })
    ])
    expect(chaves.size).toBe(5)
  })
  it('sem código usa o nome; ausência de fonte/titular vira marcador explícito, nunca preenchimento por suposição', async () => {
    const { chaveAtivoDeclarado } = await import('./useCarteiras')
    expect(chaveAtivoDeclarado({ codigoAtivo: null, ativo: 'FUNDO X', titular: null, fonte: 'BTG' })).toBe('BTG|sem-titular|FUNDO X')
    expect(chaveAtivoDeclarado({ codigoAtivo: 'A', ativo: 'A', titular: null })).toBe('sem-fonte|sem-titular|A')
  })
})
