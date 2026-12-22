import { classeEstruturalDaChave, classeEstruturalDaPosicao, type ClasseEstrutural } from './classificacao-patrimonial-estrutural.js'
import { pareceCodigoOpcaoB3 } from './opcoes.js'
import { identificarAtivo } from './identidade-ativo.js'

/**
 * Prova documental da CLASSE de uma posição — domínio puro, só LEITURA.
 *
 * Duas coisas diferentes, nunca misturadas:
 *  - CLASSE PROVADA: o que os documentos do usuário declaram sobre o instrumento (bloco/aba do BTG, tipo declarado pela planilha Ativos, classe do XP, indexador impresso
 *    convenção de código B3). É um rótulo técnico ('opcao', 'fii'...), sem nenhum nome de categoria do usuário.
 *  - CATEGORIA APROVADA: o par Categoria/Subcategoria da taxonomia do usuário que o Aureon aplicou (catálogo, regra, decisão humana). Este módulo NÃO a produz nem a altera
 *    a comparação entre as duas (`parEsperadoPorClasse` na camada de aplicação) só informa se a categoria aplicada é coerente com a classe provada.
 *
 * Princípios: coincidência de NOME entre fontes nunca é identidade (só o código B3 inteiro é identificador forte entre fontes, `identidade-ativo.ts`); ausência de regra aplicável é
 * "sem prova", não "errado"; conflito entre fontes nunca é resolvido aqui; o catálogo/pacote da base NÃO é evidência (a mesma base classifica e seria circular).
 */
export type ClasseProvada =
  | ClasseEstrutural
  | 'opcao'
  | 'fii'
  | 'fundo-di'
  | 'previdencia'
  | 'alternativo'

export type FamiliaFonte = 'ativos' | 'btg' | 'xp'

/** O que o PRÓPRIO documento traz sobre uma posição — nada vindo do catálogo, da classificação aplicada ou do nome do arquivo. */
export interface FatosDocumentais {
  origemTipo: string
  /** Código de negociação (BTG Ações/Renda Fixa) ou nome da linha (Ativos/XP/BTG Fundos), como o documento traz. */
  chave: string
  /** Nome por extenso, quando o documento o traz separado da chave. */
  nome: string
  /** Bloco/classe/setor declarado pelo documento: BTG Ações "Ações"/"BDR"/"ETF"/"Fundos Listados"; BTG Renda Fixa: banner ("LCA", "Debênture"); XP: classe; Ativos: setor. */
  classeDeclarada: string | null
  /** Só Ativos: "PUT" | "CALL" quando o documento declara o tipo da opção. */
  tipoOpcao: string | null
  /** Só BTG Renda Fixa: "Taxa Média Ponderada" impressa (ex.: "90,00% do CDI", "IPCA + 8,20%"). */
  taxa: string | null
}

export interface ProvaPropria {
  classe: ClasseProvada
  /** Identificador estável da regra aplicada (vai para testes e auditoria, nunca para decisão financeira). */
  regra: string
}

const dobrar = (t: string): string => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

export function familiaDaOrigem(origemTipo: string): FamiliaFonte | null {
  if (origemTipo === 'posicao-ativos') return 'ativos'
  if (origemTipo === 'posicao-xp') return 'xp'
  if (origemTipo.startsWith('posicao-btg')) return 'btg'
  return null
}

/**
 * A prova que a PRÓPRIA linha oferece, ou `null` quando nenhuma regra se aplica. Cada regra exige o que o documento declara (não só o nome) e é conservadora:
 * - Opção: tipo "Opção" declarado pela planilha + PUT/CALL declarado + código no formato de opção da B3.
 * - Ação/BDR/Tesouro/renda fixa privada: regra estrutural já existente (código B3, indexador no nome, bloco/setor declarado concordando).
 * - FII: bloco "Fundos Listados" do BTG com "FII" no início do nome (fundo NÃO listado com "FII" no nome não prova nada).
 * - Fundo DI: BTG Fundos com "DI" e "FIRF" (renda fixa) no nome do fundo.
 * - Renda fixa BTG: banner da classe + taxa impressa (instrumento e indexador explícitos).
 * - Previdência: o nome do fundo declara "Previdência/Previdenciário".
 * - Alternativo: classe "Alternativos" declarada pelo XP.
 */
export function provarClasseDaPosicao(f: FatosDocumentais): ProvaPropria | null {
  const chave = f.chave
  switch (f.origemTipo) {
    case 'posicao-ativos': {
      if (f.classeDeclarada !== null && dobrar(f.classeDeclarada) === 'opcao' && (f.tipoOpcao === 'PUT' || f.tipoOpcao === 'CALL') && pareceCodigoOpcaoB3(chave)) {
        return { classe: 'opcao', regra: 'ativos:opcao-declarada+tipo+codigo' }
      }
      const estrutural = classeEstruturalDaPosicao({ origemTipo: f.origemTipo, classeDeclarada: f.classeDeclarada, chave })
      if (estrutural !== null) return { classe: estrutural, regra: `ativos:estrutural:${estrutural}` }
      if (/\bprevidenc/.test(dobrar(f.nome || chave))) return { classe: 'previdencia', regra: 'ativos:nome-declara-previdencia' }
      return null
    }
    case 'posicao-btg': {
      const estrutural = classeEstruturalDaPosicao({ origemTipo: f.origemTipo, classeDeclarada: f.classeDeclarada, chave })
      if (estrutural !== null) return { classe: estrutural, regra: `btg:estrutural:${estrutural}` }
      if (f.classeDeclarada === 'Fundos Listados' && /^fii\b/.test(dobrar(f.nome))) return { classe: 'fii', regra: 'btg:fundos-listados+fii-no-nome' }
      return null
    }
    case 'posicao-btg-renda-fixa': {
      if (f.classeDeclarada === null || f.taxa === null) return null
      const classe = classeEstruturalDaChave(`${f.classeDeclarada} ${f.taxa}`)
      return classe === null ? null : { classe, regra: `btg-rf:banner+taxa:${classe}` }
    }
    case 'posicao-btg-fundos': {
      const nome = dobrar(f.nome || chave)
      if (/\bdi\b/.test(nome) && /\bfirf/.test(nome)) return { classe: 'fundo-di', regra: 'btg-fundos:di+firf' }
      if (/\bprevidenc/.test(nome)) return { classe: 'previdencia', regra: 'btg-fundos:nome-declara-previdencia' }
      return null
    }
    case 'posicao-xp': {
      const estrutural = classeEstruturalDaPosicao({ origemTipo: f.origemTipo, classeDeclarada: f.classeDeclarada, chave })
      if (estrutural !== null) return { classe: estrutural, regra: `xp:estrutural:${estrutural}` }
      if (f.classeDeclarada !== null && dobrar(f.classeDeclarada) === 'alternativos') return { classe: 'alternativo', regra: 'xp:classe-alternativos' }
      return null
    }
    default:
      return null
  }
}

export interface EntradaProva {
  id: number
  familia: FamiliaFonte
  /** Código B3 inteiro (identificador forte entre fontes) ou `null` — nunca um nome. */
  chaveForte: string | null
  propria: ProvaPropria | null
  /**
   * Confirmação da MESMA linha por outra família de documento, já pareada com rigor (código, titular, mês, tipo, posição e quantidade; ver `conferencia-opcoes-btg.ts`).
   * Só vale junto de uma prova própria: a outra fonte confirma a classe, não a cria.
   */
  corroboracao?: { familia: FamiliaFonte; regra: string }
}

export type ResultadoProva =
  | {
      status: 'provada'
      classe: ClasseProvada
      /** `duas-fontes`: ao menos duas famílias de documento provam a MESMA classe, cada uma pela sua própria linha. `uma-fonte`: só uma prova. */
      forca: 'duas-fontes' | 'uma-fonte'
      /** `propria`: a linha tem a prova. `mesmo-codigo`: a prova vem de outra fonte do MESMO código B3 (identidade forte). */
      via: 'propria' | 'mesmo-codigo'
      regras: string[]
    }
  | { status: 'conflito'; classes: ClasseProvada[] }
  | { status: 'sem-prova' }

/**
 * Consolida as provas por ativo: só o código B3 inteiro agrupa fontes diferentes; qualquer outra linha é um grupo próprio. Duas classes provadas diferentes no mesmo
 * ativo = conflito (todas as linhas do ativo), nunca desempate silencioso.
 */
export function consolidarProvas(entradas: readonly EntradaProva[]): Map<number, ResultadoProva> {
  const grupos = new Map<string, EntradaProva[]>()
  for (const e of entradas) {
    const chave = e.chaveForte !== null ? `forte:${e.chaveForte}` : `linha:${e.id}`
    grupos.set(chave, [...(grupos.get(chave) ?? []), e])
  }
  const saida = new Map<number, ResultadoProva>()
  for (const membros of grupos.values()) {
    const proprias = membros.filter((m) => m.propria !== null)
    const classes = [...new Set(proprias.map((m) => m.propria!.classe))]
    for (const m of membros) {
      if (classes.length === 0) saida.set(m.id, { status: 'sem-prova' })
      else if (classes.length > 1) saida.set(m.id, { status: 'conflito', classes })
      else {
        const confirmacoes = membros.filter((x) => x.propria !== null && x.corroboracao !== undefined).map((x) => x.corroboracao!)
        const familiasQueProvam = new Set([...proprias.map((p) => p.familia), ...confirmacoes.map((c) => c.familia)])
        saida.set(m.id, {
          status: 'provada',
          classe: classes[0]!,
          forca: familiasQueProvam.size >= 2 ? 'duas-fontes' : 'uma-fonte',
          via: m.propria !== null ? 'propria' : 'mesmo-codigo',
          regras: [...new Set([...proprias.map((p) => p.propria!.regra), ...confirmacoes.map((c) => c.regra)])]
        })
      }
    }
  }
  return saida
}

/** Identificador forte entre fontes: o mesmo critério de `identificarAtivo` (código B3 inteiro), senão `null` — nunca um nome. */
export function chaveForteDe(chaveObservada: string, origemTipo: string): string | null {
  const i = identificarAtivo(chaveObservada, origemTipo)
  return i.tipo === 'forte' && i.codigoNormalizado !== '' ? i.codigoNormalizado : null
}
