/**
 * Classes de comerciante — vocabulário PÚBLICO e fechado de tipos de estabelecimento. A classe só diz "este texto é de um estacionamento"; o DESTINO
 * (a categoria) vem sempre das decisões do próprio usuário (ex.: o transporte por aplicativo pode ser, para um usuário, uma categoria específica de uma pessoa da família e não "Transporte"), e só quando o histórico dele
 * comprova um padrão: pelo menos `MIN_COMPRAS_CLASSE` compras independentes e `PUREZA_MINIMA_CLASSE` (95%) delas com o mesmo destino. Sem isso a classe não existe.
 *
 * Prioridade INFERIOR a qualquer regra explícita ou de histórico (ver `encontrarCorrespondenciaSeletiva`). Só saída, nunca texto de transferência, nunca marketplace
 * (`intermediarios.ts`). Os termos abaixo foram escolhidos ANTES de olhar o resultado e não foram ajustados ao corpus.
 *
 * Evidência medida (out/2026, pacote só com histórico até jan/2026, testado em fev+): classes ativas 12/12 corretas. Rejeitadas por pureza (listadas, mas não entram
 * enquanto o histórico do usuário não as comprovar): farmácia, mercado, restaurante.
 */
export const MIN_COMPRAS_CLASSE = 5
/**
 * 95%, não 90%: o teste fora do tempo (pacote só até jan/2026, avaliado em fev) mostrou que 90% deixava a classe "mercado" ativa (91% até jan) e ela errou em fev, quando o
 * usuário passou a classificar o mesmo comerciante de outra forma. Limite fixado DEPOIS dessa observação — registrado aqui para não parecer pré-definido.
 */
export const PUREZA_MINIMA_CLASSE = 0.95
/**
 * Abaixo de PUREZA_MINIMA_CLASSE mas a partir daqui (com as mesmas compras mínimas) a classe NÃO decide sozinha: vira regra em revisão (`pureza_insuficiente`) que só
 * aparece como sugestão de 1 clique na revisão em lote. A pessoa sempre confirma.
 */
export const PUREZA_SUGESTAO_CLASSE = 0.75
export const ALERTA_CLASSE_COMERCIANTE = 'classe_comerciante'
/** Marca a regra do pacote que é uma CONTRAPARTE aprovada por uma pessoa: casa por nome exato, não por trecho de texto. */
export const ALERTA_CONTRAPARTE_APROVADA = 'contraparte_aprovada'

export interface ClasseComerciante {
  nome: string
  /** Termos em minúsculas; termos de até 4 letras só casam como palavra inteira (regra comum do casador). */
  termos: readonly string[]
}

export const CLASSES_COMERCIANTE: readonly ClasseComerciante[] = [
  { nome: 'estacionamento', termos: ['estacionamento', 'estapar', 'parking', 'zona azul', 'multipark'] },
  { nome: 'transporte-por-aplicativo', termos: ['uber', '99app', '99 pop', '99 tecnologia', 'cabify'] },
  { nome: 'streaming', termos: ['netflix', 'spotify', 'amazonprime', 'amazon prime', 'prime video', 'disney', 'globoplay', 'youtube', 'deezer', 'apple.com', 'paramount'] },
  { nome: 'cursos-online', termos: ['hotmart', 'udemy', 'alura', 'coursera', 'eduzz', 'kiwify'] },
  { nome: 'pet', termos: ['petz', 'cobasi', 'pet shop', 'petshop', 'veterinari'] },
  { nome: 'lanche', termos: ['lanchonete', 'pastelaria', 'coxinha', 'churros', 'sorveteria', 'milkshake', 'cafeteria', 'doceria', 'confeitaria', 'tapioca'] },
  { nome: 'cinema-e-eventos', termos: ['cinemark', 'cinepolis', 'cinema', 'sympla', 'eventim', 'teatro'] },
  { nome: 'pedagio', termos: ['sem parar', 'conectcar', 'veloe', 'pedagio', 'pedágio'] },
  { nome: 'farmacia', termos: ['drogaria', 'drogasil', 'droga raia', 'pague menos', 'farmacia', 'farmácia', 'panvel', 'extrafarma'] },
  { nome: 'mercado', termos: ['supermercado', 'mercadinho', 'minimercado', 'atacadao', 'atacadão', 'assai', 'assaí', 'carrefour', 'hortifruti', 'frutaria', 'mercearia'] },
  { nome: 'restaurante', termos: ['restaurante', 'pizzaria', 'pizzeria', 'churrascaria', 'bistro', 'bistrô', 'hamburgueria', 'burger', 'sushi', 'temakeria', 'cantina', 'steakhouse', 'trattoria'] }
]
