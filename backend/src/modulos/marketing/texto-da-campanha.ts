import type { Config } from '../../config/config.js';
import type { Cifra } from '../../infra/cripto/cripto.js';
import { iguaisEmTempoConstante } from '../../infra/cripto/cripto.js';
import { escaparHtml } from '../../infra/email/modelos.js';

// O texto da campanha e o link de descadastro (docs/desenho.md, 4, P4, rotas
// 28 e 29; R18). A tela manda texto puro (um <textarea>), com {{nome}} e
// {{clinica}}, como o antigo (S:2127). O texto todo é escapado antes de
// virar HTML, e os dois valores entram escapados: o nome "<script>" de um
// paciente sai como texto, nunca como marcação. As trocas usam função (não
// texto) como substituto: um "$&" no nome não vira padrão do replace (L2-18).

const NOME = /\{\{\s*nome\s*\}\}/gi;
const CLINICA = /\{\{\s*clinica\s*\}\}/gi;

/** O primeiro nome do paciente, como o antigo (`p.nome.split(' ')[0]`) */
export function primeiroNome(nome: string): string {
  return nome.trim().split(/\s+/)[0] ?? '';
}

/** O assunto com as trocas, em texto puro (o modelo o deixa numa linha só) */
export function assuntoDaCampanha(assunto: string, valores: { nome: string; clinica: string }): string {
  return assunto.replace(NOME, () => valores.nome).replace(CLINICA, () => valores.clinica);
}

/** O corpo em HTML seguro: o texto escapado, as trocas escapadas, as quebras de linha em <br> */
export function corpoDaCampanhaEmHtml(corpo: string, valores: { nome: string; clinica: string }): string {
  return escaparHtml(corpo)
    .replace(NOME, () => escaparHtml(valores.nome))
    .replace(CLINICA, () => escaparHtml(valores.clinica))
    .replace(/\r\n|\r|\n/g, '<br>');
}

/** O que o HMAC do link assina: a clínica e o e-mail, em minúsculas */
function mensagemDoDescadastro(clinicaId: string, email: string): string {
  return `descadastro:${clinicaId.toLowerCase()}:${email.trim().toLowerCase()}`;
}

export function assinaturaDoDescadastro(cifra: Cifra, clinicaId: string, email: string): string {
  return cifra.hmac(mensagemDoDescadastro(clinicaId, email));
}

export function descadastroConfere(cifra: Cifra, clinicaId: string, email: string, assinatura: string): boolean {
  return iguaisEmTempoConstante(assinaturaDoDescadastro(cifra, clinicaId, email), assinatura.toLowerCase());
}

/**
 * O link do rodapé (e do List-Unsubscribe): a página /descadastro do site
 * (o `front` a serve; ela chama POST /api/public/descadastro com c, e e h).
 * Sempre do SITE_URL, nunca do Host da requisição (R21).
 */
export function linkDeDescadastro(config: Config, cifra: Cifra, clinicaId: string, email: string): string {
  const base = config.SITE_URL.replace(/\/+$/, '');
  const parametros = new URLSearchParams({
    c: clinicaId,
    e: email.trim().toLowerCase(),
    h: assinaturaDoDescadastro(cifra, clinicaId, email),
  });
  return `${base}/descadastro?${parametros.toString()}`;
}
