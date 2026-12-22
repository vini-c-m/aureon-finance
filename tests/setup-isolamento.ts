// Integração e golden rodam ISOLADOS da configuração privada do desenvolvedor (`.aureon-local`): a carga de referências não cai no projeto por acidente.
// Cenários que exigem a referência específica a pedem de forma explícita (`tests/helpers/referencia-privada.ts`).
process.env['AUREON_SEM_CONFIG_PROJETO'] = 'true'
