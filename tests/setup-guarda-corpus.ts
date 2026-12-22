// Suítes unitárias/renderer são SINTÉTICAS: qualquer leitura de `documentos-reais/**` é recusada no nível do `fs` (ver tests/helpers/guarda-corpus.ts).
// Integração e golden com corpus são suítes separadas, com autorização operacional própria, e NÃO carregam esta guarda.
import { instalarGuardaCorpus } from './helpers/guarda-corpus'

instalarGuardaCorpus({ raizProjeto: process.cwd(), modo: 'bloqueado' })
