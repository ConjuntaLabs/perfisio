// O catálogo dos planos (PLANOS, S:618–635): a fonte da verdade do preço. Os
// Price da Stripe nascem sob demanda pelo `lookup_key` (StripeService.preco),
// como no antigo (precoStripe, S:639).

export type ChaveDoPlano = 'fisio' | 'social' | 'cursos';

export interface Plano {
  lookup: string;
  nome: string;
  descricao: string;
  centavos: number;
  unidade: string;
  tipo: 'licenca' | 'clinica';
}

export const PLANOS: Readonly<Record<ChaveDoPlano, Plano>> = {
  fisio: {
    lookup: 'perfisio_fisio_mensal',
    nome: 'PerFisio · por profissional',
    descricao: 'Agenda, prontuário eletrônico, CRM, financeiro e perfil no diretório.',
    centavos: 4000,
    unidade: 'por fisioterapeuta/mês',
    tipo: 'licenca',
  },
  social: {
    lookup: 'perfisio_social_mensal',
    nome: 'Redes sociais',
    descricao: 'Posts prontos todo mês para o Instagram da clínica, com aprovação pelo sistema.',
    centavos: 14900,
    unidade: 'por clínica/mês',
    tipo: 'clinica',
  },
  cursos: {
    lookup: 'perfisio_cursos_mensal',
    nome: 'Cursos',
    descricao: 'Crie cursos e workshops, venda as vagas online, faça a chamada e acompanhe a presença.',
    centavos: 9900,
    unidade: 'por clínica/mês',
    tipo: 'clinica',
  },
};

/** As consultas por mês do plano gratuito: só informativo, nada é bloqueado (L1 §4.7) */
export const LIMITE_GRATIS = 10;

/** Os status de assinatura que contam como viva (S:664); fora deles, a clínica fica `cancelado` */
export const STATUS_VIVOS: ReadonlySet<string> = new Set(['active', 'trialing', 'past_due']);

export interface PlanoNoCatalogo {
  chave: ChaveDoPlano;
  nome: string;
  descricao: string;
  centavos: number;
  unidade: string;
  tipo: string;
}

/** O catálogo público (S:2302), na ordem do antigo */
export function catalogo(): PlanoNoCatalogo[] {
  return (Object.keys(PLANOS) as ChaveDoPlano[]).map((chave) => {
    const p = PLANOS[chave];
    return { chave, nome: p.nome, descricao: p.descricao, centavos: p.centavos, unidade: p.unidade, tipo: p.tipo };
  });
}

/** O valor mensal em reais da assinatura viva (S:2331): licenças × fisio, mais os add-ons */
export function mensalidade(licencas: number, social: boolean, cursos: boolean): number {
  return (
    (licencas * PLANOS.fisio.centavos + (social ? PLANOS.social.centavos : 0) + (cursos ? PLANOS.cursos.centavos : 0)) /
    100
  );
}
