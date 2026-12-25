import { avisosDaConfig, lerConfig } from './config.js';
import { VARIAVEIS_DE_PRODUCAO } from '../../test/apoio/producao.js';

const BASE = {
  DATABASE_URL: 'postgres://pf_app:x@localhost:5434/perfisio',
  CHAVE_CIFRAGEM: Buffer.alloc(32, 1).toString('base64'),
};
// O mínimo de produção (test/apoio/producao.ts)
const PRODUCAO = { ...BASE, ...VARIAVEIS_DE_PRODUCAO };

describe('configuração do desenvolvimento', () => {
  it('sobe só com o banco e a chave de cifragem, com os padrões das portas deste projeto', () => {
    expect(lerConfig({ ...BASE })).toMatchObject({
      NODE_ENV: 'development',
      AMBIENTE: 'desenvolvimento',
      PORTA: 3200,
      CONFIAR_PROXY: 0,
      APP_URL: 'http://localhost:3200',
      SMTP_URL: 'smtp://localhost:1026',
      ARQUIVOS_ENDPOINT: 'http://localhost:8334',
      ARQUIVOS_PUBLICO_URL: 'http://localhost:8334/perfisio-publico',
      MIGRAR_NA_SUBIDA: true,
      ROTINAS_LIGADAS: true,
      ORIGENS: [],
    });
  });

  it('sem o banco ou com a chave de cifragem de outro tamanho, não sobe, com a lista do que falta', () => {
    expect(() => lerConfig({ CHAVE_CIFRAGEM: BASE.CHAVE_CIFRAGEM })).toThrow(/DATABASE_URL/);
    expect(() => lerConfig({ ...BASE, CHAVE_CIFRAGEM: Buffer.alloc(16).toString('base64') })).toThrow(
      /CHAVE_CIFRAGEM: precisa ter 32 bytes em base64/,
    );
    expect(() => lerConfig({ ...BASE, DATABASE_URL: 'mysql://x@y/z' })).toThrow(/DATABASE_URL/);
  });

  it('as listas e os booleanos: vírgulas e espaços sobram; "0" e "false" desligam (o z.coerce ligaria)', () => {
    const config = lerConfig({
      ...BASE,
      ORIGENS: ' http://a.localhost:3200 , ,http://b.localhost:3200,',
      ROTINAS_LIGADAS: '0',
      MIGRAR_NA_SUBIDA: 'false',
      ARQUIVOS_POR_CAMINHO: 'sim',
    });
    expect(config.ORIGENS).toEqual(['http://a.localhost:3200', 'http://b.localhost:3200']);
    expect(config).toMatchObject({ ROTINAS_LIGADAS: false, MIGRAR_NA_SUBIDA: false, ARQUIVOS_POR_CAMINHO: true });
  });

  it('o DATABASE_URL com o mesmo papel do DATABASE_URL_MIGRACOES (o dono passa por cima da RLS) não sobe', () => {
    expect(() =>
      lerConfig({ ...BASE, DATABASE_URL_MIGRACOES: 'postgres://pf_app:outra@localhost:5434/perfisio' }),
    ).toThrow(/DATABASE_URL: precisa ser o papel da aplicação/);
    expect(
      lerConfig({ ...BASE, DATABASE_URL_MIGRACOES: 'postgres://pf_dono:pf_dono@localhost:5434/perfisio' })
        .DATABASE_URL_MIGRACOES,
    ).toBe('postgres://pf_dono:pf_dono@localhost:5434/perfisio');
  });

  it('o ambiente anda com o NODE_ENV: homologação e produção só com a imagem (production); a imagem nunca no desenvolvimento', () => {
    expect(() => lerConfig({ ...BASE, AMBIENTE: 'producao' })).toThrow(/AMBIENTE: producao só com NODE_ENV=production/);
    expect(() => lerConfig({ ...PRODUCAO, AMBIENTE: 'desenvolvimento' })).toThrow(
      /AMBIENTE: com NODE_ENV=production, precisa ser homologacao ou producao/,
    );
    const { AMBIENTE: _a, ...semAmbiente } = PRODUCAO;
    expect(() => lerConfig(semAmbiente)).toThrow(/AMBIENTE/);
    expect(lerConfig({ ...PRODUCAO, AMBIENTE: 'homologacao', STRIPE_SECRET_KEY: 'sk_test_exemplo' }).AMBIENTE).toBe(
      'homologacao',
    );
  });
});

describe('configuração do armazenamento público', () => {
  it('balde público igual ao privado não sobe, em nenhum ambiente', () => {
    expect(() => lerConfig({ ...BASE, ARQUIVOS_BALDE: 'mesmo', ARQUIVOS_PUBLICO_BALDE: 'mesmo' })).toThrow(
      /ARQUIVOS_PUBLICO_BALDE: precisa ser outro balde, não o privado/,
    );
    expect(lerConfig({ ...BASE }).ARQUIVOS_PUBLICO_BALDE).toBe('perfisio-publico');
  });

  it('produção recusa a URL pública sem https (a do desenvolvimento, por padrão); o desenvolvimento aceita http', () => {
    const { ARQUIVOS_PUBLICO_URL: _url, ...semUrl } = PRODUCAO;
    expect(() => lerConfig(semUrl)).toThrow(/ARQUIVOS_PUBLICO_URL: precisa ser https em produção/);
    expect(() => lerConfig({ ...PRODUCAO, ARQUIVOS_PUBLICO_URL: 'http://midia.perfisio.com.br/x' })).toThrow(
      /ARQUIVOS_PUBLICO_URL: precisa ser https em produção/,
    );
    expect(lerConfig({ ...PRODUCAO }).ARQUIVOS_PUBLICO_URL).toBe('https://midia.perfisio.com.br/perfisio-publico');
  });
});

// O que passava em produção com o padrão do desenvolvimento e quebrava calado lá dentro
describe('configuração de produção', () => {
  it('a configuração completa de produção sobe', () => {
    expect(lerConfig({ ...PRODUCAO })).toMatchObject({
      NODE_ENV: 'production',
      AMBIENTE: 'producao',
      CONFIAR_PROXY: 2,
    });
  });

  it('sem o segredo do Turnstile ou sem a credencial dos arquivos: produção recusa', () => {
    const { TURNSTILE_SECRET: _t, ARQUIVOS_CHAVE_ID: _i, ARQUIVOS_CHAVE_SEGREDO: _s, ...sem } = PRODUCAO;
    expect(() => lerConfig(sem)).toThrow(/TURNSTILE_SECRET: obrigatório em produção/);
    expect(() => lerConfig(sem)).toThrow(/ARQUIVOS_CHAVE_ID: obrigatório em produção/);
    expect(() => lerConfig(sem)).toThrow(/ARQUIVOS_CHAVE_SEGREDO: obrigatório em produção/);
    // fora de produção, o captcha desliga e o S3 local usa a credencial do .env
    expect(lerConfig({ ...BASE }).TURNSTILE_SECRET).toBe('');
  });

  it('CONFIAR_PROXY fora de 2 ou 3 atrás do Traefik e do front: todo mundo vira o IP de um proxy; produção recusa', () => {
    for (const valor of ['0', '1', '4']) {
      expect(() => lerConfig({ ...PRODUCAO, CONFIAR_PROXY: valor }), valor).toThrow(
        /CONFIAR_PROXY: precisa ser 2 \(Traefik \+ front\) ou 3/,
      );
    }
    const { CONFIAR_PROXY: _p, ...semProxy } = PRODUCAO;
    expect(() => lerConfig(semProxy)).toThrow(/CONFIAR_PROXY/);
  });

  it('CONFIAR_PROXY=3 (com a Cloudflare em proxy) só com o Traefik confiando nas faixas dela', () => {
    expect(() => lerConfig({ ...PRODUCAO, CONFIAR_PROXY: '3' })).toThrow(
      /CONFIAR_PROXY: 3 só com a Cloudflare em proxy .*TRAEFIK_CONFIA_NA_CLOUDFLARE=1/,
    );
    const comCloudflare = lerConfig({ ...PRODUCAO, CONFIAR_PROXY: '3', TRAEFIK_CONFIA_NA_CLOUDFLARE: '1' });
    expect(comCloudflare.CONFIAR_PROXY).toBe(3);
    // fora de produção, o desenvolvimento escolhe
    expect(lerConfig({ ...BASE, CONFIAR_PROXY: '1' }).CONFIAR_PROXY).toBe(1);
  });

  it('as variáveis da identidade: os padrões e os limites da impersonação', () => {
    expect(lerConfig({ ...BASE })).toMatchObject({
      GOOGLE_CLIENT_ID: '',
      SESSAO_DIAS: 30,
      IMPERSONACAO_MINUTOS: 60,
      TURNSTILE_SITE_KEY: '',
    });
    expect(() => lerConfig({ ...BASE, IMPERSONACAO_MINUTOS: '4' })).toThrow(/IMPERSONACAO_MINUTOS/);
    expect(() => lerConfig({ ...BASE, IMPERSONACAO_MINUTOS: '241' })).toThrow(/IMPERSONACAO_MINUTOS/);
  });

  it('a cota de anexos por clínica: 5.120 MB por padrão, inteira e positiva', () => {
    expect(lerConfig({ ...BASE }).COTA_ANEXOS_MB).toBe(5120);
    expect(lerConfig({ ...BASE, COTA_ANEXOS_MB: '10' }).COTA_ANEXOS_MB).toBe(10);
    expect(() => lerConfig({ ...BASE, COTA_ANEXOS_MB: '0' })).toThrow(/COTA_ANEXOS_MB/);
    expect(() => lerConfig({ ...BASE, COTA_ANEXOS_MB: '1.5' })).toThrow(/COTA_ANEXOS_MB/);
  });

  it('as campanhas por clínica por dia: 5 por padrão (a proposta do desenho), de 1 a 1000', () => {
    expect(lerConfig({ ...BASE }).CAMPANHAS_POR_DIA).toBe(5);
    expect(lerConfig({ ...BASE, CAMPANHAS_POR_DIA: '20' }).CAMPANHAS_POR_DIA).toBe(20);
    expect(() => lerConfig({ ...BASE, CAMPANHAS_POR_DIA: '0' })).toThrow(/CAMPANHAS_POR_DIA/);
    expect(() => lerConfig({ ...BASE, CAMPANHAS_POR_DIA: '2.5' })).toThrow(/CAMPANHAS_POR_DIA/);
  });

  it('APP_URL, SITE_URL, CURTO_URL e ARQUIVOS_ENDPOINT em http ou localhost (os padrões): produção recusa', () => {
    for (const chave of ['APP_URL', 'SITE_URL', 'CURTO_URL', 'ARQUIVOS_ENDPOINT'] as const) {
      const { [chave]: _x, ...sem } = PRODUCAO;
      expect(() => lerConfig(sem), chave).toThrow(new RegExp(`${chave}: precisa ser https e não localhost`));
    }
    expect(() => lerConfig({ ...PRODUCAO, APP_URL: 'https://127.0.0.1' })).toThrow(/APP_URL/);
    expect(() => lerConfig({ ...PRODUCAO, APP_URL: 'https://app.localhost' })).toThrow(/APP_URL/);
    expect(() => lerConfig({ ...PRODUCAO, SITE_URL: 'http://www.perfisio.com.br' })).toThrow(/SITE_URL/);
  });

  it('o domínio próprio das clínicas: o alvo do CNAME não é localhost, e os domínios de teste ficam vazios em produção', () => {
    const { DOMINIO_ALVO: _d, ...semAlvo } = PRODUCAO;
    expect(() => lerConfig(semAlvo)).toThrow(/DOMINIO_ALVO: precisa ser o host público/);
    expect(() => lerConfig({ ...PRODUCAO, DOMINIO_ALVO: 'https://app.perfisio.com.br' })).toThrow(/DOMINIO_ALVO/);
    expect(() => lerConfig({ ...PRODUCAO, DOMINIOS_DE_TESTE: '-hml.perfisio.com.br' })).toThrow(
      /DOMINIOS_DE_TESTE: precisa ficar vazio em produção/,
    );
    // A homologação aceita os domínios de teste
    expect(
      lerConfig({
        ...PRODUCAO,
        AMBIENTE: 'homologacao',
        STRIPE_SECRET_KEY: 'sk_test_exemplo',
        DOMINIOS_DE_TESTE: '-hml.perfisio.com.br',
      }).DOMINIOS_DE_TESTE,
    ).toEqual(['-hml.perfisio.com.br']);
    expect(lerConfig({ ...PRODUCAO, DOMINIO_ALVO: ' App.PerFisio.com.br ' }).DOMINIO_ALVO).toBe('app.perfisio.com.br');
  });

  it('ORIGENS com http ou localhost: produção recusa, dizendo qual', () => {
    expect(() => lerConfig({ ...PRODUCAO, ORIGENS: 'https://perfisio.com.br,http://localhost:3200' })).toThrow(
      /ORIGENS: só https e sem localhost em produção \(http:\/\/localhost:3200\)/,
    );
    expect(lerConfig({ ...PRODUCAO, ORIGENS: '' }).ORIGENS).toEqual([]);
  });

  it('SMTP_URL em localhost (o padrão): o e-mail falharia depois do commit com uma linha de log; produção recusa', () => {
    const { SMTP_URL: _s, ...semSmtp } = PRODUCAO;
    expect(() => lerConfig(semSmtp)).toThrow(/SMTP_URL: não pode ser localhost em produção/);
    expect(() => lerConfig({ ...PRODUCAO, SMTP_URL: 'smtp://127.0.0.1:1025' })).toThrow(/SMTP_URL/);
    // o Mailpit da homologação tem host interno próprio
    expect(lerConfig({ ...PRODUCAO, SMTP_URL: 'smtp://perfisio-mailpit:1025' }).SMTP_URL).toBe(
      'smtp://perfisio-mailpit:1025',
    );
  });

  it('VERSAO=dev e COMMIT=local em produção só avisam (sem pipeline, o Environment preenche); fora de produção, nada', () => {
    const { VERSAO: _v, COMMIT: _c, ...semVersao } = PRODUCAO;
    expect(avisosDaConfig(lerConfig(semVersao))).toEqual([
      expect.stringContaining('VERSAO=dev'),
      expect.stringContaining('COMMIT=local'),
    ]);
    // a imagem construída sem o build arg traz COMMIT=desconhecido (Dockerfile): também avisa
    expect(avisosDaConfig(lerConfig({ ...PRODUCAO, COMMIT: 'desconhecido' }))).toEqual([
      expect.stringContaining('COMMIT=desconhecido'),
    ]);
    expect(avisosDaConfig(lerConfig({ ...PRODUCAO }))).toEqual([]);
    expect(avisosDaConfig(lerConfig({ ...BASE }))).toEqual([]);
  });
});

// A homologação com SMTP de verdade manda só para a lista
describe('EMAIL_SO_PARA', () => {
  it('lista vazia (produção) deixa todos; com a lista, só o endereço inteiro ou o domínio com @', async () => {
    const { destinoPermitido } = await import('../infra/email/email.service.js');
    expect(destinoPermitido('qualquer@exemplo.com', [])).toBe(true);
    const lista = lerConfig({ ...BASE, EMAIL_SO_PARA: 'pessoa@perfisio.com.br, @exemplo.invalid' }).EMAIL_SO_PARA;
    expect(destinoPermitido('Pessoa@PerFisio.com.br', lista)).toBe(true);
    expect(destinoPermitido('outra@exemplo.invalid', lista)).toBe(true);
    expect(destinoPermitido('paciente.real@gmail.com', lista)).toBe(false);
    expect(destinoPermitido('alguem@naoexemplo.invalid.com', lista)).toBe(false);
  });
});

// A Stripe (P5, R3): na produção, a chave e o segredo juntos ou nenhum dos dois
// (desligada); a chave live só na produção (a homologação cobraria cartão de verdade)
describe('configuração da Stripe', () => {
  it('fora de produção, desligada por padrão (as rotas de pagamento dão 503), com os meios avulsos padrão', () => {
    expect(lerConfig({ ...BASE })).toMatchObject({
      STRIPE_SECRET_KEY: '',
      STRIPE_WEBHOOK_SECRET: '',
      STRIPE_METODOS_AVULSOS: ['card', 'pix', 'boleto'],
    });
    expect(lerConfig({ ...BASE, STRIPE_SECRET_KEY: 'sk_test_abc', STRIPE_WEBHOOK_SECRET: 'whsec_abc' })).toMatchObject({
      STRIPE_SECRET_KEY: 'sk_test_abc',
      STRIPE_WEBHOOK_SECRET: 'whsec_abc',
    });
  });

  it('em produção, sem os dois a API sobe com a Stripe desligada; um sem o outro não sobe', () => {
    const { STRIPE_SECRET_KEY: _k, STRIPE_WEBHOOK_SECRET: _w, ...sem } = PRODUCAO;
    expect(lerConfig(sem)).toMatchObject({ AMBIENTE: 'producao', STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '' });
    // A chave sem o segredo cobraria sem nunca confirmar (R3)
    const { STRIPE_WEBHOOK_SECRET: _s, ...semSegredo } = PRODUCAO;
    expect(() => lerConfig(semSegredo)).toThrow(
      /STRIPE_WEBHOOK_SECRET: na produção, a chave e o segredo do webhook vêm juntos/,
    );
    const { STRIPE_SECRET_KEY: _c, ...semChave } = PRODUCAO;
    expect(() => lerConfig(semChave)).toThrow(
      /STRIPE_SECRET_KEY: na produção, a chave e o segredo do webhook vêm juntos/,
    );
  });

  it('a homologação sem conta na Stripe sobe sem a chave e sem o segredo (os pagamentos e o webhook dão 503)', () => {
    const { STRIPE_SECRET_KEY: _k, STRIPE_WEBHOOK_SECRET: _w, ...sem } = PRODUCAO;
    expect(lerConfig({ ...sem, AMBIENTE: 'homologacao' })).toMatchObject({
      AMBIENTE: 'homologacao',
      STRIPE_SECRET_KEY: '',
      STRIPE_WEBHOOK_SECRET: '',
    });
    // Com a conta de teste, os dois valem; o formato continua conferido
    expect(
      lerConfig({ ...sem, AMBIENTE: 'homologacao', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' })
        .STRIPE_WEBHOOK_SECRET,
    ).toBe('whsec_x');
    expect(() => lerConfig({ ...sem, AMBIENTE: 'homologacao', STRIPE_WEBHOOK_SECRET: 'segredo' })).toThrow(
      /STRIPE_WEBHOOK_SECRET: o segredo do endpoint/,
    );
  });

  it('a chave live só na produção; a produção só com a live; formatos fora do da Stripe são recusados', () => {
    expect(() => lerConfig({ ...PRODUCAO, STRIPE_SECRET_KEY: 'sk_test_abc' })).toThrow(
      /STRIPE_SECRET_KEY: na produção, a chave live/,
    );
    expect(() => lerConfig({ ...PRODUCAO, AMBIENTE: 'homologacao' })).toThrow(
      /STRIPE_SECRET_KEY: a chave live só na produção/,
    );
    expect(() => lerConfig({ ...BASE, STRIPE_SECRET_KEY: 'sk_live_abc' })).toThrow(/a chave live só na produção/);
    expect(lerConfig({ ...PRODUCAO, STRIPE_SECRET_KEY: 'rk_live_abc' }).STRIPE_SECRET_KEY).toBe('rk_live_abc');
    expect(() => lerConfig({ ...BASE, STRIPE_SECRET_KEY: 'pk_test_abc' })).toThrow(/STRIPE_SECRET_KEY: a chave da API/);
    expect(() => lerConfig({ ...BASE, STRIPE_WEBHOOK_SECRET: 'segredo' })).toThrow(
      /STRIPE_WEBHOOK_SECRET: o segredo do endpoint/,
    );
  });

  it('STRIPE_METODOS_AVULSOS: só card, pix e boleto, pelo menos um', () => {
    expect(lerConfig({ ...BASE, STRIPE_METODOS_AVULSOS: ' card , pix ' }).STRIPE_METODOS_AVULSOS).toEqual([
      'card',
      'pix',
    ]);
    expect(() => lerConfig({ ...BASE, STRIPE_METODOS_AVULSOS: 'card,paypal' })).toThrow(/STRIPE_METODOS_AVULSOS/);
    expect(() => lerConfig({ ...BASE, STRIPE_METODOS_AVULSOS: ' , ' })).toThrow(/STRIPE_METODOS_AVULSOS/);
  });
});

// A loja e a apresentação (P6)
describe('a loja e a apresentação ao vivo (P6)', () => {
  it('LOJA_DESCONTO_FISIO: 5 por padrão, de 0 a 50, inteiro', () => {
    expect(lerConfig({ ...BASE }).LOJA_DESCONTO_FISIO).toBe(5);
    expect(lerConfig({ ...BASE, LOJA_DESCONTO_FISIO: '0' }).LOJA_DESCONTO_FISIO).toBe(0);
    expect(() => lerConfig({ ...BASE, LOJA_DESCONTO_FISIO: '51' })).toThrow(/LOJA_DESCONTO_FISIO/);
    expect(() => lerConfig({ ...BASE, LOJA_DESCONTO_FISIO: '2.5' })).toThrow(/LOJA_DESCONTO_FISIO/);
  });

  it('MARI_SLUG: o username de um apresentador, "mari" por padrão; minúsculas; fora do formato não sobe', () => {
    expect(lerConfig({ ...BASE }).MARI_SLUG).toBe('mari');
    expect(lerConfig({ ...PRODUCAO, MARI_SLUG: ' Mari-Souza ' }).MARI_SLUG).toBe('mari-souza');
    expect(() => lerConfig({ ...BASE, MARI_SLUG: 'mari/../admin' })).toThrow(/MARI_SLUG/);
  });
});
