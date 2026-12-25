import type { NestExpressApplication } from '@nestjs/platform-express';
import { Cifra } from '../../src/infra/cripto/cripto.js';
import request, { type Response } from 'supertest';
import { linkDeDescadastro } from '../../src/modulos/marketing/texto-da-campanha.js';
import { configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { de, montarEquipe, type Equipe } from '../apoio/clinico.js';
import {
  ligarPlanoSocial,
  novaDespesa,
  novoConvenio,
  novoLead,
  novoPacote,
  novoPagamento,
  novoPost,
  pacienteComEmail,
  unico,
} from '../apoio/comercial.js';
import { jpeg } from '../apoio/imagens.js';
import { sessaoDoBanco } from '../apoio/identidade.js';

// A matriz papel × ação da P4 (docs/desenho.md, 3.2), rota a rota: a gestão,
// a recepção, o fisio, o gestor de outra clínica, a conta de paciente, o
// anônimo, a impersonação do superadmin e o superadmin fora dela. Cada caso
// começa com registros frescos da clínica A, para que o "pode" responda pelo
// papel, e não pelo estado deixado por outro caso.

type Ator = 'gestor' | 'recepcao' | 'fisio' | 'outraClinica' | 'conta' | 'anonimo' | 'impersonacao' | 'superadmin';
const ATORES: Ator[] = [
  'gestor',
  'recepcao',
  'fisio',
  'outraClinica',
  'conta',
  'anonimo',
  'impersonacao',
  'superadmin',
];

interface Registros {
  paciente: string;
  lead: string;
  pacote: string;
  pagamento: string;
  convenio: string;
  despesa: string;
  post: string;
  descadastro: { c: string; e: string; h: string };
}

interface Rota {
  rota: string;
  chamar: (cabecalhos: Record<string, string>, r: Registros) => request.Test;
  esperado: Record<Ator, number>;
  /** Lista: a outra clínica recebe 200, sem nenhum registro da clínica A */
  lista?: boolean;
}

let banco: BancoDeTeste;
let app: NestExpressApplication;
let eq: Equipe;
let superadmin: { token: string };

const http = () => request(app.getHttpServer());

function cabecalhos(ator: Ator): Record<string, string> {
  switch (ator) {
    case 'gestor':
      return de(eq.gestor);
    case 'recepcao':
      return de(eq.recepcao);
    case 'fisio':
      return de(eq.fisio);
    case 'outraClinica':
      return de(eq.outro);
    case 'conta':
      return de(eq.conta);
    case 'anonimo':
      return de(null);
    case 'impersonacao':
      return de(eq.impersonacao);
    case 'superadmin':
      return de(superadmin);
  }
}

/** Os registros da clínica A, frescos para cada caso */
async function registros(): Promise<Registros> {
  const a = eq.clinicaA;
  const fisio = eq.fisio.fichaId as string;
  const email = `${unico('dest').replace(/\s/g, '-').toLowerCase()}@exemplo.com.br`;
  const paciente = await pacienteComEmail(banco.dono, a, { fisioId: fisio, email });
  const config = configDeTeste(banco.urlApp);
  const link = new URL(linkDeDescadastro(config, new Cifra(config.CHAVE_CIFRAGEM), a, email));
  return {
    paciente,
    lead: await novoLead(banco.dono, a, { fisioId: fisio }),
    pacote: await novoPacote(banco.dono, a),
    pagamento: await novoPagamento(banco.dono, a, { pacienteId: paciente }),
    convenio: await novoConvenio(banco.dono, a),
    despesa: await novaDespesa(banco.dono, a),
    post: (await novoPost(banco.dono, a, { comImagem: true })).id,
    descadastro: {
      c: link.searchParams.get('c') as string,
      e: link.searchParams.get('e') as string,
      h: link.searchParams.get('h') as string,
    },
  };
}

const FORA = { conta: 401, anonimo: 401 };
/** O superadmin não tem vínculo com clínica: as rotas da clínica dão 403 sem_vinculo */
const SEM_VINCULO = { superadmin: 403 };
/** O CRM e o financeiro: a gestão, a recepção e a impersonação; o fisio não */
const G_R_I = { gestor: 200, recepcao: 200, fisio: 403, impersonacao: 200, ...FORA, ...SEM_VINCULO };
/** Só a gestão (e a impersonação, que é gestora) */
const SO_G = { gestor: 200, recepcao: 403, fisio: 403, impersonacao: 200, ...FORA, ...SEM_VINCULO };
/** Só o superadmin, fora da impersonação */
const SO_SA = {
  gestor: 403,
  recepcao: 403,
  fisio: 403,
  outraClinica: 403,
  impersonacao: 403,
  superadmin: 200,
  ...FORA,
};

const ROTAS: Rota[] = [
  // ---------- CRM (1–5) ----------
  {
    rota: 'GET /api/leads',
    chamar: (h) => http().get('/api/leads').set(h),
    esperado: { ...G_R_I, outraClinica: 200 },
    lista: true,
  },
  {
    rota: 'POST /api/leads',
    chamar: (h) => http().post('/api/leads').set(h).send({ nome: 'Lead Novo', fisio_id: eq.fisio.fichaId }),
    // a outra clínica não aponta a ficha da clínica A (FK composta, R6)
    esperado: { ...G_R_I, outraClinica: 422 },
  },
  {
    rota: 'PUT /api/leads/:id',
    chamar: (h, r) => http().put(`/api/leads/${r.lead}`).set(h).send({ col: 'contato' }),
    esperado: { ...G_R_I, outraClinica: 404 },
  },
  {
    rota: 'DELETE /api/leads/:id',
    chamar: (h, r) => http().delete(`/api/leads/${r.lead}`).set(h),
    esperado: { ...G_R_I, outraClinica: 404 },
  },
  {
    rota: 'POST /api/leads/:id/converter',
    chamar: (h, r) => http().post(`/api/leads/${r.lead}/converter`).set(h),
    esperado: { ...G_R_I, outraClinica: 404 },
  },
  // ---------- Pacotes (6–11) ----------
  {
    rota: 'GET /api/pacotes',
    chamar: (h) => http().get('/api/pacotes').set(h),
    esperado: { gestor: 200, recepcao: 200, fisio: 200, impersonacao: 200, outraClinica: 200, ...FORA, ...SEM_VINCULO },
    lista: true,
  },
  {
    rota: 'POST /api/pacotes',
    chamar: (h) =>
      http()
        .post('/api/pacotes')
        .set(h)
        .send({ nome: unico('Pacote'), valor: 900, sessoes: 6 }),
    esperado: { ...SO_G, outraClinica: 200 },
  },
  {
    rota: 'PUT /api/pacotes/:id',
    chamar: (h, r) => http().put(`/api/pacotes/${r.pacote}`).set(h).send({ valor: 1100 }),
    esperado: { ...SO_G, outraClinica: 404 },
  },
  {
    rota: 'DELETE /api/pacotes/:id',
    chamar: (h, r) => http().delete(`/api/pacotes/${r.pacote}`).set(h),
    esperado: { ...SO_G, outraClinica: 404 },
  },
  {
    rota: 'GET /api/fisios/:id/pacotes',
    chamar: (h) => http().get(`/api/fisios/${eq.fisio.fichaId}/pacotes`).set(h),
    esperado: { ...G_R_I, outraClinica: 404 },
  },
  {
    rota: 'PUT /api/fisios/:id/pacotes',
    chamar: (h, r) =>
      http()
        .put(`/api/fisios/${eq.fisio.fichaId}/pacotes`)
        .set(h)
        .send({ ativos: [r.pacote] }),
    esperado: { ...SO_G, outraClinica: 404 },
  },
  // ---------- Pagamentos (12–15) ----------
  {
    rota: 'GET /api/pagamentos',
    chamar: (h) => http().get('/api/pagamentos').set(h),
    esperado: { ...G_R_I, outraClinica: 200 },
    lista: true,
  },
  {
    rota: 'POST /api/pagamentos',
    chamar: (h, r) => http().post('/api/pagamentos').set(h).send({ paciente_id: r.paciente, valor: 160, forma: 'Pix' }),
    // o paciente da clínica A não existe na outra
    esperado: { ...G_R_I, outraClinica: 404 },
  },
  {
    rota: 'PUT /api/pagamentos/:id',
    chamar: (h, r) => http().put(`/api/pagamentos/${r.pagamento}`).set(h).send({ status: 'pago' }),
    esperado: { ...G_R_I, outraClinica: 404 },
  },
  {
    rota: 'DELETE /api/pagamentos/:id',
    chamar: (h, r) => http().delete(`/api/pagamentos/${r.pagamento}`).set(h),
    esperado: { ...G_R_I, outraClinica: 404 },
  },
  // ---------- Convênios (16–19) ----------
  {
    rota: 'GET /api/convenios',
    chamar: (h) => http().get('/api/convenios').set(h),
    esperado: { ...G_R_I, outraClinica: 200 },
    lista: true,
  },
  {
    rota: 'POST /api/convenios',
    chamar: (h) =>
      http()
        .post('/api/convenios')
        .set(h)
        .send({ nome: unico('Convênio'), valor_sessao: 80 }),
    esperado: { ...G_R_I, outraClinica: 200 },
  },
  {
    rota: 'PUT /api/convenios/:id',
    chamar: (h, r) => http().put(`/api/convenios/${r.convenio}`).set(h).send({ ativo: false }),
    esperado: { ...G_R_I, outraClinica: 404 },
  },
  {
    rota: 'DELETE /api/convenios/:id',
    chamar: (h, r) => http().delete(`/api/convenios/${r.convenio}`).set(h),
    esperado: { ...G_R_I, outraClinica: 404 },
  },
  // ---------- Despesas (20–23) ----------
  {
    rota: 'GET /api/despesas',
    chamar: (h) => http().get('/api/despesas').set(h),
    esperado: { ...G_R_I, outraClinica: 200 },
    lista: true,
  },
  {
    rota: 'POST /api/despesas',
    chamar: (h) =>
      http()
        .post('/api/despesas')
        .set(h)
        .send({ descricao: 'Repasse', categoria: 'comissao', fisio_id: eq.fisio.fichaId, valor: 300 }),
    esperado: { ...G_R_I, outraClinica: 422 },
  },
  {
    rota: 'PUT /api/despesas/:id',
    chamar: (h, r) => http().put(`/api/despesas/${r.despesa}`).set(h).send({ status: 'pago' }),
    esperado: { ...G_R_I, outraClinica: 404 },
  },
  {
    rota: 'DELETE /api/despesas/:id',
    chamar: (h, r) => http().delete(`/api/despesas/${r.despesa}`).set(h),
    esperado: { ...G_R_I, outraClinica: 404 },
  },
  // ---------- Comissões (24, 25): a recepção não (10, item 3) ----------
  {
    rota: 'GET /api/financeiro/comissoes',
    chamar: (h) => http().get('/api/financeiro/comissoes').query({ mes: '2026-10' }).set(h),
    esperado: { ...SO_G, outraClinica: 200 },
    lista: true,
  },
  {
    rota: 'POST /api/financeiro/comissoes/gerar',
    chamar: (h) => http().post('/api/financeiro/comissoes/gerar').set(h).send({ mes: '2026-10' }),
    // a impersonação não lança contas a pagar (rota 25, @SemImpersonacao)
    esperado: { ...SO_G, impersonacao: 403, outraClinica: 200 },
  },
  // ---------- Marketing (26–29) ----------
  {
    rota: 'GET /api/marketing/status',
    chamar: (h) => http().get('/api/marketing/status').set(h),
    esperado: { ...G_R_I, outraClinica: 200 },
  },
  {
    rota: 'GET /api/campanhas',
    chamar: (h) => http().get('/api/campanhas').set(h),
    esperado: { ...G_R_I, outraClinica: 200 },
    lista: true,
  },
  {
    rota: 'POST /api/campanhas/enviar',
    chamar: (h) =>
      http()
        .post('/api/campanhas/enviar')
        .set(h)
        .send({ assunto: 'Novidades', corpo: 'Olá {{nome}}', filtro: 'todos' }),
    // a impersonação lê e não manda; a outra clínica não tem paciente com e-mail (400, = antigo)
    esperado: { ...G_R_I, impersonacao: 403, outraClinica: 400 },
  },
  {
    rota: 'POST /api/public/descadastro',
    chamar: (h, r) => http().post('/api/public/descadastro').set(h).send(r.descadastro),
    // pública: quem chama não importa, só o HMAC do link
    esperado: {
      gestor: 200,
      recepcao: 200,
      fisio: 200,
      outraClinica: 200,
      conta: 200,
      anonimo: 200,
      impersonacao: 200,
      superadmin: 200,
    },
  },
  // ---------- Redes sociais (30–37) ----------
  {
    rota: 'GET /api/social',
    chamar: (h) => http().get('/api/social').set(h),
    esperado: { ...G_R_I, outraClinica: 200 },
    lista: true,
  },
  {
    rota: 'GET /api/social/:id/imagem',
    chamar: (h, r) => http().get(`/api/social/${r.post}/imagem`).set(h),
    esperado: { ...G_R_I, gestor: 302, recepcao: 302, impersonacao: 302, outraClinica: 404 },
  },
  {
    rota: 'POST /api/social/:id/aprovar',
    chamar: (h, r) => http().post(`/api/social/${r.post}/aprovar`).set(h),
    esperado: { ...G_R_I, outraClinica: 404 },
  },
  {
    rota: 'POST /api/social/:id/ajustes',
    chamar: (h, r) => http().post(`/api/social/${r.post}/ajustes`).set(h).send({ comentario: 'Trocar a foto' }),
    esperado: { ...G_R_I, outraClinica: 404 },
  },
  {
    rota: 'GET /api/admin/social',
    chamar: (h) => http().get('/api/admin/social').set(h),
    esperado: SO_SA,
  },
  {
    rota: 'POST /api/admin/social',
    chamar: (h) =>
      http()
        .post('/api/admin/social')
        .set(h)
        .send({ clinica_id: eq.clinicaA, legenda: 'Post novo', imagem: jpeg().toString('base64') }),
    esperado: SO_SA,
  },
  {
    rota: 'PUT /api/admin/social/:id',
    chamar: (h, r) => http().put(`/api/admin/social/${r.post}`).set(h).send({ status: 'pendente' }),
    esperado: SO_SA,
  },
  {
    rota: 'DELETE /api/admin/social/:id',
    chamar: (h, r) => http().delete(`/api/admin/social/${r.post}`).set(h),
    esperado: SO_SA,
  },
  // ---------- Notificações (38, 39): toda a equipe; a impersonação só lê ----------
  {
    rota: 'GET /api/notificacoes',
    chamar: (h) => http().get('/api/notificacoes').set(h),
    esperado: {
      gestor: 200,
      recepcao: 200,
      fisio: 200,
      impersonacao: 200,
      outraClinica: 200,
      ...FORA,
      ...SEM_VINCULO,
    },
  },
  {
    rota: 'POST /api/notificacoes/lidas',
    chamar: (h) => http().post('/api/notificacoes/lidas').set(h),
    esperado: {
      gestor: 200,
      recepcao: 200,
      fisio: 200,
      impersonacao: 403,
      outraClinica: 200,
      ...FORA,
      ...SEM_VINCULO,
    },
  },
];

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  eq = await montarEquipe(app, banco.dono);
  // O superadmin fora da impersonação (a sessão de sempre, sem clínica)
  superadmin = { token: await sessaoDoBanco(banco.dono, eq.impersonacao.usuarioId) };
  await ligarPlanoSocial(banco.dono, eq.clinicaA);
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => zerarLimites(app));

describe('a matriz papel × ação da P4 (docs/desenho.md, 3.2)', () => {
  it('são as 39 rotas da P4 (4, P4), com o descadastro', () => {
    expect(ROTAS).toHaveLength(39);
  });

  describe.each(ROTAS)('$rota', ({ chamar, esperado, lista }) => {
    it.each(ATORES)('%s', async (ator) => {
      const r = await registros();
      const resposta: Response = await chamar(cabecalhos(ator), r);
      expect({ ator, status: resposta.status }).toEqual({ ator, status: esperado[ator] });
      if (esperado[ator] === 403) {
        expect(resposta.body.codigo).toMatch(/^(SEM_PERMISSAO|NAO_NA_IMPERSONACAO|sem_vinculo)$/);
      }
      if (esperado[ator] === 401) expect(resposta.body.codigo).toMatch(/^(NAO_AUTENTICADO|SESSAO_ENCERRADA)$/);
      // A outra clínica nunca vê nada da clínica A
      if (ator === 'outraClinica' && lista) {
        const corpo = JSON.stringify(resposta.body);
        for (const id of [eq.clinicaA, r.lead, r.pacote, r.pagamento, r.convenio, r.despesa, r.post]) {
          expect(corpo).not.toContain(id);
        }
      }
    });
  });
});

describe('a rota é a mesma em qualquer caixa, e a regra também (R0)', () => {
  it('o fisio em GET /API/DESPESAS e a recepção em GET /Api/Financeiro/Comissoes recebem 403', async () => {
    const r = await http().get('/API/DESPESAS').set(de(eq.fisio)).expect(403);
    expect(r.body.codigo).toBe('SEM_PERMISSAO');
    await http().get('/Api/Financeiro/Comissoes').set(de(eq.recepcao)).expect(403);
    await http().post('/API/LEADS').set(de(eq.fisio)).send({ nome: 'Lead Forjado' }).expect(403);
    const forjado = await banco.dono.selectFrom('leads').select('id').where('nome', '=', 'Lead Forjado').execute();
    expect(forjado).toEqual([]);
  });
});
