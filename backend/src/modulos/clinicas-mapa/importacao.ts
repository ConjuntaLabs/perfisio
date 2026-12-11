import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { sql } from 'kysely';
import type { BancoService } from '../../infra/banco/banco.service.js';
import { urlValida } from '../../infra/campos/valores.js';
import { slugificar } from '../equipe/slugs.js';

// A importação do diretório de clínicas (o `main` do antigo: 3e19717, bae5ae8,
// d84a0bf, 937f503), agora um comando de operação (npm run
// importar:clinicas-mapa), nunca na subida da API: 23 mil linhas atrasariam o
// healthcheck, e a importação é decisão de quem opera.
//
// - A chave é o place_id do Google: reimportar atualiza o que mudou e não
//   duplica; a ficha nunca some (no máximo fica oculta), e um arquivo com
//   fichas novas só acrescenta. O que a equipe e a clínica fizeram (o slug, a
//   situação, o claim, o funil) não muda na reimportação.
// - O nome sem conteúdo ("-", ".", "0") nasce oculto (bae5ae8): ficaria em
//   primeiro na ordem alfabética. O superadmin pode mostrar de novo, e a
//   reimportação não esconde outra vez.
// - As categorias que vieram em inglês entram traduzidas (d84a0bf).
// - Cada campo é limpo antes de entrar (sem < e >, sem caractere de
//   controle, no tamanho da coluna): o arquivo é de terceiros.

export const TIPOS_DO_MAPA = ['clinica', 'profissional', 'pilates', 'quiropraxia', 'osteopatia', 'outro'] as const;

/** As categorias conhecidas que a listagem trouxe em outra língua (CATEGORIA_PT, d84a0bf e 919c68d) */
export const CATEGORIAS_EM_PORTUGUES: Readonly<Record<string, string>> = {
  'Physical therapy clinic': 'Clínica de fisioterapia',
  'Physical therapist': 'Fisioterapeuta',
  'Pilates studio': 'Estúdio de pilates',
  'Rehabilitation center': 'Centro de reabilitação',
  Chiropractor: 'Quiropraxia',
  Osteopath: 'Osteopatia',
  'Medical clinic': 'Clínica médica',
  'Specialized clinic': 'Clínica especializada',
  'Massage therapist': 'Massoterapia',
  'Acupuncture clinic': 'Acupuntura',
  'Sports massage therapist': 'Massagem esportiva',
  Physiatrist: 'Fisiatria',
  'Orthopedic clinic': 'Clínica ortopédica',
  'Wellness center': 'Centro de bem-estar',
  Gym: 'Academia',
  // A cauda longa (919c68d): uma ou duas fichas de cada, mas todas aparecem no cartão
  'Physiotherapy equipment supplier': 'Fornecedor de equipamentos de fisioterapia',
  'Sports medicine clinic': 'Clínica de medicina esportiva',
  'Pediatric clinic': 'Clínica pediátrica',
  'Ophthalmology clinic': 'Clínica oftalmológica',
  'Eye care center': 'Centro oftalmológico',
  'Skin care clinic': 'Clínica de cuidados com a pele',
  'Hair transplantation clinic': 'Clínica de transplante de cabelo',
  "Women's health clinic": 'Clínica de saúde da mulher',
  'Community health center': 'Centro de saúde comunitário',
  'Child health care center': 'Centro de saúde infantil',
  'Medical diagnostic imaging center': 'Centro de diagnóstico por imagem',
  'Medical Center': 'Centro médico',
  'Medical group': 'Grupo médico',
  'Medical office': 'Consultório médico',
  'Medical spa': 'Spa médico',
  'Massage spa': 'Spa de massagem',
  'Health resort': 'Spa de saúde',
  'Health and beauty shop': 'Loja de saúde e beleza',
  'Health consultant': 'Consultor de saúde',
  'Health counselor': 'Orientação em saúde',
  'Home health care service': 'Atendimento domiciliar',
  'Mental health clinic': 'Clínica de saúde mental',
  'Mental health service': 'Serviço de saúde mental',
  'Nursing practice': 'Serviço de enfermagem',
  'Nurse practitioner': 'Enfermagem',
  'Orthotics & prosthetics service': 'Órteses e próteses',
  'Hypnotherapy service': 'Hipnoterapia',
  'Dental clinic': 'Clínica odontológica',
  'Dental implants periodontist': 'Periodontia e implantes',
  Dentist: 'Dentista',
  Doctor: 'Médico',
  Psychologist: 'Psicólogo',
  Psycholoog: 'Psicólogo',
  'Child psychologist': 'Psicólogo infantil',
  Neuropsychologist: 'Neuropsicólogo',
  Psychotherapist: 'Psicoterapeuta',
  Ophthalmologist: 'Oftalmologista',
  Endocrinologist: 'Endocrinologista',
  Nutritionist: 'Nutricionista',
  Veterinarian: 'Veterinário',
  Acupuncturist: 'Acupunturista',
  Acupunctor: 'Acupunturista',
  Kinesiotherapist: 'Cinesioterapeuta',
  Fisioterapista: 'Fisioterapeuta',
  'Beauty salon': 'Salão de beleza',
  'Dance school': 'Escola de dança',
  University: 'Universidade',
  'Cultural center': 'Centro cultural',
  'Shopping center': 'Centro comercial',
  Store: 'Loja',
  'Auto repair shop': 'Oficina mecânica',
  // Rótulos genéricos do Google que escaparam para o meio das clínicas
  attractions: 'Ponto turístico',
  Pagoda: 'Templo',
};

/** Os 26 estados e o DF (a UF fora da lista fica nula) */
export const UFS: ReadonlySet<string> = new Set(
  'AC AL AM AP BA CE DF ES GO MA MG MS MT PA PB PE PI PR RJ RN RO RR RS SC SE SP TO'.split(' '),
);

/** O arquivo do diretório dentro da imagem e do backend (o mesmo de server/dados no antigo) */
export const ARQUIVO_DO_MAPA = 'dados/clinicas-mapa.csv.gz';

const LOTE = 500;

/**
 * O nome sem conteúdo (esconderFichasSemNome, bae5ae8): menos de 3 letras ou
 * números e menos de 4 caracteres ("-", ".", "0", "A").
 */
export function nomeSemConteudo(nome: string): boolean {
  return Array.from(nome.replace(/[^\p{L}\p{N}]/gu, '')).length < 3 && Array.from(nome.trim()).length < 4;
}

/** O CSV do arquivo (analisarCsv do `main`): aspas duplas e vírgula; linha com colunas a mais ou a menos sai */
export function analisarCsv(texto: string): Array<Record<string, string>> {
  const linhas: string[][] = [];
  let campo = '';
  let atual: string[] = [];
  let entreAspas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (entreAspas) {
      if (c === '"' && texto[i + 1] === '"') {
        campo += '"';
        i++;
      } else if (c === '"') entreAspas = false;
      else campo += c;
    } else if (c === '"') entreAspas = true;
    else if (c === ',') {
      atual.push(campo);
      campo = '';
    } else if (c === '\n') {
      atual.push(campo);
      linhas.push(atual);
      atual = [];
      campo = '';
    } else if (c !== '\r') campo += c;
  }
  if (campo || atual.length) {
    atual.push(campo);
    linhas.push(atual);
  }
  const cabecalho = linhas.shift() ?? [];
  return linhas
    .filter((l) => l.length === cabecalho.length)
    .map((l) => Object.fromEntries(cabecalho.map((c, i) => [c, l[i] ?? ''])));
}

/** O texto limpo para a coluna: aparado, sem < e >, sem caractere de controle, cortado; vazio = null */
function limpo(valor: string | undefined, maximo: number): string | null {
  const texto = Array.from(
    (valor ?? '')
      .replace(/[\p{Cc}<>]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
    .slice(0, maximo)
    .join('')
    .trim();
  return texto || null;
}

function coordenada(valor: string | undefined, limite: number): number | null {
  const n = Number(valor);
  return valor && Number.isFinite(n) && Math.abs(n) <= limite ? Math.round(n * 1e7) / 1e7 : null;
}

/** A ficha do arquivo, nas regras da tabela; sem place_id ou sem nome, null */
export interface FichaDoArquivo {
  place_id: string;
  nome: string;
  tipo: string;
  categoria: string | null;
  endereco: string | null;
  rua: string | null;
  bairro: string | null;
  cidade: string | null;
  uf: string | null;
  cep: string | null;
  telefone: string | null;
  site: string | null;
  lat: number | null;
  lng: number | null;
}

export function fichaDoArquivo(l: Record<string, string>): FichaDoArquivo | null {
  const placeId = (l['place_id'] ?? '').trim();
  const nome = limpo(l['nome'], 300);
  if (!/^[A-Za-z0-9_-]{6,200}$/.test(placeId) || !nome) return null;
  const categoria = limpo(l['categoria'], 120);
  const cidade = limpo(l['cidade'], 120);
  const uf = (l['uf'] ?? '').trim().toUpperCase();
  const cep = (l['cep'] ?? '').replace(/\D/g, '');
  const telefone = (l['telefone'] ?? '').replace(/\D/g, '');
  const site = (l['site'] ?? '').trim();
  const tipo = (l['tipo'] ?? '').trim();
  return {
    place_id: placeId,
    nome,
    tipo: (TIPOS_DO_MAPA as readonly string[]).includes(tipo) ? tipo : 'outro',
    categoria: categoria ? (CATEGORIAS_EM_PORTUGUES[categoria] ?? categoria) : null,
    endereco: limpo(l['endereco'], 400),
    rua: limpo(l['rua'], 300),
    bairro: limpo(l['bairro'], 120),
    cidade: cidade && /^[^/]+\/[A-Z]{2}$/.test(cidade) ? cidade : null,
    uf: UFS.has(uf) ? uf : null,
    cep: /^\d{8}$/.test(cep) ? cep : null,
    telefone: /^\d{8,13}$/.test(telefone) ? telefone : null,
    site: site.length <= 600 && urlValida(site, false) ? site : null,
    lat: coordenada(l['lat'], 90),
    lng: coordenada(l['lng'], 180),
  };
}

/** O slug da ficha nova (do nome e da cidade, como no `main`), único com -2, -3... */
function slugNovo(f: FichaDoArquivo, usados: Set<string>): string {
  const base =
    slugificar(`${f.nome} ${(f.cidade ?? '').replace('/', ' ')}`)
      .slice(0, 70)
      .replace(/-+$/, '') || 'clinica';
  let slug = base;
  for (let n = 2; usados.has(slug); n++) slug = `${base}-${n}`;
  usados.add(slug);
  return slug;
}

export interface ResultadoDaImportacao {
  /** As linhas que o arquivo trouxe com place_id e nome */
  lidas: number;
  /** Sem place_id, sem nome, ou com o place_id repetido no arquivo */
  ignoradas: number;
  novas: number;
  /** Já existiam e mudou algum dado */
  atualizadas: number;
  /** As novas que nasceram ocultas (o nome sem conteúdo) */
  ocultas: number;
  /** As que já estavam no banco com a categoria em inglês */
  traduzidas: number;
}

const COLUNAS_DE_DADO = [
  'nome',
  'tipo',
  'categoria',
  'endereco',
  'rua',
  'bairro',
  'cidade',
  'uf',
  'cep',
  'telefone',
  'site',
  'lat',
  'lng',
] as const;

/**
 * Lê o arquivo (CSV em gzip) e acerta o diretório com ele, no escopo da
 * plataforma, numa transação. Idempotente: rodar de novo com o mesmo arquivo
 * não muda nada.
 */
export async function importarClinicasMapa(banco: BancoService, caminho: string): Promise<ResultadoDaImportacao> {
  const texto = gunzipSync(await readFile(caminho)).toString('utf8');
  const brutas = analisarCsv(texto);
  return banco.comoPlataforma('comando:importar-clinicas-mapa', async () => {
    const db = banco.db();
    const existentes = await db.selectFrom('clinicas_mapa').select(['place_id', 'slug']).execute();
    const noBanco = new Set(existentes.map((e) => e.place_id));
    const usados = new Set(existentes.map((e) => e.slug.toLowerCase()));
    const vistos = new Set<string>();
    const novas: Array<FichaDoArquivo & { slug: string; status: string }> = [];
    const conhecidas: FichaDoArquivo[] = [];
    let ignoradas = 0;
    for (const bruta of brutas) {
      const ficha = fichaDoArquivo(bruta);
      if (!ficha || vistos.has(ficha.place_id)) {
        ignoradas++;
        continue;
      }
      vistos.add(ficha.place_id);
      if (noBanco.has(ficha.place_id)) conhecidas.push(ficha);
      else
        novas.push({
          ...ficha,
          slug: slugNovo(ficha, usados),
          status: nomeSemConteudo(ficha.nome) ? 'oculta' : 'nova',
        });
    }

    let inseridas = 0;
    for (let i = 0; i < novas.length; i += LOTE) {
      const r = await db
        .insertInto('clinicas_mapa')
        .values(novas.slice(i, i + LOTE))
        .onConflict((oc) => oc.column('place_id').doNothing())
        .executeTakeFirst();
      inseridas += Number(r.numInsertedOrUpdatedRows ?? 0n);
    }

    // As que já existiam: só os dados da listagem, e só quando mudou algo (o
    // carimbo de atualização não anda à toa)
    let atualizadas = 0;
    for (let i = 0; i < conhecidas.length; i += LOTE) {
      const valores = conhecidas.slice(i, i + LOTE).map(
        (f) =>
          sql`(${f.place_id}::text, ${f.nome}::text, ${f.tipo}::text, ${f.categoria}::text, ${f.endereco}::text,
               ${f.rua}::text, ${f.bairro}::text, ${f.cidade}::text, ${f.uf}::text, ${f.cep}::text,
               ${f.telefone}::text, ${f.site}::text, ${f.lat}::numeric, ${f.lng}::numeric)`,
      );
      const colunas = sql.join(COLUNAS_DE_DADO.map((c) => sql.ref(`m.${c}`)));
      const novas = sql.join(COLUNAS_DE_DADO.map((c) => sql.ref(`v.${c}`)));
      const r = await sql`
        update clinicas_mapa m
           set ${sql.join(COLUNAS_DE_DADO.map((c) => sql`${sql.id(c)} = ${sql.ref(`v.${c}`)}`))}
          from (values ${sql.join(valores)})
               as v (place_id, nome, tipo, categoria, endereco, rua, bairro, cidade, uf, cep, telefone, site, lat, lng)
         where m.place_id = v.place_id and (${colunas}) is distinct from (${novas})`.execute(db);
      atualizadas += Number(r.numAffectedRows ?? 0n);
    }

    // As categorias em inglês que já estavam no banco (de uma importação de antes)
    let traduzidas = 0;
    for (const [ingles, portugues] of Object.entries(CATEGORIAS_EM_PORTUGUES)) {
      const r = await db
        .updateTable('clinicas_mapa')
        .set({ categoria: portugues })
        .where('categoria', '=', ingles)
        .executeTakeFirst();
      traduzidas += Number(r.numUpdatedRows);
    }

    return {
      lidas: vistos.size,
      ignoradas,
      novas: inseridas,
      atualizadas,
      ocultas: novas.filter((n) => n.status === 'oculta').length,
      traduzidas,
    };
  });
}
