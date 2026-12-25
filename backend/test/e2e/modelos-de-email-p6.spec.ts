import type { NestExpressApplication } from '@nestjs/platform-express';
import { EmailService, type ModeloDeEmail } from '../../src/infra/email/email.service.js';
import { configDeTeste, criarAppDeTeste } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';

// Os sete modelos de e-mail da P6 (a 0064): todo valor que vem de formulário
// (o nome, a observação, a cidade, o interesse, o título do curso ou da vaga)
// entra escapado no HTML, e o assunto sai numa linha só. O que o servidor
// monta (o link, o código) também passa pelo escape.

let banco: BancoDeTeste;
let app: NestExpressApplication;

const MODELOS: Record<string, string[]> = {
  pedido_recebido: ['Nome', 'Codigo', 'Itens', 'Total', 'PedidoURL'],
  inscricao_recebida: ['Nome', 'Curso', 'Clinica', 'Situacao', 'Codigo', 'InscricaoURL'],
  inscricao_confirmada: ['Nome', 'Curso', 'Clinica', 'Codigo', 'InscricaoURL'],
  candidatura_recebida: ['Nome', 'Vaga', 'Empresa', 'Codigo', 'CandidaturaURL'],
  codigo_reenviado: ['Nome', 'OQue', 'Codigo', 'Link'],
  mari_nova_conversa: [
    'Nome',
    'Email',
    'Whatsapp',
    'Crefito',
    'Cidade',
    'Interesse',
    'Obs',
    'Quando',
    'Data',
    'Hora',
    'Codigo',
  ],
  mari_confirmacao: ['Nome', 'Artigo', 'Apresentador', 'Quando', 'Hora', 'Duracao', 'Codigo'],
};

/** As que só vão no assunto (texto puro) */
const SO_NO_ASSUNTO = new Set(['mari_nova_conversa:Data']);

const HOSTIL = `<script>alert("x")</script>' & "aspas"\r\nBcc: alguem@x.com`;

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

describe('os modelos de e-mail da P6 (0064)', () => {
  it.each(Object.entries(MODELOS))(
    '%s: cada variável entra escapada; o assunto, numa linha só',
    async (chave, variaveis) => {
      const email = app.get(EmailService, { strict: false });
      const montado = await email.montarModelo(
        chave as ModeloDeEmail,
        'destino@exemplo.com.br',
        Object.fromEntries(variaveis.map((v) => [v, `${v}:${HOSTIL}`])),
      );
      if ('retido' in montado) throw new Error(`${chave}: ${montado.retido}`);
      const { html, assunto } = montado.mensagem;
      expect(html).not.toContain('<script>');
      expect(html).not.toContain('"aspas"');
      // Toda variável do modelo aparece no corpo, escapada
      for (const v of variaveis.filter((nome) => !SO_NO_ASSUNTO.has(`${chave}:${nome}`))) {
        expect({
          chave,
          v,
          presente: html.includes(`${v}:&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&#39; &amp;`),
        }).toEqual({
          chave,
          v,
          presente: true,
        });
      }
      expect(assunto).not.toMatch(/[\r\n]/);
    },
  );
});
