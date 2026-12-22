import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AliasCategoriaIpc, CategoriaEditavelIpc, ParCategoriaIpc } from '../../../../application/ipc-contract'
import { agrupar, caminhoDaRenomeacao, filtrar, textoDoResumo } from './modelo'
import { aplicarCategoria, confirmarCategoria, conferirCategoria, continuarCategoria, textoDoAndamento, voltarCategoria, type ApiCategorias } from './renomear-categoria'

/** Processo principal simulado com as MESMAS recusas dos contratos existentes (as regras reais são provadas nos testes de integração). */
let lista: CategoriaEditavelIpc[]
let aliases: AliasCategoriaIpc[]
let gravacoes: string[]
let falharEm: { sub: string; modo: 'recusa' | 'queda' | 'grava-e-queda' } | null
const igual = (c: ParCategoriaIpc, p: ParCategoriaIpc) => c.categoria === p.categoria && c.subcategoria === p.subcategoria
const achar = (p: ParCategoriaIpc) => lista.find((c) => igual(c, p))
const item = (categoria: string, subcategoria: string, origem: CategoriaEditavelIpc['origem'] = 'padrao', usos = 0): CategoriaEditavelIpc => ({ categoria, subcategoria, origem, usos })

const api = {
  categorias: {
    listar: vi.fn(async () => lista.map((c) => ({ ...c }))),
    criar: vi.fn(),
    excluir: vi.fn(),
    renomear: vi.fn(async ({ de, para }: { de: ParCategoriaIpc; para: ParCategoriaIpc }) => {
      const c = achar(de)
      if (!c || c.origem !== 'usuario') return { ok: false as const, codigo: 'somente-leitura' as const, mensagem: 'não pode' }
      if (c.usos > 0) return { ok: false as const, codigo: 'em-uso' as const, mensagem: 'em uso' }
      if (achar(para)) return { ok: false as const, codigo: 'ja-existe' as const, mensagem: 'já existe' }
      Object.assign(c, para)
      gravacoes.push(`direta ${de.categoria}>${para.categoria} ${para.subcategoria}`)
      return { ok: true as const }
    })
  },
  categoriasGestao: {
    previa: vi.fn(async ({ de, para }: { de: ParCategoriaIpc; para: ParCategoriaIpc }) => ({ existe: !!achar(de), destinoExiste: !!achar(para), classificacoes: achar(de)?.usos ?? 0, regrasImportadas: 0, mapeamentos: 0, regrasAprendidas: 0, receitasManuais: 0 })),
    renomear: vi.fn(async ({ de, para, permitirMesclar }: { de: ParCategoriaIpc; para: ParCategoriaIpc; permitirMesclar: boolean }) => {
      if (falharEm?.sub === de.subcategoria && falharEm.modo === 'recusa') return { ok: false as const, codigo: 'erro' as const, mensagem: 'Há uma importação em andamento.' }
      if (falharEm?.sub === de.subcategoria && falharEm.modo === 'queda') throw new Error('caiu')
      const c = achar(de)
      if (!c) return { ok: false as const, codigo: 'nao-existe' as const, mensagem: 'não existe' }
      if (achar(para) && !permitirMesclar) return { ok: false as const, codigo: 'ja-existe' as const, mensagem: 'já existe' }
      Object.assign(c, para)
      const id = aliases.length + 1
      aliases.push({ id, de: { ...de }, para: { ...para }, estado: 'ativa', criadoEm: 'x' })
      gravacoes.push(`gestao ${de.categoria}>${para.categoria} ${para.subcategoria}`)
      if (falharEm?.sub === de.subcategoria && falharEm.modo === 'grava-e-queda') throw new Error('resposta perdida')
      return { ok: true as const, aliasId: id, existe: true, destinoExiste: false, classificacoes: c.usos, regrasImportadas: 0, mapeamentos: 0, regrasAprendidas: 0, receitasManuais: 0 }
    }),
    aliases: vi.fn(async () => aliases.map((a) => ({ ...a }))),
    desfazer: vi.fn(async (id: number) => {
      const a = aliases.find((x) => x.id === id && x.estado === 'ativa')
      const c = a && achar(a.para)
      if (!a || !c) return { ok: false as const, codigo: 'nao-existe' as const, mensagem: 'não existe' }
      a.estado = 'desfeita'
      Object.assign(c, a.de)
      gravacoes.push(`desfazer ${a.para.subcategoria}`)
      return { ok: true as const, aliasId: 99, existe: true, destinoExiste: false, classificacoes: 0, regrasImportadas: 0, mapeamentos: 0, regrasAprendidas: 0, receitasManuais: 0 }
    })
  }
}
const a = api as unknown as ApiCategorias
const pares = () => lista.map((c) => `${c.categoria}>${c.subcategoria}`).sort()

beforeEach(() => {
  vi.clearAllMocks()
  lista = [item('Lazer', 'Cinema', 'padrao', 5), item('Lazer', 'Pesca', 'usuario', 0), item('Lazer', 'Viagem', 'referencia', 12), item('Moradia', 'Aluguel', 'padrao', 3)]
  aliases = []
  gravacoes = []
  falharEm = null
})
const plano = async (para = 'Tempo livre') => {
  const r = await conferirCategoria(a, 'despesas', 'Lazer', para)
  if (!r.ok) throw new Error(r.mensagem)
  return r.plano
}

describe('conferência antes de gravar', () => {
  it('confere TODAS as subcategorias, soma o que acompanha e não grava nada', async () => {
    const p = await plano()
    expect(p.passos.map((x) => [x.item.subcategoria, x.caminho])).toEqual([['Cinema', 'gestao'], ['Pesca', 'direta'], ['Viagem', 'gestao']])
    expect(p.resumo).toEqual({ lancamentos: 17, outros: 0 })
    expect(api.categoriasGestao.previa).toHaveBeenCalledTimes(2)
    expect(gravacoes).toEqual([])
  })
  it('nome vazio, igual, igual sem acento/maiúscula, de outra categoria: recusa sem gravar', async () => {
    for (const nome of ['', '   ', 'Lazer', 'LAZER', 'lázer', 'Moradia', 'moradia', ' MORADÍA ']) expect((await conferirCategoria(a, 'despesas', 'Lazer', nome)).ok, nome).toBe(false)
    expect(gravacoes).toEqual([])
  })
  it('uma subcategoria que colide recusa TUDO', async () => {
    api.categoriasGestao.previa.mockResolvedValueOnce({ existe: true, destinoExiste: false, classificacoes: 1, regrasImportadas: 0, mapeamentos: 0, regrasAprendidas: 0, receitasManuais: 0 })
    api.categoriasGestao.previa.mockResolvedValueOnce({ existe: true, destinoExiste: true, classificacoes: 1, regrasImportadas: 0, mapeamentos: 0, regrasAprendidas: 0, receitasManuais: 0 })
    const r = await conferirCategoria(a, 'despesas', 'Lazer', 'Tempo livre')
    expect(r).toMatchObject({ ok: false, mensagem: expect.stringContaining('Já existe “Tempo livre › Viagem”') })
    expect(gravacoes).toEqual([])
  })
  it('nome recusado pelo processo principal, categoria que sumiu ou leitura que falhou: nada é gravado', async () => {
    api.categoriasGestao.previa.mockRejectedValueOnce(new Error('invalido'))
    expect((await conferirCategoria(a, 'despesas', 'Lazer', 'x'.repeat(61)))).toMatchObject({ ok: false, mensagem: expect.stringContaining('longo demais') })
    expect((await conferirCategoria(a, 'despesas', 'Outra', 'Nova')).ok).toBe(false)
    api.categorias.listar.mockRejectedValueOnce(new Error('ocupado'))
    expect((await conferirCategoria(a, 'despesas', 'Lazer', 'Nova')).ok).toBe(false)
    expect(gravacoes).toEqual([])
  })
  it('Investimentos: só quando TODAS foram criadas pela pessoa e não usadas', async () => {
    expect((await conferirCategoria(a, 'patrimonial', 'Lazer', 'Nova')).ok).toBe(false)
    lista = [item('Minha', 'A', 'usuario'), item('Minha', 'B', 'usuario')]
    const r = await conferirCategoria(a, 'patrimonial', 'Minha', 'Nova')
    expect(r.ok && r.plano.passos.every((p) => p.caminho === 'direta')).toBe(true)
    expect(api.categoriasGestao.previa).not.toHaveBeenCalled()
  })
})

describe('aplicação', () => {
  it('muda todas, nunca junta categorias e devolve o que fez', async () => {
    const r = await confirmarCategoria(a, await plano())
    expect(r.estado).toBe('completa')
    expect(pares()).toEqual(['Moradia>Aluguel', 'Tempo livre>Cinema', 'Tempo livre>Pesca', 'Tempo livre>Viagem'])
    for (const [arg] of api.categoriasGestao.renomear.mock.calls) expect(arg.permitirMesclar).toBe(false)
  })
  it('a lista mudou entre conferir e confirmar: nada é gravado', async () => {
    const p = await plano()
    lista.push(item('Lazer', 'Teatro'))
    expect(await confirmarCategoria(a, p)).toMatchObject({ estado: 'recusada', mensagem: expect.stringContaining('mudou desde a conferência') })
    expect(gravacoes).toEqual([])
  })
  it('a primeira falha = nada alterado', async () => {
    falharEm = { sub: 'Cinema', modo: 'recusa' }
    expect(await confirmarCategoria(a, await plano())).toMatchObject({ estado: 'recusada', mensagem: 'Há uma importação em andamento. Nada foi alterado.' })
    expect(gravacoes).toEqual([])
  })
  it('falha no meio: diz exatamente o que mudou e o que falta; CONTINUAR conclui', async () => {
    falharEm = { sub: 'Viagem', modo: 'recusa' }
    const r = await confirmarCategoria(a, await plano())
    if (r.estado !== 'parcial') throw new Error(r.estado)
    expect(r.andamento.feitas.map((f) => f.subcategoria)).toEqual(['Cinema', 'Pesca'])
    expect(r.andamento.faltam).toEqual(['Viagem'])
    expect(textoDoAndamento(r.andamento)).toBe('A mudança parou no meio: 2 subcategorias já estão em “Tempo livre” (Cinema, Pesca) e 1 continua em “Lazer” (Viagem). Nenhum valor mudou.')
    falharEm = null
    const c = await continuarCategoria(a, r.andamento)
    expect(c.estado).toBe('completa')
    expect(c.estado === 'completa' && c.feitas).toHaveLength(3)
    expect(pares()).toEqual(['Moradia>Aluguel', 'Tempo livre>Cinema', 'Tempo livre>Pesca', 'Tempo livre>Viagem'])
  })
  it('falha no meio: VOLTAR desfaz tudo o que mudou, da última para a primeira', async () => {
    const antes = pares()
    falharEm = { sub: 'Viagem', modo: 'queda' }
    const r = await confirmarCategoria(a, await plano())
    if (r.estado !== 'parcial') throw new Error(r.estado)
    expect((await voltarCategoria(a, r.andamento)).estado).toBe('completa')
    expect(pares()).toEqual(antes)
    expect(gravacoes.slice(-2)).toEqual(['direta Tempo livre>Lazer Pesca', 'desfazer Cinema'])
  })
  it('voltar que falha informa o que ainda está com o nome novo e pode ser repetido', async () => {
    falharEm = { sub: 'Viagem', modo: 'queda' }
    const r = await confirmarCategoria(a, await plano())
    if (r.estado !== 'parcial') throw new Error(r.estado)
    api.categoriasGestao.desfazer.mockRejectedValueOnce(new Error('ocupado'))
    const v = await voltarCategoria(a, r.andamento)
    if (v.estado !== 'parcial') throw new Error(v.estado)
    expect(v.andamento.feitas.map((f) => f.subcategoria)).toEqual(['Cinema'])
    expect(v.andamento.faltam).toEqual(['Viagem', 'Pesca'])
    expect((await voltarCategoria(a, v.andamento)).estado).toBe('completa')
  })
  it('resposta perdida depois de gravar: conta como feita (o que vale é a lista), com o desfazer certo', async () => {
    falharEm = { sub: 'Cinema', modo: 'grava-e-queda' }
    const r = await aplicarCategoria(a, await plano())
    expect(r.estado).toBe('completa')
    expect(r.estado === 'completa' && r.feitas[0]).toMatchObject({ subcategoria: 'Cinema', aliasId: 1 })
  })
  it('continuar não passa por cima de um destino que apareceu no meio', async () => {
    falharEm = { sub: 'Viagem', modo: 'recusa' }
    const r = await confirmarCategoria(a, await plano())
    if (r.estado !== 'parcial') throw new Error(r.estado)
    falharEm = null
    lista.push(item('Tempo livre', 'viagem'))
    expect((await continuarCategoria(a, r.andamento)).estado).toBe('parcial')
    expect(pares()).toContain('Lazer>Viagem')
  })
})

describe('modelo', () => {
  it('par criado pela pessoa que é destino de outra mudança de nome usa a operação com histórico', () => {
    const c = item('Casa', 'Luz', 'usuario', 0)
    const alias: AliasCategoriaIpc = { id: 1, de: { categoria: 'Moradia', subcategoria: 'Energia' }, para: { categoria: 'Casa', subcategoria: 'Luz' }, estado: 'ativa', criadoEm: 'x' }
    expect(caminhoDaRenomeacao('despesas', c, [], true)).toBe('direta')
    expect(caminhoDaRenomeacao('despesas', c, [alias], true)).toBe('gestao')
    expect(caminhoDaRenomeacao('despesas', c, null, true)).toBe('gestao')
    expect(caminhoDaRenomeacao('patrimonial', item('A', 'B', 'padrao'), null, false)).toBeNull()
  })
  it('busca sem acento por categoria (traz tudo dela) ou por subcategoria (só as que casam)', () => {
    const g = agrupar([item('Saúde', 'Farmácia'), item('Saúde', 'Plano'), item('Lazer', 'Cinema')])
    expect(filtrar(g, 'saude')[0]!.itens).toHaveLength(2)
    expect(filtrar(g, 'FARMACIA')).toEqual([{ categoria: 'Saúde', itens: [g[0]!.itens[0]] }])
    expect(filtrar(g, 'xyz')).toEqual([])
    expect(filtrar(g, '  ')).toHaveLength(2)
  })
  it('texto do que acompanha, no singular e no plural', () => {
    expect(textoDoResumo({ lancamentos: 1, outros: 0 })).toContain('1 lançamento acompanha')
    expect(textoDoResumo({ lancamentos: 2, outros: 1 })).toContain('2 lançamentos e 1 regra ou receita cadastrada acompanham')
    expect(textoDoResumo({ lancamentos: 0, outros: 0 })).toContain('Nada foi classificado')
  })
})
