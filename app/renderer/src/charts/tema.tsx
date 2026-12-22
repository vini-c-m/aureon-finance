import type { ReactNode } from 'react'
import type { MovimentacaoIpc } from '../../../application/ipc-contract'

/**
 * Tema visual compartilhado dos gráficos (V3.1).
 * Espelha os tokens de `app.css` — duplicado aqui só porque atributos de
 * preenchimento SVG de algumas bibliotecas de gráfico nem sempre resolvem
 * `var(--...)` de forma confiável em tempo de render; mantenha os dois em
 * sincronia manualmente se a paleta mudar. Nunca usa verde para
 * significar "positivo" E "marca" ao mesmo tempo no mesmo gráfico — cada
 * gráfico de composição usa a rampa neutra (`CORES_COMPOSICAO`), nunca a
 * cor semântica de positivo/negativo.
 */

export const CORES_COMPOSICAO = ['#10b981', '#34d399', '#5eead4', '#6ee7b7', '#2dd4bf', '#99f6e4', '#3fa789', '#a7f3d0']

export const COR_POSITIVO = '#6adfa1'
export const COR_NEGATIVO = '#f87171'
export const COR_BORDA = '#212825'
export const COR_SUPERFICIE_ELEVADA = '#19231e'
export const COR_MARCA = '#009966'
export const COR_MARCA_FORTE = '#4ad496'

/**
 * Tooltip compartilhado (dark) — recebe conteúdo já resolvido pelo
 * chamador (nunca interpreta o dado aqui, só formata a caixa). Compatível
 * com a prop `content` de `<Tooltip>` do recharts.
 */
export function TooltipCaixa({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        background: COR_SUPERFICIE_ELEVADA,
        border: `1px solid ${COR_BORDA}`,
        borderRadius: 10,
        padding: '0.6rem 0.75rem',
        boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
        fontSize: '1rem',
        color: 'var(--cor-texto-corpo)',
        minWidth: 160
      }}
    >
      {children}
    </div>
  )
}

export function TooltipLinha({ rotulo, valor }: { rotulo: string; valor: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem' }}>
      <span style={{ color: 'var(--cor-texto-secundario)' }}>{rotulo}</span>
      <span style={{ color: 'var(--cor-texto-principal)', fontWeight: 600 }}>{valor}</span>
    </div>
  )
}

/** Modo "Ocultar valores" também some com o tooltip monetário do gráfico — evita reexibir número real ao passar o mouse. */
export function mascararAtivo(mascarar: (texto: string) => string): boolean {
  return mascarar('__sonda__') !== '__sonda__'
}

const MESES_ABREVIADOS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']

export function paraCentavos(valorDecimal: string): number {
  return Math.round(Number(valorDecimal) * 100)
}

/** Rótulo de valor abreviado para dentro de gráfico (ex.: "R$ 31k") — abaixo de R$1.000 mostra o
 * valor exato em vez de arredondar para "R$0k", que enganaria mais do que informaria. */
export function formatarValorAbreviado(centavos: number): string {
  const reais = centavos / 100
  if (reais < 1000) return `R$ ${Math.round(reais)}`
  return `R$ ${Math.round(reais / 1000)}k`
}

export interface MesEvolucao {
  rotulo: string
  chave: string
  ano: number
  mes: number
  entradasCentavos: number
  saidasCentavos: number
}

/**
 * Evolução mensal real (extraído de `Movimentacoes.tsx`, item 4-A/4-E, para reuso em Home —
 * ) — só meses com evidência real de data entre
 * os itens recebidos, nunca um mês/valor inventado. Fonte única: `movimentacoes.listar()`
 * (mesma IPC já usada por Despesas); nenhuma tela recalcula a regra de agrupamento por conta
 * própria, ambas chamam esta mesma função.
 *
 * Classificação por `fluxoFinanceiro` (contrato canônico, `app/domain/fluxo-financeiro.ts`),
 * NUNCA `direcaoObservada` (sinal cru) — correção de consistência pós-Fase 2: uma compra de
 * fatura de cartão (sinal positivo) entrava como "Entrada" neste gráfico antes desta correção,
 * mesmo sendo uma Saída econômica. Itens `excluido`/`ambiguo` nunca somam em nenhuma das duas
 * barras (mesmo princípio de `resumirFluxoFinanceiro`).
 *
 * `competenciaEfetiva` ("competência Itaú por vencimento"
 *  item 1/4) tem PRIORIDADE sobre `item.data` para decidir o MÊS do agrupamento — nunca
 * o contrário: `item.data` continua sendo a data real da compra (nunca sobrescrita), só o balde do
 * gráfico muda para compras Itaú com competência confirmada pelo vencimento da fatura.
 */
export function calcularEvolucaoMensal(itens: readonly MovimentacaoIpc[]): MesEvolucao[] {
  const porMes = new Map<string, { ano: number; mes: number; entradasCentavos: number; saidasCentavos: number }>()
  for (const item of itens) {
    let ano: number
    let mes: number
    if (item.competenciaEfetiva) {
      ano = item.competenciaEfetiva.ano
      mes = item.competenciaEfetiva.mes
    } else {
      const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(item.data)
      if (!match) continue
      ano = Number(match[1])
      mes = Number(match[2])
    }
    if (item.fluxoFinanceiro.tipo !== 'entrada' && item.fluxoFinanceiro.tipo !== 'saida') continue
    const chave = `${ano}-${String(mes).padStart(2, '0')}`
    const atual = porMes.get(chave) ?? { ano, mes, entradasCentavos: 0, saidasCentavos: 0 }
    const centavos = Math.abs(paraCentavos(item.valor))
    if (item.fluxoFinanceiro.tipo === 'entrada') atual.entradasCentavos += centavos
    else atual.saidasCentavos += centavos
    porMes.set(chave, atual)
  }
  return [...porMes.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([chave, v]) => ({ rotulo: `${MESES_ABREVIADOS[v.mes - 1]}/${String(v.ano).slice(2)}`, chave, ...v }))
}
