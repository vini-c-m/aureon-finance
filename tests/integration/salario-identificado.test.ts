import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { obterResumoHome } from '../../app/application/home.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * Salário identificado (subtotal parcial, dentro das Entradas): créditos positivos de extrato
 * classificados Receitas / Salário. Dados 100% sintéticos; o caso real fica no golden.
 */
let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-salario-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
    }
  }
})

const FEV = { ano: 2026, mes: 2 }
const LINHAS_FEV = [
  ['23/02/2026', 'Credito Teste A', 'X', '1', '5000,00', 'Entrada'],
  ['23/02/2026', 'Credito Teste B', 'X', '2', '1500,00', 'Entrada'],
  ['24/02/2026', 'Deposito Avulso', 'X', '3', '100,00', 'Entrada']
]

async function apresentarBytes(bytes: Uint8Array): Promise<void> {
  await criarProcessadorComPersistencia(opened.db)(bytes)
  for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)
}

const apresentar = async (linhas: ReadonlyArray<ReadonlyArray<string>>) => apresentarBytes(await construirBancoASintetico(linhas))

async function classificarComoSalario(valor: string, origem: 'regra' | 'manual' = 'regra'): Promise<void> {
  const t = (await listarTransacoesConfirmadas(opened.db)).find((x) => x.valor === valor)!
  await corrigirClassificacao(
    opened.db,
    t.id,
    t.versao,
    { categoria: { acao: 'definir', valor: 'Receitas' }, subcategoria: { acao: 'definir', valor: 'Salário' } },
    origem === 'regra' ? { origem: 'regra' } : undefined
  )
}

describe('Salário identificado — Financeiro e Home', () => {
  it('sem classificação: nenhum salário identificado e tudo permanece em Demais entradas; Entradas inalteradas', async () => {
    await apresentar(LINHAS_FEV)
    const fev = await obterFinanceiroMensal(opened.db, FEV)
    expect(fev.fluxo.entradasQuantidade).toBe(3)
    expect(fev.fluxo.entradasValor).toBe('6600.00')
    expect(fev.fluxo.salarioIdentificado).toEqual({ quantidade: 0, valor: '0.00', demaisEntradasQuantidade: 3, demaisEntradasValor: '6600.00' })
  })

  it('dois créditos distintos no mesmo dia contam separadamente; Entradas/Saídas/Resultado não mudam', async () => {
    await apresentar(LINHAS_FEV)
    const antes = (await obterFinanceiroMensal(opened.db, FEV)).fluxo
    await classificarComoSalario('5000.00')
    await classificarComoSalario('1500.00')

    const fev = (await obterFinanceiroMensal(opened.db, FEV)).fluxo
    expect(fev.salarioIdentificado).toEqual({ quantidade: 2, valor: '6500.00', demaisEntradasQuantidade: 1, demaisEntradasValor: '100.00' })
    expect({ ...fev, salarioIdentificado: undefined }).toEqual({ ...antes, salarioIdentificado: undefined })

    const home = await obterResumoHome(opened.db)
    expect(home.salarioIdentificado).toEqual(fev.salarioIdentificado)
    expect(home.entradasValor).toBe(fev.entradasValor)
  })

  it('reimportação do mesmo documento (mesmos bytes) não duplica nem altera o subtotal', async () => {
    // O construtor sintético não é determinístico byte a byte: reapresentar EXATAMENTE os mesmos bytes.
    const bytesOriginal = await construirBancoASintetico(LINHAS_FEV)
    await apresentarBytes(bytesOriginal)
    await classificarComoSalario('5000.00')
    await classificarComoSalario('1500.00')
    const antes = (await obterFinanceiroMensal(opened.db, FEV)).fluxo

    await apresentarBytes(bytesOriginal)
    expect((await listarTransacoesConfirmadas(opened.db)).length).toBe(3)
    expect((await obterFinanceiroMensal(opened.db, FEV)).fluxo).toEqual(antes)
  })

  it('correção manual: Tipo Econômico explícito exclui; mudar a categoria retira; classificação manual como Salário conta', async () => {
    await apresentar(LINHAS_FEV)
    await classificarComoSalario('5000.00')
    await classificarComoSalario('1500.00', 'manual')

    let t = (await listarTransacoesConfirmadas(opened.db)).find((x) => x.valor === '5000.00')!
    await corrigirClassificacao(opened.db, t.id, t.versao, { tipoEconomico: { acao: 'definir', valor: 'TransferenciaInterna' } })
    let s = (await obterFinanceiroMensal(opened.db, FEV)).fluxo
    expect(s.salarioIdentificado).toEqual({ quantidade: 1, valor: '1500.00', demaisEntradasQuantidade: 1, demaisEntradasValor: '100.00' })
    expect(s.entradasQuantidade).toBe(2)

    t = (await listarTransacoesConfirmadas(opened.db)).find((x) => x.valor === '1500.00')!
    await corrigirClassificacao(opened.db, t.id, t.versao, {
      categoria: { acao: 'definir', valor: 'Outras' },
      subcategoria: { acao: 'definir', valor: 'Diversos' }
    })
    s = (await obterFinanceiroMensal(opened.db, FEV)).fluxo
    expect(s.salarioIdentificado.quantidade).toBe(0)
    expect(s.salarioIdentificado.demaisEntradasQuantidade).toBe(2)
  })

  it('Salário fora do mês consultado não entra no subtotal do mês', async () => {
    await apresentar([...LINHAS_FEV, ['23/03/2026', 'Credito Marco', 'X', '4', '700,00', 'Entrada']])
    await classificarComoSalario('700.00')
    expect((await obterFinanceiroMensal(opened.db, FEV)).fluxo.salarioIdentificado.quantidade).toBe(0)
    expect((await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })).fluxo.salarioIdentificado.valor).toBe('700.00')
  })
})
