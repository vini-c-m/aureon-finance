import { describe, expect, it } from 'vitest'
import { resolverCategoriaAtivo, type MapeamentoAtivoAtivo } from '../../../app/domain/mapeamento-categoria-ativo.js'

const MAPEAMENTO_SINTETICO: MapeamentoAtivoAtivo[] = [
  { id: 1, chaveNormalizada: 'deb-irjs14', categoria: 'Renda Fixa', subcategoria: 'Inflação', versao: 1 }
]

describe('mapeamento-categoria-ativo — resolverCategoriaAtivo (igualdade exata, nunca fuzzy)', () => {
  it('chave observada null nunca corresponde', () => {
    expect(resolverCategoriaAtivo(null, MAPEAMENTO_SINTETICO)).toEqual({ tipo: 'sem_correspondencia' })
  })

  it('chave observada vazia/só espaços nunca corresponde', () => {
    expect(resolverCategoriaAtivo('   ', MAPEAMENTO_SINTETICO)).toEqual({ tipo: 'sem_correspondencia' })
  })

  it('correspondência exata (case-insensitive, trim) resolve Categoria e Subcategoria', () => {
    expect(resolverCategoriaAtivo('  DEB-IRJS14  ', MAPEAMENTO_SINTETICO)).toEqual({
      tipo: 'correspondencia_unica',
      categoria: 'Renda Fixa',
      subcategoria: 'Inflação',
      mapeamentoId: 1,
      mapeamentoVersao: 1
    })
  })

  it('Código Ativo sem correspondência no mapeamento fica explicitamente sem classificação', () => {
    expect(resolverCategoriaAtivo('AAAA3', MAPEAMENTO_SINTETICO)).toEqual({ tipo: 'sem_correspondencia' })
  })

  it('nunca casa por substring — só igualdade exata da chave inteira', () => {
    expect(resolverCategoriaAtivo('DEB-IRJS14-2', MAPEAMENTO_SINTETICO)).toEqual({ tipo: 'sem_correspondencia' })
  })

  it('mesma chave normalizada mapeada para alvos distintos gera conflito, nunca escolhe sozinho', () => {
    const comConflito: MapeamentoAtivoAtivo[] = [
      { id: 1, chaveNormalizada: 'kinea prev', categoria: 'Renda Fixa', subcategoria: 'Fundo de Previdência', versao: 1 },
      { id: 2, chaveNormalizada: 'kinea prev', categoria: 'Renda Variável', subcategoria: 'Fundo de Previdência', versao: 1 }
    ]
    const resultado = resolverCategoriaAtivo('Kinea Prev', comConflito)
    expect(resultado.tipo).toBe('conflito')
    if (resultado.tipo === 'conflito') {
      expect(resultado.candidatos).toHaveLength(2)
    }
  })

  it('duas entradas apontando para o MESMO alvo (ex: Código Ativo em linhas de titulares A e B) não geram conflito', () => {
    const semConflitoReal: MapeamentoAtivoAtivo[] = [
      { id: 1, chaveNormalizada: 'deb-irjs14', categoria: 'Renda Fixa', subcategoria: 'Inflação', versao: 1 },
      { id: 2, chaveNormalizada: 'deb-irjs14', categoria: 'Renda Fixa', subcategoria: 'Inflação', versao: 1 }
    ]
    expect(resolverCategoriaAtivo('DEB-IRJS14', semConflitoReal)).toEqual({
      tipo: 'correspondencia_unica',
      categoria: 'Renda Fixa',
      subcategoria: 'Inflação',
      mapeamentoId: 1,
      mapeamentoVersao: 1
    })
  })

  it('determinístico: duas resoluções com o mesmo insumo produzem exatamente o mesmo resultado', () => {
    const a = resolverCategoriaAtivo('DEB-IRJS14', MAPEAMENTO_SINTETICO)
    const b = resolverCategoriaAtivo('DEB-IRJS14', MAPEAMENTO_SINTETICO)
    expect(a).toEqual(b)
  })

  describe('sufixo " (vendido)" (saneamento pós-auditoria de gap — posição encerrada, nunca parte da identidade do ativo)', () => {
    const MAPEAMENTO_GGRC11: MapeamentoAtivoAtivo[] = [{ id: 7, chaveNormalizada: 'ggrc11', categoria: 'Renda Variável', subcategoria: 'Fundo Imobiliário', versao: 1 }]

    it('remove o sufixo exato " (vendido)" e resolve pela chave restante — evidência real: "GGRC11 (vendido)"', () => {
      expect(resolverCategoriaAtivo('GGRC11 (vendido)', MAPEAMENTO_GGRC11)).toEqual({
        tipo: 'correspondencia_unica',
        categoria: 'Renda Variável',
        subcategoria: 'Fundo Imobiliário',
        mapeamentoId: 7,
        mapeamentoVersao: 1
      })
    })

    it('case-insensitive: "(Vendido)"/"(VENDIDO)" também são removidos (mesma normalização de caixa já aplicada à chave inteira)', () => {
      expect(resolverCategoriaAtivo('GGRC11 (Vendido)', MAPEAMENTO_GGRC11).tipo).toBe('correspondencia_unica')
      expect(resolverCategoriaAtivo('GGRC11 (VENDIDO)', MAPEAMENTO_GGRC11).tipo).toBe('correspondencia_unica')
    })

    it('nunca remove um sufixo parecido, mas diferente — só o exato " (vendido)" comprovado', () => {
      const mapeamento: MapeamentoAtivoAtivo[] = [{ id: 1, chaveNormalizada: 'aaaa3', categoria: 'Renda Variável', subcategoria: 'Ações Brasil', versao: 1 }]
      expect(resolverCategoriaAtivo('AAAA3 (vendida)', mapeamento)).toEqual({ tipo: 'sem_correspondencia' })
      expect(resolverCategoriaAtivo('AAAA3(vendido)', mapeamento)).toEqual({ tipo: 'sem_correspondencia' }) // sem o espaço antes do parêntese — nunca uma correspondência aproximada
      expect(resolverCategoriaAtivo('AAAA3 vendido', mapeamento)).toEqual({ tipo: 'sem_correspondencia' })
    })

    it('ativo sem o sufixo "(vendido)" nunca é afetado pela normalização — mesmo comportamento de antes', () => {
      expect(resolverCategoriaAtivo('GGRC11', MAPEAMENTO_GGRC11).tipo).toBe('correspondencia_unica')
      const semCorrespondencia: MapeamentoAtivoAtivo[] = [{ id: 1, chaveNormalizada: 'bbbb4', categoria: 'Renda Variável', subcategoria: 'Ações Brasil', versao: 1 }]
      expect(resolverCategoriaAtivo('AAAA3', semCorrespondencia)).toEqual({ tipo: 'sem_correspondencia' })
    })

    it('nunca infere por substring/contains mesmo depois de remover o sufixo — só igualdade exata da chave restante', () => {
      const mapeamento: MapeamentoAtivoAtivo[] = [{ id: 1, chaveNormalizada: 'ggrc11', categoria: 'Renda Variável', subcategoria: 'Fundo Imobiliário', versao: 1 }]
      expect(resolverCategoriaAtivo('GGRC1 (vendido)', mapeamento)).toEqual({ tipo: 'sem_correspondencia' })
      expect(resolverCategoriaAtivo('GGRC110 (vendido)', mapeamento)).toEqual({ tipo: 'sem_correspondencia' })
    })

    it('determinístico com o sufixo presente: duas resoluções produzem o mesmo resultado', () => {
      const a = resolverCategoriaAtivo('GGRC11 (vendido)', MAPEAMENTO_GGRC11)
      const b = resolverCategoriaAtivo('GGRC11 (vendido)', MAPEAMENTO_GGRC11)
      expect(a).toEqual(b)
    })
  })
})
