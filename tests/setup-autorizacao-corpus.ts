// Integração e golden: parte das suítes lê `documentos-reais/**`. Sem a autorização operacional explícita (frase exata em AUREON_AUTORIZACAO_CORPUS) o corpus fica INVISÍVEL
// ao processo de teste (existsSync = falso, leitura recusada): os casos de corpus viram skip explícito e os sintéticos seguem. Com a frase, nada é bloqueado.
import { FRASE_AUTORIZACAO_CORPUS } from '../app/application/politica-ambiente-execucao'
import { instalarGuardaCorpus } from './helpers/guarda-corpus'

instalarGuardaCorpus({ raizProjeto: process.cwd(), modo: process.env['AUREON_AUTORIZACAO_CORPUS'] === FRASE_AUTORIZACAO_CORPUS ? 'autorizado' : 'bloqueado' })
