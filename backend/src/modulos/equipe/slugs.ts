// Os endereços amigáveis (docs/levantamento/backend-parte-1.md, 4.3): o
// slug da clínica (/clinica/<slug>) e o username do profissional
// (perfis.io/<username>). Funções puras; quem confere se o endereço está
// livre é o SlugsService.

const ACENTOS = /[̀-ͯ]/g;

/** O texto em slug: sem acento, "&" vira "e", só [a-z0-9-], até 70 caracteres (slugificar, S:471). */
export function slugificar(texto: string | null | undefined): string {
  return String(texto ?? '')
    .normalize('NFD')
    .replace(ACENTOS, '')
    .toLowerCase()
    .replace(/&/g, ' e ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70)
    .replace(/-+$/, '');
}

/** Os endereços que o PerFisio usa e nenhum profissional pega (S:1572–1577). */
export const SLUGS_RESERVADOS: ReadonlySet<string> = new Set([
  'api',
  'assets',
  'admin',
  'app',
  'www',
  'login',
  'entrar',
  'sair',
  'cadastro',
  'registro',
  'conta',
  'contas',
  'perfisio',
  'perfis',
  'perfil',
  'perfil-curto',
  'fisioterapeuta',
  'fisioterapeutas',
  'fisio',
  'clinica',
  'clinicas',
  'blog',
  'planos',
  'precos',
  'agenda',
  'agendar',
  'reserva',
  'reservas',
  'suporte',
  'ajuda',
  'contato',
  'sobre',
  'termos',
  'privacidade',
  'sitemap',
  'robots',
  'favicon',
  'verificar-email',
  'nova-senha',
  'descadastro',
  'cidade',
  'cidades',
  'busca',
  'buscar',
  'site',
  'novo',
  'nova',
  'editar',
  'config',
  'configuracoes',
  'dashboard',
  'vaga',
  'vagas',
  'candidatura',
  'candidaturas',
  'curso',
  'cursos',
  'inscricao',
  'loja',
]);

export const USERNAME_MINIMO = 3;
export const USERNAME_MAXIMO = 40;

/**
 * O username como a pessoa digitou, conferido (validarUsername, S:1579): de 3
 * a 40 caracteres em [a-z0-9-], sem hífen nas pontas nem repetido, fora dos
 * reservados. Devolve o slug ou a frase do problema.
 */
export function validarUsername(bruto: unknown): { slug: string } | { erro: string } {
  const slug = String(bruto ?? '')
    .trim()
    .toLowerCase();
  if (slug.length < USERNAME_MINIMO || slug.length > USERNAME_MAXIMO) return { erro: 'Use de 3 a 40 caracteres' };
  if (!/^[a-z0-9-]+$/.test(slug)) return { erro: 'Use só letras sem acento, números e hífen' };
  if (slug.startsWith('-') || slug.endsWith('-') || slug.includes('--')) {
    return { erro: 'O hífen não pode ficar no começo, no fim nem repetido' };
  }
  if (SLUGS_RESERVADOS.has(slug)) return { erro: 'Este endereço é reservado pelo PerFisio' };
  return { slug };
}

/**
 * A base do username gerado do nome: cabe o sufixo "-NN" nos 40 caracteres, e
 * o nome curto demais ("Al") ganha "-fisio" para chegar aos 3.
 */
export function baseDoUsername(nome: string): string {
  const base = slugificar(nome)
    .slice(0, USERNAME_MAXIMO - 4)
    .replace(/-+$/, '');
  if (base.length >= USERNAME_MINIMO) return base;
  return base ? `${base}-fisio` : 'fisio';
}

/** A base do slug da clínica (até 70, com espaço para o sufixo); sem letras, "clinica". */
export function baseDoSlugDaClinica(nome: string): string {
  return slugificar(nome).slice(0, 64).replace(/-+$/, '') || 'clinica';
}

/** As candidatas em ordem: a base, depois base-2, base-3... (slugUnico, S:478). */
export function* candidatas(base: string): Generator<string> {
  yield base;
  for (let n = 2; ; n++) yield `${base}-${n}`;
}
