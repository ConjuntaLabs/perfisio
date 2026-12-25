import type { AwsClient } from 'aws4fetch';

/**
 * As chaves de um balde S3 com o prefixo: ListObjectsV2, de 1.000 em 1.000.
 * O prefixo é montado pelo servidor. É a mesma para o privado (o fim de
 * contrato confere que nada da clínica ficou) e para o público (o que mora
 * sob o dono da chave sai com ele: o site excluído, a clínica expurgada).
 */
export async function listarChavesDoBalde(
  cliente: AwsClient,
  base: string,
  prefixo: string,
  quem: string,
): Promise<string[]> {
  const chaves: string[] = [];
  let continuacao: string | undefined;
  for (let pagina = 0; pagina < 1000; pagina++) {
    const url = new URL(`${base}/`);
    url.searchParams.set('list-type', '2');
    url.searchParams.set('prefix', prefixo);
    if (continuacao) url.searchParams.set('continuation-token', continuacao);
    const resposta = await cliente.fetch(url.toString(), { method: 'GET', signal: AbortSignal.timeout(15_000) });
    if (!resposta.ok) throw new Error(`${quem} recusou a listagem (${resposta.status})`);
    const xml = await resposta.text();
    for (const achado of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) chaves.push(desescaparXml(achado[1] ?? ''));
    const truncada = /<IsTruncated>true<\/IsTruncated>/.test(xml);
    continuacao = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1];
    if (!truncada || !continuacao) break;
    continuacao = desescaparXml(continuacao);
  }
  return chaves;
}

function desescaparXml(texto: string): string {
  return texto
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}
