import { createRoot } from 'react-dom/client'
import { Raiz } from './abertura/Raiz'
import { ehErroBancoOcupado } from '../../application/banco-ocupado'
import { instalarObservadorBancoOcupado } from './banco-ocupado/bancoOcupado'
import { instalarRepouso } from './desempenho/repouso'
import './app.css'
import './editorial.css'
import './consolidacao.css'
import './consolidacao-rodada2.css'
import './charts/charts.css'
import './home/home-v3.css'
import './performance/performance.css'
import './shell.css'
import './financeiro/financeiro.css'
import './movimentacoes/despesas.css'
import './despesas/despesas-ux.css'
import './patrimonio/patrimonio.css'
import './patrimonio/fluxo-renda.css'
import './pendencias/pendencias.css'
import './adicionar-documentos/documentos.css'
import './configuracoes/configuracoes.css'
import './tipografia.css' // tamanhos de campo e entrelinha
import './legibilidade.css'
import './painel-layout/grade-cartoes.css'
import './painel-layout/grade-cartoes.css' // revisão de legibilidade: estrutura para a tipografia maior
import './cards/brilho-cards.css' // cards: depois de todas as folhas de card, antes da camada dos botões
import './desempenho/repouso.css' // Pausa das animações CSS em repouso (!important: a ordem não importa)
import './liquid-glass.css' // por último: camada visual dos botões

// Banco ocupado: o aviso global cuida da mensagem; a rejeição já tratada não vira erro solto no console.
instalarObservadorBancoOcupado()
instalarRepouso() // Animações contínuas só quando alguém está olhando
window.addEventListener('unhandledrejection', (evento) => {
  if (ehErroBancoOcupado(evento.reason)) evento.preventDefault()
})

const container = document.getElementById('root')
if (!container) {
  throw new Error('Elemento #root nao encontrado.')
}

createRoot(container).render(<Raiz />)
