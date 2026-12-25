import { existsSync } from 'node:fs';
import { z } from 'zod';

// Lista separada por vírgula, sem itens vazios: "a, b,," vira ["a", "b"]
const lista = z
  .string()
  .default('')
  .transform((valor) =>
    valor
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );

// "1"/"true"/"sim" = ligado; o resto = desligado. z.coerce.boolean() trataria
// "0" e "false" como verdadeiros (string não vazia).
const booleano = (padrao: boolean) =>
  z
    .string()
    .optional()
    .transform((valor) => (valor === undefined || valor === '' ? padrao : /^(1|true|sim)$/i.test(valor)));

const urlDoPostgres = z.url({ protocol: /^postgres(ql)?$/ });

// Os meios de pagamento que o Checkout avulso da Stripe aceita aqui (P5, P6)
const METODOS_AVULSOS: readonly string[] = ['card', 'pix', 'boleto'];
// A chave da API da Stripe: secreta (sk_) ou restrita (rk_), de teste ou live
const CHAVE_DA_STRIPE = /^(sk|rk)_(test|live)_\S+$/;
const CHAVE_LIVE_DA_STRIPE = /^(sk|rk)_live_/;

// Host que só existe na máquina: num link de e-mail ou numa URL assinada,
// ele não abre para ninguém
const HOST_LOCAL = /^(localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\])$|\.localhost$/i;

/** O host da URL é local (localhost, 127.x, ::1, *.localhost)? URL que não se lê não é local. */
export function ehHostLocal(url: string): boolean {
  try {
    return HOST_LOCAL.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** A origem (esquema, host e porta) da URL; a URL que não se lê não tem origem. */
export function origemDe(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** O usuário de uma URL do Postgres (sem ler a senha); null se não der para ler. */
function usuarioDoPostgres(url: string): string | null {
  try {
    return decodeURIComponent(new URL(url).username) || null;
  } catch {
    return null;
  }
}

const esquema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    // Onde a API roda. NODE_ENV=production vale para a homologação e para a
    // produção (as duas no Dokploy, com as mesmas recusas); AMBIENTE diz qual
    // das duas, para o /api/saude e para o que muda entre elas.
    AMBIENTE: z.enum(['desenvolvimento', 'homologacao', 'producao']).default('desenvolvimento'),
    PORTA: z.coerce.number().int().positive().default(3200),

    // A API conecta com o papel da aplicação (pf_app): sem posse das tabelas e
    // sem BYPASSRLS. As migrations usam outro papel (DATABASE_URL_MIGRACOES).
    DATABASE_URL: urlDoPostgres,
    BANCO_POOL_MAX: z.coerce.number().int().positive().default(10),
    // O dono do schema (pf_dono), só para o scripts/migrar.ts e o
    // scripts/iniciar.sh. Em produção, o processo da API nunca a tem: o
    // iniciar.sh a tira do ambiente antes de subir a API, e o main.ts recusa
    // subir com ela (src/infra/banco/conferencia-do-papel.ts).
    DATABASE_URL_MIGRACOES: urlDoPostgres.optional(),
    // Lido pelo scripts/iniciar.sh (a subida da imagem): 1 migra antes de a
    // API escutar; 0 só sobe (e a API recusa subir com migration pendente)
    MIGRAR_NA_SUBIDA: booleano(true),

    // Origens que podem chamar a API pelo navegador, além das do APP_URL e do
    // SITE_URL (que sempre valem). O front chama com Bearer, sem cookie. Os
    // domínios próprios ativos das clínicas passam também, lidos do banco (P7).
    ORIGENS: lista,

    // Quantos proxies confiáveis ficam na frente da API. Em homologação e
    // produção, a API não tem domínio público: tudo chega pelo Traefik do
    // Dokploy e pelo serviço `front` (docs/desenho.md, 1.2), então 2; com a
    // Cloudflare em proxy na frente do Traefik, 3. Sem isso, req.ip é o do
    // proxy, e o limite de requisições e o registro de acesso passam a valer
    // para todo mundo ao mesmo tempo.
    CONFIAR_PROXY: z.coerce.number().int().min(0).default(0),
    // CONFIAR_PROXY=3 (a Cloudflare com proxy na frente do Traefik) só vale
    // se o Traefik confia nas faixas da Cloudflare (forwardedHeaders.trustedIPs).
    // Sem isso, o Traefik troca o X-Forwarded-For pelo IP da borda, e todo
    // cliente vira um IP da Cloudflare.
    TRAEFIK_CONFIA_NA_CLOUDFLARE: booleano(false),

    LOG_NIVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

    // Expostos em /api/saude; o pipeline de deploy preenche
    VERSAO: z.string().default('dev'),
    COMMIT: z.string().default('local'),

    // 32 bytes em base64: cifra os segredos guardados no banco (o do 2FA,
    // por exemplo) e assina os códigos de pouca entropia. Trocar invalida o
    // que foi cifrado com a anterior.
    CHAVE_CIFRAGEM: z
      .string()
      .refine((valor) => Buffer.from(valor, 'base64').length === 32, 'precisa ter 32 bytes em base64'),

    // O sistema (app.perfisio.com.br): a base dos links dos e-mails
    // (confirmar, nova senha, convite). O servidor monta o link; nunca vem
    // do navegador.
    APP_URL: z.url().default('http://localhost:3200'),
    // O site público (www.perfisio.com.br): o diretório, os perfis, a loja
    SITE_URL: z.url().default('http://localhost:3200'),
    // O link curto do perfil (perfis.io/<username>): o QR e a url_curta
    CURTO_URL: z.url().default('http://localhost:3200'),

    // ---- Domínio próprio das clínicas ----
    // O host para onde o CNAME do domínio da clínica aponta (o do sistema,
    // cadastrado no Dokploy). Só o host, sem esquema nem porta.
    DOMINIO_ALVO: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)*$/, 'só o host, sem esquema, porta nem caminho')
      .default('localhost'),
    // Sufixos aceitos como domínio de clínica fora do DNS de verdade (os
    // domínios de teste): "-hml.perfisio.com.br" na homologação,
    // ".clinica.localhost" no desenvolvimento. Vazio em produção.
    DOMINIOS_DE_TESTE: lista,

    SMTP_URL: z.string().default('smtp://localhost:1026'),
    EMAIL_REMETENTE: z.string().default('PerFisio <nao-responda@perfisio.com.br>'),
    // Homologação com SMTP de verdade: só estes destinos recebem (endereço
    // inteiro ou @dominio), o resto fica só no log, sem o endereço. Vazio =
    // todos (produção; e a homologação com o Mailpit).
    EMAIL_SO_PARA: lista,

    // Captcha das rotas públicas que criam coisa (Turnstile, da Cloudflare).
    // Vazio = desligado, aceito só fora de produção.
    TURNSTILE_SECRET: z.string().default(''),
    // A chave pública do widget, que o front recebe em GET /api/public/config
    TURNSTILE_SITE_KEY: z.string().default(''),

    // ---- Identidade e acesso ----
    // O client OAuth do Google (o mesmo que o front usa no botão "Entrar com
    // o Google"): o ID token só vale com este `aud`. Vazio = o Google
    // desligado (503), aceito só fora de produção.
    GOOGLE_CLIENT_ID: z.string().default(''),
    // A sessão é deslizante: cada uso estica o prazo para este número de dias
    SESSAO_DIAS: z.coerce.number().int().min(1).max(90).default(30),
    // A sessão de impersonação do superadmin vence neste prazo fixo, sem esticar
    IMPERSONACAO_MINUTOS: z.coerce.number().int().min(5).max(240).default(60),

    // ---- Clínico ----
    // O total de anexos de paciente por clínica, em MB, contando os excluídos
    // (o arquivo fica no balde: é guarda do prontuário). Acima, 409 COTA_DE_ANEXOS.
    COTA_ANEXOS_MB: z.coerce.number().int().min(1).max(1_048_576).default(5120),

    // ---- Comercial e financeiro ----
    // Quantas campanhas de e-mail cada clínica põe na fila por dia (janela de
    // 24 h). Acima, 429 LIMITE_DE_TENTATIVAS. O padrão 5 é proposta e espera
    // a confirmação do produto (docs/desenho.md, 10, item 20).
    CAMPANHAS_POR_DIA: z.coerce.number().int().min(1).max(1000).default(5),

    // ---- Loja, cursos, vagas e apresentação (P6) ----
    // O desconto da loja, em %, para quem usa o sistema (a sessão da equipe
    // com a clínica no ar): por unidade, calculado no servidor (S:2478)
    LOJA_DESCONTO_FISIO: z.coerce.number().int().min(0).max(50).default(5),
    // Quem atende os endereços antigos da Mari (/fale-com-a-mari e
    // /api/public/mari/*): o username (slug) de um apresentador cadastrado no
    // /admin. Os outros têm a página própria em /fale-com/<slug>.
    MARI_SLUG: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'o username de um apresentador (letras, números e hífen)')
      .default('mari'),

    // ---- O público, o SEO e o diretório (P7) ----
    // O token público do Mapbox (o mapa do diretório), que o front recebe em
    // GET /api/public/config. Vazio = sem mapa.
    MAPBOX_TOKEN: z.string().trim().default(''),
    // A conta de paciente precisa do e-mail verificado para agendar online e
    // avaliar (docs/desenho.md, 10, item 5: espera a confirmação do produto).
    // 0 = qualquer conta logada agenda e avalia, como no antigo.
    CONTA_EXIGE_EMAIL_VERIFICADO: booleano(true),
    // O agendamento online respeita a opção da clínica (perfil.agenda_online;
    // docs/desenho.md, 10, item 10: espera a confirmação do produto). As
    // clínicas novas nascem com a opção ligada (a tela de configurações já a
    // mostrava ligada). 0 = ninguém confere, como no antigo.
    EXIGIR_AGENDA_ONLINE: booleano(true),
    // O e-mail da equipe do comercial: recebe cada pedido de claim do
    // diretório (/clinicas). Vazio = só o painel do superadmin mostra (o
    // antigo mandava ao SUPERADMIN_EMAIL, que deixou de existir).
    COMERCIAL_EMAIL: z.union([z.literal(''), z.email()]).default(''),
    // O diretório de clínicas (/clinicas) fica fora do índice dos buscadores
    // (23 mil fichas de terceiros parecidas são o "conteúdo raso" do Google).
    // 1 = as páginas do diretório entram no índice e no sitemap.
    CLINICAS_MAPA_INDEXAR: booleano(false),

    // ---- Stripe (P5) ----
    // A chave secreta da API (sk_test_… ou sk_live_…; a restrita rk_… também
    // serve). Vazia = a Stripe desligada: as rotas de pagamento respondem 503
    // (o desenvolvimento, e a produção enquanto não há conta). Na produção, live
    // e junto com o segredo do webhook.
    STRIPE_SECRET_KEY: z.string().trim().default(''),
    // O segredo do endpoint do webhook (whsec_…), que assina cada evento. Sem
    // ele, o webhook responde 503: não há caminho sem assinatura (R3).
    // Obrigatório só no AMBIENTE=producao.
    STRIPE_WEBHOOK_SECRET: z.string().trim().default(''),
    // Os meios de pagamento do Checkout avulso (a loja e os cursos, P6); a
    // assinatura usa cartão
    STRIPE_METODOS_AVULSOS: z
      .string()
      .default('card,pix,boleto')
      .transform((valor) =>
        valor
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
      )
      .refine((metodos) => metodos.length > 0, 'pelo menos um de card, pix, boleto')
      .refine(
        (metodos) => metodos.every((m) => METODOS_AVULSOS.includes(m)),
        `só ${['card', 'pix', 'boleto'].join(', ')}`,
      ),

    // Rotinas agendadas (expurgos). Com várias instâncias, cada rodada roda
    // numa só (trava do Postgres). Desligar só para depurar.
    ROTINAS_LIGADAS: booleano(true),

    // ---- Arquivos ----
    // Qualquer serviço compatível com S3 (SeaweedFS no desenvolvimento). A
    // credencial vem sempre daqui: a cadeia padrão da AWS (~/.aws, variáveis
    // AWS_*) nunca é consultada, para nada cair numa conta errada.
    ARQUIVOS_ENDPOINT: z.url().default('http://localhost:8334'),
    ARQUIVOS_REGIAO: z.string().default('us-east-1'),
    // O balde privado: anexos de paciente, documentos. Só por URL assinada e curta.
    ARQUIVOS_BALDE: z.string().default('perfisio'),
    ARQUIVOS_CHAVE_ID: z.string().default(''),
    ARQUIVOS_CHAVE_SEGREDO: z.string().default(''),
    // Endereço virtual (balde no host) ou por caminho (SeaweedFS, MinIO)
    ARQUIVOS_POR_CAMINHO: booleano(true),
    // O balde público: imagens lidas sem assinatura atrás do CDN (foto do
    // perfil, imagens da loja e dos cursos). Outro balde, com a mesma
    // credencial; a configuração recusa o mesmo nome do privado. A URL é a
    // do CDN.
    ARQUIVOS_PUBLICO_BALDE: z.string().default('perfisio-publico'),
    ARQUIVOS_PUBLICO_URL: z.url().default('http://localhost:8334/perfisio-publico'),
  })
  .superRefine((config, ctx) => {
    const problema = (chave: keyof typeof config, message: string) =>
      ctx.addIssue({ code: 'custom', path: [chave], message });

    // Público e privado no mesmo balde: anexo de paciente atrás do CDN
    if (config.ARQUIVOS_PUBLICO_BALDE === config.ARQUIVOS_BALDE) {
      problema('ARQUIVOS_PUBLICO_BALDE', 'precisa ser outro balde, não o privado');
    }
    // A API com a credencial do dono passa por cima da RLS (o dono das tabelas não passa por ela)
    if (config.DATABASE_URL_MIGRACOES) {
      const app = usuarioDoPostgres(config.DATABASE_URL);
      if (
        config.DATABASE_URL_MIGRACOES === config.DATABASE_URL ||
        (app && app === usuarioDoPostgres(config.DATABASE_URL_MIGRACOES))
      ) {
        problema('DATABASE_URL', 'precisa ser o papel da aplicação (pf_app), não o mesmo do DATABASE_URL_MIGRACOES');
      }
    }
    // O ambiente e o NODE_ENV andam juntos: a homologação e a produção rodam a
    // imagem (NODE_ENV=production); o desenvolvimento e os testes, não
    if (config.NODE_ENV === 'production' && config.AMBIENTE === 'desenvolvimento') {
      problema('AMBIENTE', 'com NODE_ENV=production, precisa ser homologacao ou producao');
    }
    if (config.NODE_ENV !== 'production' && config.AMBIENTE !== 'desenvolvimento') {
      problema('AMBIENTE', `${config.AMBIENTE} só com NODE_ENV=production`);
    }
    // A Stripe (P5): a chave e o segredo no formato da Stripe; a chave live
    // cobra de verdade, então só na produção (a homologação e o
    // desenvolvimento usam a de teste)
    if (config.STRIPE_SECRET_KEY) {
      if (!CHAVE_DA_STRIPE.test(config.STRIPE_SECRET_KEY)) {
        problema('STRIPE_SECRET_KEY', 'a chave da API da Stripe (sk_test_…, sk_live_…, rk_test_… ou rk_live_…)');
      } else if (CHAVE_LIVE_DA_STRIPE.test(config.STRIPE_SECRET_KEY) && config.AMBIENTE !== 'producao') {
        problema('STRIPE_SECRET_KEY', 'a chave live só na produção; aqui, a de teste (sk_test_…)');
      }
    }
    if (config.STRIPE_WEBHOOK_SECRET && !/^whsec_\S+$/.test(config.STRIPE_WEBHOOK_SECRET)) {
      problema('STRIPE_WEBHOOK_SECRET', 'o segredo do endpoint do webhook (whsec_…)');
    }

    if (config.NODE_ENV !== 'production') return;

    // Na produção, a Stripe vem inteira ou não vem (decisão do usuário em
    // 11/12/2026, no lugar da decisão 7, que não deixava a API subir sem ela):
    // sem os dois, os pagamentos e o webhook respondem 503, como no
    // desenvolvimento; um sem o outro não sobe (a chave sem o segredo cobraria
    // sem nunca confirmar, R3). A chave, quando vem, é a live.
    if (config.AMBIENTE === 'producao') {
      if (!config.STRIPE_SECRET_KEY !== !config.STRIPE_WEBHOOK_SECRET) {
        const falta = config.STRIPE_SECRET_KEY ? 'STRIPE_WEBHOOK_SECRET' : 'STRIPE_SECRET_KEY';
        problema(falta, 'na produção, a chave e o segredo do webhook vêm juntos (ou os dois vazios, Stripe desligada)');
      }
      if (config.STRIPE_SECRET_KEY && !CHAVE_LIVE_DA_STRIPE.test(config.STRIPE_SECRET_KEY)) {
        problema('STRIPE_SECRET_KEY', 'na produção, a chave live (sk_live_… ou rk_live_…)');
      }
    }

    // O que passaria em produção com o padrão do desenvolvimento e quebraria calado lá dentro
    if (!config.ARQUIVOS_PUBLICO_URL.startsWith('https://')) {
      problema('ARQUIVOS_PUBLICO_URL', 'precisa ser https em produção');
    }
    if (!config.TURNSTILE_SECRET) problema('TURNSTILE_SECRET', 'obrigatório em produção');
    for (const chave of ['ARQUIVOS_CHAVE_ID', 'ARQUIVOS_CHAVE_SEGREDO'] as const) {
      if (!config[chave]) problema(chave, 'obrigatório em produção');
    }
    // Atrás do Traefik e do `front` (e da Cloudflare), sem confiar nos dois
    // saltos todo mundo vira um IP só: o limite de tentativas trava todos de
    // uma vez e o registro de acesso (Marco Civil) grava o IP do proxy. Com
    // um salto a mais do que existe, o cliente escolhe o próprio IP pelo
    // X-Forwarded-For.
    if (config.CONFIAR_PROXY !== 2 && config.CONFIAR_PROXY !== 3) {
      problema(
        'CONFIAR_PROXY',
        'precisa ser 2 (Traefik + front) ou 3 (Cloudflare com proxy + Traefik + front) em produção',
      );
    }
    if (config.CONFIAR_PROXY === 3 && !config.TRAEFIK_CONFIA_NA_CLOUDFLARE) {
      problema(
        'CONFIAR_PROXY',
        '3 só com a Cloudflare em proxy e o Traefik confiando nas faixas dela (TRAEFIK_CONFIA_NA_CLOUDFLARE=1); ' +
          'sem a Cloudflare em proxy, 2',
      );
    }
    // Os endereços que saem em e-mail, em link ou na URL assinada: o
    // navegador de outra pessoa abre, então https e nunca localhost
    for (const chave of ['APP_URL', 'SITE_URL', 'CURTO_URL', 'ARQUIVOS_ENDPOINT'] as const) {
      const valor = config[chave];
      if (!valor.startsWith('https://') || ehHostLocal(valor)) {
        problema(chave, 'precisa ser https e não localhost em produção');
      }
    }
    // O alvo do CNAME é o host público do sistema; os domínios de teste só fora da produção
    if (ehHostLocal(`https://${config.DOMINIO_ALVO}`)) {
      problema('DOMINIO_ALVO', 'precisa ser o host público do sistema em produção, não localhost');
    }
    if (config.AMBIENTE === 'producao' && config.DOMINIOS_DE_TESTE.length > 0) {
      problema('DOMINIOS_DE_TESTE', 'precisa ficar vazio em produção');
    }
    const ruins = config.ORIGENS.filter((origem) => !origem.startsWith('https://') || ehHostLocal(origem));
    if (ruins.length > 0) problema('ORIGENS', `só https e sem localhost em produção (${ruins.join(', ')})`);
    // O e-mail falha depois do commit, só com uma linha de log: o Mailpit
    // da homologação tem host interno próprio, nunca localhost
    if (ehHostLocal(config.SMTP_URL)) problema('SMTP_URL', 'não pode ser localhost em produção');
  });

export type Config = z.infer<typeof esquema>;

/**
 * O que não impede a subida mas merece aviso no log: sem o pipeline, a
 * versão e o commit vêm do Environment do Dokploy ou do build arg;
 * esquecidos, o /api/saude diz "dev"/"local" e o deploy não se confere.
 */
export function avisosDaConfig(config: Config): string[] {
  const avisos: string[] = [];
  if (config.NODE_ENV === 'production') {
    if (config.VERSAO === 'dev') avisos.push('VERSAO=dev em produção: o /api/saude não diz qual versão subiu');
    // "local" é o padrão fora da imagem; "desconhecido", o da imagem construída sem o build arg (Dockerfile)
    if (config.COMMIT === 'local' || config.COMMIT === 'desconhecido') {
      avisos.push(`COMMIT=${config.COMMIT} em produção: o /api/saude não diz qual commit subiu`);
    }
  }
  return avisos;
}

export const CONFIG = Symbol('CONFIG');

/**
 * Lê e valida as variáveis de ambiente. Falha na subida, com a lista do que
 * está errado, em vez de deixar a API no ar com configuração quebrada.
 *
 * Fora de produção, carrega o .env da pasta do backend se ele existir.
 */
export function lerConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (env === process.env && env.NODE_ENV !== 'production' && existsSync('.env')) {
    process.loadEnvFile('.env');
  }
  const resultado = esquema.safeParse(env);
  if (!resultado.success) {
    const problemas = resultado.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(raiz)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Configuração inválida:\n${problemas}`);
  }
  return resultado.data;
}
