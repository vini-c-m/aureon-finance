import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { importarTaxonomia, listarTaxonomia, listarTaxonomiaReferencia } from '../../app/persistence/repositorio-taxonomia.js'
import { importarTaxonomiaPatrimonial } from '../../app/persistence/repositorio-taxonomia-patrimonial.js'
import { criarCategoriaIpc, excluirCategoriaIpc, listarCategoriasIpc, renomearCategoriaIpc } from '../../app/application/categorias-editaveis.js'
import { cadastrarReceitaManualIpc, cancelarReceitaManualIpc, editarReceitaManualIpc } from '../../app/application/receita-manual-ipc.js'
import { taxonomiaListarIpc } from '../../app/application/taxonomia.js'
import { construirBancoASintetico, LINHA_MOVIMENTO_1, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/** Categorias e subcategorias editáveis pelo usuário (requisito do usuário): criar livremente; renomear/excluir só o que é dele e não foi usado. */
let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-categorias-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (opened.sqlite.open) opened.sqlite.close()
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const achar = async (dominio: 'despesas' | 'patrimonial', categoria: string, subcategoria: string) =>
  (await listarCategoriasIpc(opened.db, dominio)).find((c) => c.categoria === categoria && c.subcategoria === subcategoria)

async function entidadeConfirmada(): Promise<number> {
  const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, LINHA_MOVIMENTO_1])
  await criarProcessadorComPersistencia(opened.db)(bytes)
  const item = (await buscarItensPropostos(opened.db))[0]!.itemPropostoId
  const r = await confirmarItem(opened.db, item)
  if (!r.confirmado) throw new Error('setup')
  return r.entidadeId
}

describe('despesas e receitas', () => {
  it('a lista efetiva traz o padrão do Aureon (somente leitura) e as categorias importadas da referência', async () => {
    await importarTaxonomia(opened.db, [{ categoria: 'Casa', subcategoria: 'Reforma' }])
    expect(await achar('despesas', 'Moradia', 'Aluguel')).toMatchObject({ origem: 'padrao', usos: 0 })
    expect(await achar('despesas', 'Casa', 'Reforma')).toMatchObject({ origem: 'referencia' })
  })

  it('criar: a nova categoria passa a existir para o usuário, aparece na taxonomia usada pelos editores e NÃO entra na referência', async () => {
    expect(await criarCategoriaIpc(opened.db, { dominio: 'despesas', categoria: '  Pets ', subcategoria: 'Ração   e petiscos' })).toEqual({ ok: true })
    expect(await achar('despesas', 'Pets', 'Ração e petiscos')).toMatchObject({ origem: 'usuario', usos: 0 })
    expect((await taxonomiaListarIpc(opened.db)).some((e) => e.categoria === 'Pets' && e.subcategoria === 'Ração e petiscos')).toBe(true)
    expect((await listarTaxonomia(opened.db)).some((e) => e.categoria === 'Pets')).toBe(true)
    expect((await listarTaxonomiaReferencia(opened.db)).some((e) => e.categoria === 'Pets')).toBe(false) // não ativa regra do usuário
  })

  it('criar nova subcategoria dentro de categoria já existente (inclusive do padrão) é permitido; par repetido não, mesmo sem acento/caixa', async () => {
    expect(await criarCategoriaIpc(opened.db, { dominio: 'despesas', categoria: 'Moradia', subcategoria: 'Seguro residencial' })).toEqual({ ok: true })
    for (const [c, s] of [['Moradia', 'Aluguel'], ['moradia', 'ALUGUEL'], ['Saude', 'Farmacia'], ['Pets', 'ração e petiscos']] as const) {
      if (c === 'Pets') await criarCategoriaIpc(opened.db, { dominio: 'despesas', categoria: 'Pets', subcategoria: 'Ração e petiscos' })
      const r = await criarCategoriaIpc(opened.db, { dominio: 'despesas', categoria: c, subcategoria: s })
      expect(r, `${c}/${s}`).toMatchObject({ ok: false, codigo: 'ja-existe' })
    }
  })

  it('nomes inválidos são recusados com mensagem (vazio, longo, caractere de controle, tipo errado) e nada é gravado', async () => {
    const antes = (await listarCategoriasIpc(opened.db, 'despesas')).length
    for (const input of [
      { categoria: '', subcategoria: 'X' }, { categoria: 'X', subcategoria: '   ' }, { categoria: 'a'.repeat(61), subcategoria: 'X' },
      { categoria: 'Ok', subcategoria: 'li\nnha' }, { categoria: 7 as unknown as string, subcategoria: 'X' }
    ]) {
      const r = await criarCategoriaIpc(opened.db, { dominio: 'despesas', ...input })
      expect(r).toMatchObject({ ok: false, codigo: 'invalido' })
      expect((r as { mensagem: string }).mensagem.length).toBeGreaterThan(5)
    }
    expect((await listarCategoriasIpc(opened.db, 'despesas')).length).toBe(antes)
    await expect(listarCategoriasIpc(opened.db, 'outro')).rejects.toThrow()
  })

  it('renomear e excluir valem só para o que o usuário criou; padrão e referência são somente leitura', async () => {
    await importarTaxonomia(opened.db, [{ categoria: 'Casa', subcategoria: 'Reforma' }])
    await criarCategoriaIpc(opened.db, { dominio: 'despesas', categoria: 'Pets', subcategoria: 'Banho' })
    expect(await renomearCategoriaIpc(opened.db, { dominio: 'despesas', de: { categoria: 'Pets', subcategoria: 'Banho' }, para: { categoria: 'Pets', subcategoria: 'Banho e tosa' } })).toEqual({ ok: true })
    expect(await achar('despesas', 'Pets', 'Banho')).toBeUndefined()
    expect(await achar('despesas', 'Pets', 'Banho e tosa')).toMatchObject({ origem: 'usuario' })
    for (const alvo of [{ categoria: 'Moradia', subcategoria: 'Aluguel' }, { categoria: 'Casa', subcategoria: 'Reforma' }]) {
      expect(await renomearCategoriaIpc(opened.db, { dominio: 'despesas', de: alvo, para: { categoria: 'X', subcategoria: 'Y' } })).toMatchObject({ ok: false, codigo: 'somente-leitura' })
      expect(await excluirCategoriaIpc(opened.db, { dominio: 'despesas', ...alvo })).toMatchObject({ ok: false, codigo: 'somente-leitura' })
    }
    expect(await renomearCategoriaIpc(opened.db, { dominio: 'despesas', de: { categoria: 'Nada', subcategoria: 'Nada' }, para: { categoria: 'X', subcategoria: 'Y' } })).toMatchObject({ ok: false, codigo: 'nao-existe' })
    expect(await excluirCategoriaIpc(opened.db, { dominio: 'despesas', categoria: 'Pets', subcategoria: 'Banho e tosa' })).toEqual({ ok: true })
    expect(await achar('despesas', 'Pets', 'Banho e tosa')).toBeUndefined()
  })

  it('renomear para um par que já existe é recusado', async () => {
    await criarCategoriaIpc(opened.db, { dominio: 'despesas', categoria: 'Pets', subcategoria: 'A' })
    expect(await renomearCategoriaIpc(opened.db, { dominio: 'despesas', de: { categoria: 'Pets', subcategoria: 'A' }, para: { categoria: 'Moradia', subcategoria: 'Aluguel' } })).toMatchObject({ ok: false, codigo: 'ja-existe' })
  })

  it('categoria JÁ USADA em uma classificação não pode ser renomeada nem excluída; liberada a classificação, pode', async () => {
    await criarCategoriaIpc(opened.db, { dominio: 'despesas', categoria: 'Pets', subcategoria: 'Banho' })
    const entidadeId = await entidadeConfirmada()
    const c = await corrigirClassificacao(opened.db, entidadeId, 0, { categoria: { acao: 'definir', valor: 'Pets' }, subcategoria: { acao: 'definir', valor: 'Banho' } })
    expect(c).toMatchObject({ sucesso: true })
    expect(await achar('despesas', 'Pets', 'Banho')).toMatchObject({ usos: 1 })
    expect(await renomearCategoriaIpc(opened.db, { dominio: 'despesas', de: { categoria: 'Pets', subcategoria: 'Banho' }, para: { categoria: 'Pets', subcategoria: 'Spa' } })).toMatchObject({ ok: false, codigo: 'em-uso' })
    expect(await excluirCategoriaIpc(opened.db, { dominio: 'despesas', categoria: 'Pets', subcategoria: 'Banho' })).toMatchObject({ ok: false, codigo: 'em-uso' })
    expect(await achar('despesas', 'Pets', 'Banho')).toMatchObject({ origem: 'usuario' }) // nada mudou
    await corrigirClassificacao(opened.db, entidadeId, 1, { categoria: { acao: 'limpar' }, subcategoria: { acao: 'limpar' } })
    expect(await excluirCategoriaIpc(opened.db, { dominio: 'despesas', categoria: 'Pets', subcategoria: 'Banho' })).toEqual({ ok: true })
  })

  it('reimportar a referência não apaga nem duplica a categoria do usuário, e a referência não é alterada por ela', async () => {
    await criarCategoriaIpc(opened.db, { dominio: 'despesas', categoria: 'Pets', subcategoria: 'Banho' })
    await importarTaxonomia(opened.db, [{ categoria: 'Casa', subcategoria: 'Reforma' }])
    await importarTaxonomia(opened.db, [{ categoria: 'Casa', subcategoria: 'Reforma' }])
    const lista = await listarCategoriasIpc(opened.db, 'despesas')
    expect(lista.filter((c) => c.categoria === 'Pets')).toHaveLength(1)
    expect(lista.filter((c) => c.categoria === 'Casa')).toHaveLength(1)
  })
})

describe('investimentos (taxonomia patrimonial)', () => {
  it('criar, listar, renomear e excluir — mesma disciplina, em tabela e espaço de nomes SEPARADOS', async () => {
    await importarTaxonomiaPatrimonial(opened.db, [{ categoria: 'Renda Variável', subcategoria: 'Ações Brasil' }])
    expect(await criarCategoriaIpc(opened.db, { dominio: 'patrimonial', categoria: 'Alternativo', subcategoria: 'Arte' })).toEqual({ ok: true })
    expect(await achar('patrimonial', 'Alternativo', 'Arte')).toMatchObject({ origem: 'usuario' })
    expect(await achar('despesas', 'Alternativo', 'Arte')).toBeUndefined() // não vaza para Despesas
    expect(await criarCategoriaIpc(opened.db, { dominio: 'patrimonial', categoria: 'renda variavel', subcategoria: 'acoes brasil' })).toMatchObject({ ok: false, codigo: 'ja-existe' })
    expect(await renomearCategoriaIpc(opened.db, { dominio: 'patrimonial', de: { categoria: 'Renda Variável', subcategoria: 'Ações Brasil' }, para: { categoria: 'X', subcategoria: 'Y' } })).toMatchObject({ ok: false, codigo: 'somente-leitura' })
    expect(await renomearCategoriaIpc(opened.db, { dominio: 'patrimonial', de: { categoria: 'Alternativo', subcategoria: 'Arte' }, para: { categoria: 'Alternativo', subcategoria: 'Obras de arte' } })).toEqual({ ok: true })
    expect(await excluirCategoriaIpc(opened.db, { dominio: 'patrimonial', categoria: 'Alternativo', subcategoria: 'Obras de arte' })).toEqual({ ok: true })
  })

  it('a categoria patrimonial do usuário pode receber classificação manual (regra aprendida usa FK para esta tabela)', async () => {
    await criarCategoriaIpc(opened.db, { dominio: 'patrimonial', categoria: 'Alternativo', subcategoria: 'Arte' })
    const linha = opened.sqlite.prepare("SELECT origem FROM categoria_taxonomia_patrimonial WHERE categoria = 'Alternativo' AND subcategoria = 'Arte'").get() as { origem: string }
    expect(linha.origem).toBe('usuario')
    // a FK de regra_aprendida_classificacao_patrimonial aponta para o par persistido: inserir uma regra para ele é aceito
    opened.sqlite.pragma('foreign_keys = ON')
    expect(() => opened.sqlite.prepare(`INSERT INTO regra_aprendida_classificacao_patrimonial (tipo_identidade, chave_normalizada, origem_tipo, categoria, subcategoria, estado, versao, criado_em, atualizado_em)
      VALUES ('forte', 'abc', '', 'Alternativo', 'Arte', 'ativa', 1, 'x', 'x')`).run()).not.toThrow()
    expect(await achar('patrimonial', 'Alternativo', 'Arte')).toMatchObject({ usos: 1 })
    expect(await excluirCategoriaIpc(opened.db, { dominio: 'patrimonial', categoria: 'Alternativo', subcategoria: 'Arte' })).toMatchObject({ ok: false, codigo: 'em-uso' })
  })
})

describe('categoria usada em receita manual ativa (P2 da auditoria)', () => {
  const novaChave = (() => {
    let n = 0
    return () => `cat-receita-${String(++n).padStart(4, '0')}-${Math.random().toString(16).slice(2, 10)}`
  })()
  const cadastrar = async (categoria: string, subcategoria: string | null) => {
    const chave = novaChave()
    const r = await cadastrarReceitaManualIpc(opened.db, { chave, descricao: 'Bônus anual', valor: '1.500,00', data: '2026-05-05', categoria, subcategoria })
    if (!r.ok) throw new Error(`esperava ok, veio ${r.motivo}`)
    return r.receita
  }
  const linhasReceita = () => opened.db.selectFrom('receita_manual').select(['categoria', 'subcategoria', 'estado', 'valor_centavos', 'descricao']).execute()

  it('receita manual ativa que usa o par: renomear e excluir são recusados (em-uso), o uso aparece na lista e nada é alterado', async () => {
    await criarCategoriaIpc(opened.db, { dominio: 'despesas', categoria: 'Receitas', subcategoria: 'Bônus' })
    await cadastrar('Receitas', 'Bônus')
    expect(await achar('despesas', 'Receitas', 'Bônus')).toMatchObject({ origem: 'usuario', usos: 1 })

    expect(await renomearCategoriaIpc(opened.db, { dominio: 'despesas', de: { categoria: 'Receitas', subcategoria: 'Bônus' }, para: { categoria: 'Receitas', subcategoria: 'Premiação' } })).toMatchObject({ ok: false, codigo: 'em-uso' })
    expect(await excluirCategoriaIpc(opened.db, { dominio: 'despesas', categoria: 'Receitas', subcategoria: 'Bônus' })).toMatchObject({ ok: false, codigo: 'em-uso' })

    // a categoria continua existindo e a receita segue exatamente como foi registrada
    expect(await achar('despesas', 'Receitas', 'Bônus')).toMatchObject({ origem: 'usuario' })
    expect(await achar('despesas', 'Receitas', 'Premiação')).toBeUndefined()
    expect(await linhasReceita()).toEqual([{ categoria: 'Receitas', subcategoria: 'Bônus', estado: 'ativa', valor_centavos: 150000, descricao: 'Bônus anual' }])
  })

  it('o mesmo vale para a taxonomia patrimonial com o mesmo par (bloqueio conservador, sem alterar a receita)', async () => {
    await criarCategoriaIpc(opened.db, { dominio: 'patrimonial', categoria: 'Receitas', subcategoria: 'Bônus' })
    await cadastrar('Receitas', 'Bônus')
    expect(await excluirCategoriaIpc(opened.db, { dominio: 'patrimonial', categoria: 'Receitas', subcategoria: 'Bônus' })).toMatchObject({ ok: false, codigo: 'em-uso' })
  })

  it('receita cancelada NÃO bloqueia, e renomear/excluir não reescreve a receita cancelada nem as demais', async () => {
    await criarCategoriaIpc(opened.db, { dominio: 'despesas', categoria: 'Receitas', subcategoria: 'Bônus' })
    const r = await cadastrar('Receitas', 'Bônus')
    const cancelada = await cancelarReceitaManualIpc(opened.db, { chave: r.chave, versaoEsperada: r.versao })
    expect(cancelada.ok).toBe(true)
    expect(await achar('despesas', 'Receitas', 'Bônus')).toMatchObject({ usos: 0 })
    expect(await renomearCategoriaIpc(opened.db, { dominio: 'despesas', de: { categoria: 'Receitas', subcategoria: 'Bônus' }, para: { categoria: 'Receitas', subcategoria: 'Premiação' } })).toEqual({ ok: true })
    // a receita cancelada preserva o que foi registrado (história), mesmo após o rename
    expect(await linhasReceita()).toEqual([{ categoria: 'Receitas', subcategoria: 'Bônus', estado: 'cancelada', valor_centavos: 150000, descricao: 'Bônus anual' }])
  })

  it('receita ativa na mesma categoria mas com OUTRA subcategoria (ou sem subcategoria) não bloqueia o par; editar a receita para fora do par o libera', async () => {
    await criarCategoriaIpc(opened.db, { dominio: 'despesas', categoria: 'Receitas', subcategoria: 'Bônus' })
    await cadastrar('Receitas', null)
    await cadastrar('Receitas', 'Outra')
    expect(await achar('despesas', 'Receitas', 'Bônus')).toMatchObject({ usos: 0 })
    const usa = await cadastrar('Receitas', 'Bônus')
    expect(await excluirCategoriaIpc(opened.db, { dominio: 'despesas', categoria: 'Receitas', subcategoria: 'Bônus' })).toMatchObject({ ok: false, codigo: 'em-uso' })
    const editada = await editarReceitaManualIpc(opened.db, { chave: usa.chave, versaoEsperada: usa.versao, subcategoria: 'Outra' })
    expect(editada.ok).toBe(true)
    expect(await excluirCategoriaIpc(opened.db, { dominio: 'despesas', categoria: 'Receitas', subcategoria: 'Bônus' })).toEqual({ ok: true })
    expect((await linhasReceita()).filter((l) => l.estado === 'ativa')).toHaveLength(3) // nenhuma receita foi apagada ou alterada pela exclusão
  })

  it('categoria da planilha de referência e padrão continuam somente leitura, usadas ou não por receita manual', async () => {
    await importarTaxonomia(opened.db, [{ categoria: 'Receitas', subcategoria: 'Salário' }])
    await cadastrar('Receitas', 'Salário')
    expect(await excluirCategoriaIpc(opened.db, { dominio: 'despesas', categoria: 'Receitas', subcategoria: 'Salário' })).toMatchObject({ ok: false, codigo: 'somente-leitura' })
    expect(await renomearCategoriaIpc(opened.db, { dominio: 'despesas', de: { categoria: 'Receitas', subcategoria: 'Salário' }, para: { categoria: 'X', subcategoria: 'Y' } })).toMatchObject({ ok: false, codigo: 'somente-leitura' })
  })
})

describe('Rótulo da taxonomia padrão patrimonial', () => {
  it('as categorias padrão de Investimentos aparecem como "padrao" (Padrão do Aureon), não como referência; criadas pelo usuário seguem "usuario"', async () => {
    const { TAXONOMIA_PADRAO_PATRIMONIAL } = await import('../../app/domain/taxonomia-padrao.js')
    await importarTaxonomiaPatrimonial(opened.db, TAXONOMIA_PADRAO_PATRIMONIAL)
    const lista = await listarCategoriasIpc(opened.db, 'patrimonial')
    const primeira = TAXONOMIA_PADRAO_PATRIMONIAL[0]!
    expect(lista.find((c) => c.categoria === primeira.categoria && c.subcategoria === primeira.subcategoria)).toMatchObject({ origem: 'padrao' })
    expect(lista.filter((c) => c.origem === 'referencia').filter((c) => TAXONOMIA_PADRAO_PATRIMONIAL.some((p) => p.categoria === c.categoria && p.subcategoria === c.subcategoria))).toEqual([])
  })
})
