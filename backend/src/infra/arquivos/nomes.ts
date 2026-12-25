/**
 * O nome que a pessoa deu ao arquivo, sem caminho nem caractere de controle.
 * Quando não sobra nada, `semNome.extensao`: quem chama sempre escolhe (o exame
 * do paciente pode ser "anexo", o documento dos módulos é "arquivo"), para nenhum
 * fluxo herdar em silêncio o nome de outro.
 */
export function nomeLimpo(original: string, extensao: string, semNome: string): string {
  const base = (original.split(/[\\/]/).pop() ?? '').replace(/[\p{Cc}"<>]/gu, '').trim();
  const nome = base.slice(-120) || `${semNome}.${extensao}`;
  return nome;
}

// Os caracteres invisíveis que invertem a direção do texto ("fdp.exe" ao
// contrário parece "exe.pdf")
const DIRECAO = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const MESMA_EXTENSAO: Record<string, string[]> = { jpg: ['jpg', 'jpeg'], heic: ['heic', 'heif'] };

/**
 * O nome com que um documento conferido pelo conteúdo é guardado e baixado:
 * o nome limpo, sem inversão de direção, terminando sempre na extensão do
 * tipo conferido. "nota.html" com conteúdo de XML fica "nota.html.xml": quem
 * baixa abre no programa do tipo, nunca no navegador (o mesmo para um CSV
 * chamado ".bat" ou ".rtf").
 */
export function nomeDoDocumento(original: string, extensao: string): string {
  const nome = nomeLimpo(original.replace(DIRECAO, ''), extensao, 'arquivo');
  const atual = nome.includes('.') ? nome.slice(nome.lastIndexOf('.') + 1).toLowerCase() : '';
  return (MESMA_EXTENSAO[extensao] ?? [extensao]).includes(atual) ? nome : `${nome}.${extensao}`;
}
