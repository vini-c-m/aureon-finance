// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CategoriasEditaveis } from './CategoriasEditaveis'

/** Só a apresentação: as regras (somente leitura, em uso, duplicata) são provadas nos testes de integração do backend. */
const PREVIA = { existe: true, destinoExiste: false, classificacoes: 2, regrasImportadas: 0, mapeamentos: 0, regrasAprendidas: 0, receitasManuais: 0 }
function mockar(sobrescritas: Record<string, unknown> = {}, gestao: Record<string, unknown> | null = null) {
  const categorias = {
    listar: vi.fn().mockResolvedValue([
      { categoria: 'Moradia', subcategoria: 'Aluguel', origem: 'padrao', usos: 0 },
      { categoria: 'Pets', subcategoria: 'Banho', origem: 'usuario', usos: 0 },
      { categoria: 'Pets', subcategoria: 'Ração', origem: 'usuario', usos: 2 }
    ]),
    criar: vi.fn().mockResolvedValue({ ok: true }),
    renomear: vi.fn().mockResolvedValue({ ok: true }),
    excluir: vi.fn().mockResolvedValue({ ok: true }),
    ...sobrescritas
  }
  const categoriasGestao = {
    previa: vi.fn().mockResolvedValue(PREVIA),
    renomear: vi.fn().mockResolvedValue({ ok: true, aliasId: 7, ...PREVIA }),
    aliases: vi.fn().mockResolvedValue([]),
    desfazer: vi.fn().mockResolvedValue({ ok: true, aliasId: 8, ...PREVIA }),
    ...(gestao ?? {})
  }
  ;(window as unknown as { aureon: unknown }).aureon = { categorias, ...(gestao === null ? {} : { categoriasGestao }) }
  return { ...categorias, gestao: categoriasGestao }
}
const abrir = async () => {
  render(<CategoriasEditaveis />)
  await userEvent.click(await screen.findByTestId('categorias-expandir'))
  return screen.findAllByTestId('categorias-item')
}
const dentro = (el: HTMLElement, id: string) => within(el).queryByTestId(id)

beforeEach(() => { mockar() })

describe('lista', () => {
  it('agrupa por categoria, começa recolhida e mostra a origem; só oferece excluir para o que é do usuário e não está em uso', async () => {
    render(<CategoriasEditaveis />)
    expect(await screen.findAllByTestId('categorias-grupo')).toHaveLength(2)
    expect(screen.queryAllByTestId('categorias-item')).toHaveLength(0)
    expect(screen.getByTestId('categorias-contagem')).toHaveTextContent('2 categorias, 3 subcategorias')
    await userEvent.click(screen.getByTestId('categorias-expandir'))
    const itens = screen.getAllByTestId('categorias-item')
    expect(itens).toHaveLength(3)
    expect(itens[0]).toHaveTextContent('Moradia › Aluguel')
    expect(itens[0]).toHaveTextContent('Padrão do Aureon')
    const [aluguel, banho, racao] = ['Aluguel', 'Banho', 'Ração'].map((n) => itens.find((i) => i.textContent?.includes(n))!)
    expect(dentro(aluguel!, 'categorias-excluir')).toBeNull()
    expect(dentro(banho!, 'categorias-excluir')).not.toBeNull()
    expect(racao).toHaveTextContent('em uso (2)')
    expect(dentro(racao!, 'categorias-excluir')).toBeNull()
  })

  it('busca filtra sem acento e abre os grupos; sem resultado explica', async () => {
    render(<CategoriasEditaveis />)
    await screen.findAllByTestId('categorias-grupo')
    await userEvent.type(screen.getByTestId('categorias-busca'), 'racao')
    expect(screen.getAllByTestId('categorias-item')).toHaveLength(1)
    expect(screen.getByTestId('categorias-contagem')).toHaveTextContent('1 resultado')
    await userEvent.clear(screen.getByTestId('categorias-busca'))
    await userEvent.type(screen.getByTestId('categorias-busca'), 'zzz')
    expect(screen.getByTestId('categorias-sem-resultado')).toHaveTextContent('Nada encontrado para “zzz”')
  })

  it('sem a ponte ou com falha de leitura, mostra indisponível e não quebra', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = {}
    render(<CategoriasEditaveis />)
    expect(await screen.findByTestId('categorias-indisponivel')).toBeInTheDocument()
  })

  it('O texto diz a regra de cada domínio; trocar de domínio relê a lista', async () => {
    const api = mockar({}, {})
    render(<CategoriasEditaveis />)
    expect(await screen.findByTestId('categorias-orientacao')).toHaveTextContent('Mudar o nome é possível para qualquer categoria desta lista, inclusive as já usadas')
    await userEvent.click(screen.getByTestId('categorias-dominio-patrimonial'))
    await waitFor(() => expect(api.listar).toHaveBeenLastCalledWith('patrimonial'))
    expect(screen.getByTestId('categorias-orientacao')).toHaveTextContent('existe apenas em Despesas e receitas')
    await userEvent.click(await screen.findByTestId('categorias-expandir'))
    expect(screen.getAllByTestId('categorias-renomear')).toHaveLength(1) // em Investimentos só a criada e não usada
    expect(screen.queryByTestId('categorias-renomear-categoria')).toBeNull()
  })
})

describe('criar', () => {
  it('nova categoria pede também a primeira subcategoria e mostra a recusa pronta do backend', async () => {
    const api = mockar({ criar: vi.fn().mockResolvedValue({ ok: false, codigo: 'ja-existe', mensagem: 'Já existe uma categoria com esse nome e essa subcategoria.' }) })
    render(<CategoriasEditaveis />)
    await screen.findAllByTestId('categorias-grupo')
    await userEvent.click(screen.getByTestId('categorias-nova'))
    expect(screen.getByTestId('categorias-nova-categoria')).toHaveFocus()
    expect(screen.getByTestId('categorias-criar')).toBeDisabled()
    await userEvent.type(screen.getByTestId('categorias-nova-categoria'), 'Pets')
    await userEvent.type(screen.getByTestId('categorias-nova-subcategoria'), 'Banho')
    await userEvent.click(screen.getByTestId('categorias-criar'))
    expect(api.criar).toHaveBeenCalledWith({ dominio: 'despesas', categoria: 'Pets', subcategoria: 'Banho' })
    expect(await screen.findByTestId('categorias-erro')).toHaveTextContent('Já existe')
    expect(screen.getByTestId('categorias-nova-categoria')).toHaveValue('Pets') // o que foi digitado continua
  })

  it('nova subcategoria dentro do grupo, com Enter, e confirmação visual', async () => {
    const api = mockar()
    render(<CategoriasEditaveis />)
    const grupo = (await screen.findAllByTestId('categorias-grupo')).find((g) => g.dataset['categoria'] === 'Moradia')!
    await userEvent.click(within(grupo).getByTestId('categorias-nova-sub'))
    await userEvent.type(screen.getByTestId('categorias-nova-sub-nome'), '  Água  {Enter}')
    expect(api.criar).toHaveBeenCalledWith({ dominio: 'despesas', categoria: 'Moradia', subcategoria: 'Água' })
    expect(await screen.findByTestId('categorias-mensagem')).toHaveTextContent('“Água” criada em Moradia.')
  })
})

describe('mudar o nome de uma subcategoria', () => {
  it('criada e não usada: operação direta, sem passo extra', async () => {
    const api = mockar({}, {})
    const itens = await abrir()
    await userEvent.click(dentro(itens.find((i) => i.textContent?.includes('Banho'))!, 'categorias-renomear')!)
    const campo = screen.getByTestId('categorias-editar-subcategoria')
    expect(campo).toHaveFocus()
    await userEvent.clear(campo)
    await userEvent.type(campo, 'Banho e tosa{Enter}')
    expect(api.renomear).toHaveBeenCalledWith({ dominio: 'despesas', de: { categoria: 'Pets', subcategoria: 'Banho' }, para: { categoria: 'Pets', subcategoria: 'Banho e tosa' } })
    await waitFor(() => expect(screen.queryByTestId('categorias-salvar')).toBeNull())
    expect(api.gestao.renomear).not.toHaveBeenCalled()
  })

  it('já usada: mostra o que acompanha e só grava depois de confirmar; mudar o texto desfaz a conferência', async () => {
    const api = mockar({}, {})
    const itens = await abrir()
    await userEvent.click(dentro(itens.find((i) => i.textContent?.includes('Ração'))!, 'categorias-renomear')!)
    const campo = screen.getByTestId('categorias-editar-subcategoria')
    await userEvent.clear(campo)
    await userEvent.type(campo, 'Comida{Enter}')
    expect(await screen.findByTestId('categorias-previa')).toHaveTextContent('2 lançamentos acompanham o novo nome. Valores e totais não mudam')
    expect(api.gestao.renomear).not.toHaveBeenCalled()
    await userEvent.type(campo, 's')
    expect(screen.queryByTestId('categorias-previa')).toBeNull()
    await userEvent.click(screen.getByTestId('categorias-salvar'))
    await userEvent.click(await screen.findByTestId('categorias-aplicar'))
    expect(api.gestao.renomear).toHaveBeenCalledTimes(1)
    expect(api.gestao.renomear).toHaveBeenCalledWith({ de: { categoria: 'Pets', subcategoria: 'Ração' }, para: { categoria: 'Pets', subcategoria: 'Comidas' }, permitirMesclar: false })
    expect(await screen.findByTestId('categorias-mensagem')).toHaveTextContent('2 lançamentos acompanharam')
  })

  it('cancelar (botão ou Esc), salvar sem mudar e mudar só acento: nenhuma gravação', async () => {
    const api = mockar({}, {})
    const itens = await abrir()
    const racao = () => screen.getAllByTestId('categorias-item').find((i) => i.textContent?.includes('Ração'))!
    expect(itens).toHaveLength(3)
    await userEvent.click(dentro(racao(), 'categorias-renomear')!)
    await userEvent.type(screen.getByTestId('categorias-editar-subcategoria'), 'X')
    await userEvent.click(screen.getByTestId('categorias-cancelar'))
    expect(dentro(racao(), 'categorias-renomear')).toHaveFocus() // o foco volta ao lápis
    await userEvent.click(dentro(racao(), 'categorias-renomear')!)
    await userEvent.type(screen.getByTestId('categorias-editar-subcategoria'), 'Y{Enter}')
    await screen.findByTestId('categorias-previa')
    fireEvent.keyDown(screen.getByTestId('categorias-editar-subcategoria'), { key: 'Escape' })
    expect(screen.queryByTestId('categorias-editor-sub')).toBeNull()
    await userEvent.click(dentro(racao(), 'categorias-renomear')!)
    await userEvent.click(screen.getByTestId('categorias-salvar'))
    expect(screen.queryByTestId('categorias-editor-sub')).toBeNull()
    await userEvent.click(dentro(racao(), 'categorias-renomear')!)
    await userEvent.clear(screen.getByTestId('categorias-editar-subcategoria'))
    await userEvent.type(screen.getByTestId('categorias-editar-subcategoria'), 'RACAO{Enter}')
    expect(await screen.findByTestId('categorias-erro')).toHaveTextContent('igual ao atual')
    expect(api.renomear).not.toHaveBeenCalled()
    expect(api.gestao.renomear).not.toHaveBeenCalled()
    expect(api.criar).not.toHaveBeenCalled()
  })

  it('nome que já existe: só junta com a confirmação explícita (a operação que já existia)', async () => {
    const api = mockar({}, { previa: vi.fn().mockResolvedValue({ ...PREVIA, destinoExiste: true }) })
    const itens = await abrir()
    await userEvent.click(dentro(itens.find((i) => i.textContent?.includes('Ração'))!, 'categorias-renomear')!)
    await userEvent.click(screen.getByTestId('categorias-mover'))
    await userEvent.clear(screen.getByTestId('categorias-editar-categoria'))
    await userEvent.type(screen.getByTestId('categorias-editar-categoria'), 'Moradia')
    await userEvent.clear(screen.getByTestId('categorias-editar-subcategoria'))
    await userEvent.type(screen.getByTestId('categorias-editar-subcategoria'), 'Aluguel{Enter}')
    expect(await screen.findByTestId('categorias-aplicar')).toBeDisabled()
    await userEvent.click(screen.getByTestId('categorias-confirmar-juntar'))
    await userEvent.click(screen.getByTestId('categorias-aplicar'))
    expect(api.gestao.renomear).toHaveBeenCalledWith({ de: { categoria: 'Pets', subcategoria: 'Ração' }, para: { categoria: 'Moradia', subcategoria: 'Aluguel' }, permitirMesclar: true })
  })
})

describe('excluir', () => {
  it('pede confirmação; Manter não exclui', async () => {
    const api = mockar()
    const itens = await abrir()
    await userEvent.click(dentro(itens.find((i) => i.textContent?.includes('Banho'))!, 'categorias-excluir')!)
    expect(api.excluir).not.toHaveBeenCalled()
    await userEvent.click(screen.getByTestId('categorias-manter'))
    expect(api.excluir).not.toHaveBeenCalled()
    await userEvent.click(screen.getByTestId('categorias-excluir'))
    await userEvent.click(screen.getByTestId('categorias-excluir-confirmar'))
    expect(api.excluir).toHaveBeenCalledWith({ dominio: 'despesas', categoria: 'Pets', subcategoria: 'Banho' })
  })
})

describe('mudar o nome da categoria inteira', () => {
  it('confere tudo, mostra quantas passam e só grava ao confirmar', async () => {
    const api = mockar({}, {})
    render(<CategoriasEditaveis />)
    const pets = (await screen.findAllByTestId('categorias-grupo')).find((g) => g.dataset['categoria'] === 'Pets')!
    await userEvent.click(within(pets).getByTestId('categorias-renomear-categoria'))
    await userEvent.clear(screen.getByTestId('categorias-editar-categoria-inteira'))
    await userEvent.type(screen.getByTestId('categorias-editar-categoria-inteira'), 'Animais{Enter}')
    expect(await screen.findByTestId('categorias-previa')).toHaveTextContent('2 subcategorias passam para “Animais”')
    expect(api.renomear).not.toHaveBeenCalled()
    expect(api.gestao.renomear).not.toHaveBeenCalled()
    await userEvent.click(screen.getByTestId('categorias-aplicar'))
    await waitFor(() => expect(api.gestao.renomear).toHaveBeenCalledTimes(1))
    expect(api.renomear).toHaveBeenCalledTimes(1)
    expect(await screen.findByTestId('categorias-mensagem')).toHaveTextContent('Categoria renomeada para “Animais”')
  })

  it('para no meio: informa o que mudou e oferece continuar ou voltar', async () => {
    const api = mockar({}, { renomear: vi.fn().mockResolvedValue({ ok: false, codigo: 'erro', mensagem: 'Há uma importação em andamento.' }) })
    render(<CategoriasEditaveis />)
    const pets = (await screen.findAllByTestId('categorias-grupo')).find((g) => g.dataset['categoria'] === 'Pets')!
    await userEvent.click(within(pets).getByTestId('categorias-renomear-categoria'))
    await userEvent.clear(screen.getByTestId('categorias-editar-categoria-inteira'))
    await userEvent.type(screen.getByTestId('categorias-editar-categoria-inteira'), 'Animais{Enter}')
    await userEvent.click(await screen.findByTestId('categorias-aplicar'))
    const aviso = await screen.findByTestId('categorias-parcial')
    expect(aviso).toHaveTextContent('1 subcategoria já está em “Animais” (Banho) e 1 continua em “Pets” (Ração). Nenhum valor mudou. Há uma importação em andamento.')
    expect(screen.getByTestId('configuracoes-categorias')).toHaveAttribute('data-navegacao-rapida-bloqueada', 'true')
    await userEvent.click(screen.getByTestId('categorias-parcial-voltar'))
    expect(api.renomear).toHaveBeenLastCalledWith({ dominio: 'despesas', de: { categoria: 'Animais', subcategoria: 'Banho' }, para: { categoria: 'Pets', subcategoria: 'Banho' } })
    await waitFor(() => expect(screen.queryByTestId('categorias-parcial')).toBeNull())
  })
})

it('histórico: desfazer usa a operação existente', async () => {
  const api = mockar({}, { aliases: vi.fn().mockResolvedValue([{ id: 3, de: { categoria: 'A', subcategoria: 'B' }, para: { categoria: 'Pets', subcategoria: 'Ração' }, estado: 'ativa', criadoEm: 'x' }]) })
  render(<CategoriasEditaveis />)
  expect(await screen.findByTestId('categorias-historico')).toHaveTextContent('Mudanças de nome feitas (1)')
  fireEvent.click(screen.getByTestId('gestao-alias-3-desfazer'))
  await waitFor(() => expect(api.gestao.desfazer).toHaveBeenCalledWith(3))
})

it('marca a edição em andamento (Ctrl+K) e libera ao cancelar; painel vazio não bloqueia', async () => {
  render(<CategoriasEditaveis />)
  await screen.findAllByTestId('categorias-grupo')
  const secao = screen.getByTestId('configuracoes-categorias')
  await userEvent.click(screen.getByTestId('categorias-nova'))
  expect(secao).toHaveAttribute('data-navegacao-rapida-bloqueada', 'false')
  await userEvent.type(screen.getByTestId('categorias-nova-categoria'), 'R')
  expect(secao).toHaveAttribute('data-navegacao-rapida-bloqueada', 'true')
  await userEvent.clear(screen.getByTestId('categorias-nova-categoria'))
  expect(secao).toHaveAttribute('data-navegacao-rapida-bloqueada', 'false')
})
