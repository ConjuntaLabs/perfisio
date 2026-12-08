// Os eventos do webhook e o desfecho de cada tratador (docs/desenho.md, 4,
// P5, "Processamento do webhook"). O registro de tratadores é o
// StripeService.aoEvento: a P5 registra a assinatura; a P6, a loja e os cursos.

/** O evento como chega no corpo do webhook (só os campos que a API lê) */
export interface EventoDaStripe {
  id: string;
  type: string;
  /** Segundos desde 1970 */
  created: number;
  livemode?: boolean;
  data: { object: Record<string, unknown> };
}

/** O que fica em `stripe_eventos.resultado` */
export type ResultadoDoEvento = 'processado' | 'ignorado' | 'divergente';

export type DetalhesDoEvento = Record<string, string | number | boolean | null>;

/**
 * O que um tratador fez. `divergente` é a divergência esperada (o cliente que
 * não é o da clínica, o valor que não confere): não é exceção, o evento fica
 * gravado e a resposta é 200. Os `detalhes` levam ids e o motivo, nunca o
 * payload nem dado pessoal.
 */
export interface DesfechoDoEvento {
  resultado: ResultadoDoEvento;
  detalhes?: DetalhesDoEvento;
}

/**
 * Um tratador: roda dentro da transação do webhook, no escopo da plataforma
 * (`BancoService.db()`), e pode ler da Stripe. Devolve undefined quando o
 * evento não é com ele (o `checkout.session.completed` da loja, para o
 * tratador da assinatura). Uma exceção desfaz tudo e o webhook responde 500:
 * a Stripe reenvia (R24).
 */
export type TratadorDeEvento = (evento: EventoDaStripe) => Promise<DesfechoDoEvento | undefined>;

const PESO: Record<ResultadoDoEvento, number> = { ignorado: 0, processado: 1, divergente: 2 };

/**
 * O desfecho do evento a partir dos tratadores do tipo: a divergência vence o
 * processado, que vence o ignorado; sem tratador nenhum que se ocupou dele,
 * `ignorado`. Os detalhes se juntam, na ordem dos tratadores.
 */
export function combinarDesfechos(desfechos: ReadonlyArray<DesfechoDoEvento | undefined>): DesfechoDoEvento {
  const validos = desfechos.filter((d): d is DesfechoDoEvento => d !== undefined);
  if (validos.length === 0) return { resultado: 'ignorado', detalhes: { motivo: 'sem_tratador' } };
  const resultado = validos.reduce<ResultadoDoEvento>(
    (atual, d) => (PESO[d.resultado] > PESO[atual] ? d.resultado : atual),
    'ignorado',
  );
  const detalhes = Object.assign({}, ...validos.map((d) => d.detalhes ?? {})) as DetalhesDoEvento;
  return { resultado, detalhes };
}

const ID_DO_EVENTO = /^evt_[A-Za-z0-9_]{1,250}$/;
const TIPO_DO_EVENTO = /^[a-z0-9_.]{1,100}$/;

/** O corpo (já com a assinatura conferida) como evento; null se não tem a forma de um */
export function lerEvento(corpo: Buffer): EventoDaStripe | null {
  let json: unknown;
  try {
    json = JSON.parse(corpo.toString('utf8'));
  } catch {
    return null;
  }
  if (!json || typeof json !== 'object') return null;
  const e = json as Partial<EventoDaStripe>;
  const objeto = e.data && typeof e.data === 'object' ? (e.data as { object?: unknown }).object : undefined;
  if (
    typeof e.id !== 'string' ||
    !ID_DO_EVENTO.test(e.id) ||
    typeof e.type !== 'string' ||
    !TIPO_DO_EVENTO.test(e.type) ||
    typeof e.created !== 'number' ||
    !Number.isInteger(e.created) ||
    e.created <= 0 ||
    !objeto ||
    typeof objeto !== 'object' ||
    Array.isArray(objeto)
  ) {
    return null;
  }
  return {
    id: e.id,
    type: e.type,
    created: e.created,
    ...(typeof e.livemode === 'boolean' ? { livemode: e.livemode } : {}),
    data: { object: objeto as Record<string, unknown> },
  };
}
