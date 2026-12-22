import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { montarBaseConhecimento, type FontesBaseConhecimento } from '../../app/domain/base-conhecimento.js'
import { gerarChaveCifraBase, gerarParAssinaturaBase, selarPacoteBase } from '../../app/secrets/pacote-base-conhecimento.js'
import { criarArmazemChaveBaseLocal } from '../../app/secrets/chave-base-local.js'
import type { ProtetorLocal } from '../../app/secrets/chaves-base-conhecimento-dev.js'
import { lerChavesPublicasConfiaveis, serializarChavesPublicas } from '../../app/secrets/chaves-publicas-base.js'
import { instalarBaseDisponivel, type DependenciasBase } from '../../app/application/base-conhecimento-servico.js'
import { listarMapeamentosEmissorAtivos } from '../../app/persistence/repositorio-mapeamento-emissor.js'
import { resolverCategoriaEmissor } from '../../app/domain/mapeamento-emissor-c6.js'

/**
 * O mapeamento categoriaEmissor → categoria do usuário que o PACOTE traz é aplicado na instalação limpa (antes só o caminho da planilha o alimentava, e a categoria do emissor
 * da fatura C6 nunca resolvia nada). Só entrada ativa, reconciliada com o Plano de Contas do pacote; idempotente. Banco descartável, nomes inventados.
 */
let tempDir: string
let pastaPacotes: string
let opened: OpenedDatabase
let seq = 0
const protetorFalso: ProtetorLocal = { proteger: (d) => Uint8Array.from(d, (b) => b ^ 0x5a), desproteger: (d) => Uint8Array.from(d, (b) => b ^ 0x5a) }

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-base-patr-'))
  pastaPacotes = path.join(tempDir, 'pacotes')
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  try {
    if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (e) {
    console.warn('[teste] não foi possível limpar ' + tempDir + ': ' + (e as Error).message)
  }
})


const PLANO = [
  { categoria: 'Viagens', subcategoria: 'Passagens' },
  { categoria: 'Viagens', subcategoria: 'Hotéis' }
]
function fontes(emissor: Array<{ palavraChave: string; categoria: string; subcategoria: string }>): FontesBaseConhecimento {
  return {
    despesas: { planoDeContas: PLANO, tabRegras: [], historico: [], regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: emissor },
    patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
  }
}

function instalarPacote(f: FontesBaseConhecimento, versao = 1): { dep: DependenciasBase; chaveInformada: ReturnType<typeof gerarChaveCifraBase> } {
  const chaveCifra = gerarChaveCifraBase()
  const par = gerarParAssinaturaBase()
  const { conteudo } = montarBaseConhecimento(f)
  mkdirSync(pastaPacotes, { recursive: true })
  writeFileSync(path.join(pastaPacotes, `base-v${versao}.aureonpack`), selarPacoteBase({ conteudo, versaoBase: versao, chaveCifra, chaveAssinatura: par.privada }))
  writeFileSync(path.join(pastaPacotes, 'chaves-publicas.json'), serializarChavesPublicas([par.publica]))
  return {
    chaveInformada: chaveCifra,
    dep: {
      db: opened.db,
      diretoriosPacotes: [pastaPacotes],
      chavesPublicas: () => lerChavesPublicasConfiaveis([pastaPacotes]),
      armazemChave: criarArmazemChaveBaseLocal({ LOCALAPPDATA: path.join(tempDir, 'AppData') }, protetorFalso)
    }
  }
}


describe('Mapeamento de categoria do emissor vindo do pacote', () => {
  it('a instalação carrega o mapeamento ATIVO (pelo Plano de Contas); categoria sem mapeamento continua sem resolução; reinstalar não duplica', async () => {
    const { dep, chaveInformada } = instalarPacote(fontes([{ palavraChave: 'T&E Companhia aérea', categoria: 'Viagens', subcategoria: 'Passagens' }]))
    expect(await listarMapeamentosEmissorAtivos(opened.db)).toHaveLength(0)
    const r = await instalarBaseDisponivel(dep, { chaveInformada })
    expect(r.resultado).toBe('instalada')
    const ativos = await listarMapeamentosEmissorAtivos(opened.db)
    expect(ativos).toHaveLength(1)
    expect(resolverCategoriaEmissor('T&E Companhia Aérea', ativos)).toMatchObject({ tipo: 'correspondencia_unica', categoria: 'Viagens', subcategoria: 'Passagens' })
    expect(resolverCategoriaEmissor('Entretenimento', ativos)).toEqual({ tipo: 'sem_correspondencia' }) // nada é inferido para o que o pacote não traz
    await instalarBaseDisponivel(dep, { chaveInformada })
    expect(await listarMapeamentosEmissorAtivos(opened.db)).toHaveLength(1)
  })

  it('destino fora do Plano de Contas do pacote não é aplicado (fica em revisão no pacote)', async () => {
    const { dep, chaveInformada } = instalarPacote(fontes([{ palavraChave: 'Outro Tipo', categoria: 'Inexistente', subcategoria: 'Nada' }]))
    await instalarBaseDisponivel(dep, { chaveInformada })
    expect(await listarMapeamentosEmissorAtivos(opened.db)).toHaveLength(0)
  })
})
