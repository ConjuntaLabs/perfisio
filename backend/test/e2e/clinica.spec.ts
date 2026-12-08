import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { ResolvedorDeDns } from '../../src/modulos/clinica/dominios.js';
import { armazenamentoPublico, configDeTeste, criarAppDeTeste, zerarLimites } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';
import { ControleDeAcessoP1 } from '../apoio/controles-de-acesso.js';
import { emBase64, montarEquipe, type Equipe } from '../apoio/equipe.js';
import { cadastrar, comToken, criarUsuario, entrar } from '../apoio/identidade.js';
import { EXIF_COM_GPS, gif, HTML, jpeg, png, pngComMetadados, SVG } from '../apoio/imagens.js';

// A clínica (docs/desenho.md, 4, P2, rotas 1–5 e 28–31): o cadastro e o
// perfil público, o logo no balde público e o domínio próprio.

/** O DNS dos testes: cada domínio responde o que o caso pôs aqui */
class DnsDeTeste extends ResolvedorDeDns {
  readonly cnames = new Map<string, string[]>();
  readonly ips = new Map<string, string[]>();

  async cname(host: string): Promise<string[]> {
    const r = this.cnames.get(host);
    if (!r) throw Object.assign(new Error('ENODATA'), { code: 'ENODATA' });
    return r;
  }

  async ipv4(host: string): Promise<string[]> {
    const r = this.ips.get(host);
    if (!r) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
    return r;
  }
}

let banco: BancoDeTeste;
let app: NestExpressApplication;
const dns = new DnsDeTeste();
const ALVO = 'app.perfisio.teste';

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp), [ControleDeAcessoP1], [[ResolvedorDeDns, dns]]);
});

afterAll(async () => {
  await app.close();
  await banco.destruir();
});

beforeEach(() => zerarLimites(app));

const http = () => request(app.getHttpServer());

describe('GET /api/clinica', () => {
  it('devolve o shape do antigo (o que configuracoes, dashboard e cartao leem), mais logo_url, a qualquer papel', async () => {
    const { gestora, recepcao, fisio, clinicaId } = await montarEquipe(app, 'Clínica Ler');
    const r = await http().get('/api/clinica').set(comToken(gestora.token)).expect(200);
    expect(r.body).toEqual({
      id: clinicaId,
      nome: 'Clínica Ler',
      slug: 'clinica-ler',
      cnpj: null,
      telefone: null,
      email: gestora.email,
      endereco: null,
      horario: null,
      resp_tecnico: null,
      // A clínica nasce com a agenda online ligada (a P7: a tela de configurações já a mostrava ligada)
      perfil: { agenda_online: true },
      ativa: true,
      plano_social: false,
      dominio: null,
      dominio_status: 'nenhum',
      assinatura_status: 'gratuito',
      licencas: 0,
      criado_em: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
      tem_logo: false,
      logo_url: null,
    });
    for (const membro of [recepcao, fisio]) {
      const lido = await http().get('/api/clinica').set(comToken(membro.token)).expect(200);
      expect(lido.body.id).toBe(clinicaId);
    }
    await http().get('/api/clinica').expect(401);
  });
});

describe('PUT /api/clinica', () => {
  it('ausente ou null não muda, "" limpa (R20); o CNPJ guarda os dígitos; o perfil junta as chaves e descarta as outras', async () => {
    const { gestora, clinicaId } = await montarEquipe(app);
    await http()
      .put('/api/clinica')
      .set(comToken(gestora.token))
      .send({
        cnpj: '12.345.678/0001-90',
        telefone: '(53) 99999-0000',
        endereco: 'Rua A, 1',
        horario: 'Seg a sex\n8h às 18h',
        resp_tecnico: 'Dra. Ana',
        perfil: { titulo: 'Fisio em Pelotas', visivel: true, agenda_online: false, invasora: 'x' },
      })
      .expect(200);
    const r = await http()
      .put('/api/clinica')
      .set(comToken(gestora.token))
      .send({ nome: null, endereco: '', telefone: null, perfil: { bio: 'Cuidamos de você', titulo: '' } })
      .expect(200);
    expect(r.body).toMatchObject({
      nome: 'Clínica Movimento',
      cnpj: '12345678000190',
      telefone: '(53) 99999-0000',
      endereco: null,
      horario: 'Seg a sex\n8h às 18h',
      resp_tecnico: 'Dra. Ana',
      perfil: { bio: 'Cuidamos de você', visivel: true, agenda_online: false },
    });
    expect(r.body.perfil).not.toHaveProperty('titulo');
    expect(r.body.perfil).not.toHaveProperty('invasora');
    const auditada = await banco.dono
      .selectFrom('auditoria')
      .select('detalhes')
      .where('acao', '=', 'clinica.alterar')
      .where('clinica_id', '=', clinicaId)
      .orderBy('quando', 'desc')
      .executeTakeFirstOrThrow();
    expect(auditada.detalhes).toEqual({ campos: ['endereco', 'perfil'] });
  });

  it('valida cada campo: CNPJ, nome vazio ou com <, telefone, o tipo e o tamanho das chaves do perfil', async () => {
    const { gestora } = await cadastrar(app).then((g) => ({ gestora: g }));
    const casos: Array<[Record<string, unknown>, string]> = [
      [{ cnpj: '123' }, 'cnpj'],
      [{ nome: '' }, 'nome'],
      [{ nome: '<img src=x onerror=alert(1)>' }, 'nome'],
      [{ telefone: '123' }, 'telefone'],
      [{ email: 'sem-arroba' }, 'email'],
      [{ resp_tecnico: 'Dr. <b>' }, 'resp_tecnico'],
      [{ perfil: { visivel: 'sim' } }, 'perfil.visivel'],
      [{ perfil: { titulo: 'x'.repeat(121) } }, 'perfil.titulo'],
      [{ perfil: 'texto' }, 'perfil'],
    ];
    for (const [corpo, campo] of casos) {
      const r = await http().put('/api/clinica').set(comToken(gestora.token)).send(corpo);
      expect({ corpo, status: r.status, campo: r.body.campo }).toEqual({ corpo, status: 422, campo });
    }
  });

  it('só o gestor muda a clínica: a recepção e o fisio recebem 403 e nada muda', async () => {
    const { recepcao, fisio, gestora } = await montarEquipe(app);
    for (const membro of [recepcao, fisio]) {
      const r = await http().put('/api/clinica').set(comToken(membro.token)).send({ nome: 'Tomada' }).expect(403);
      expect(r.body.codigo).toBe('SEM_PERMISSAO');
    }
    const lido = await http().get('/api/clinica').set(comToken(gestora.token)).expect(200);
    expect(lido.body.nome).toBe('Clínica Movimento');
  });
});

describe('o logo (balde público)', () => {
  it('o tipo vem do conteúdo, sem os metadados; a chave é nova a cada envio e a anterior sai do balde depois do commit', async () => {
    const { gestora, clinicaId } = await montarEquipe(app);
    const balde = armazenamentoPublico(app);
    // O mime declarado é ignorado: é um PNG
    await http()
      .post('/api/clinica/logo')
      .set(comToken(gestora.token))
      .send(emBase64(pngComMetadados(), 'image/jpeg'))
      .expect(200, { ok: true });
    const primeiro = await http().get('/api/clinica').set(comToken(gestora.token)).expect(200);
    expect(primeiro.body.tem_logo).toBe(true);
    const chave1 = String(primeiro.body.logo_url).replace('https://midia.teste/publico/', '');
    expect(chave1).toMatch(new RegExp(`^clinicas/${clinicaId}/[0-9a-f-]{36}\\.png$`));
    const guardado = balde.arquivos.get(chave1);
    expect(guardado?.tipo).toBe('image/png');
    expect(Buffer.from(guardado?.dados ?? []).toString('latin1')).not.toContain('GPSLatitude');

    await http().post('/api/clinica/logo').set(comToken(gestora.token)).send(emBase64(jpeg())).expect(200);
    const segundo = await http().get('/api/clinica').set(comToken(gestora.token)).expect(200);
    const chave2 = String(segundo.body.logo_url).replace('https://midia.teste/publico/', '');
    expect(chave2).not.toBe(chave1);
    expect(balde.arquivos.has(chave1)).toBe(false);
    expect(Buffer.from(balde.arquivos.get(chave2)?.dados ?? []).toString('latin1')).not.toContain(
      EXIF_COM_GPS.slice(6),
    );
    const fila = await banco.dono
      .selectFrom('arquivos_a_remover')
      .select(['balde', 'motivo', 'removido_em'])
      .where('chave', '=', chave1)
      .executeTakeFirstOrThrow();
    expect(fila).toMatchObject({ balde: 'publico', motivo: 'logo_trocado', removido_em: expect.any(Date) });

    await http().delete('/api/clinica/logo').set(comToken(gestora.token)).expect(200, { ok: true });
    expect(balde.arquivos.has(chave2)).toBe(false);
    const sem = await http().get('/api/clinica').set(comToken(gestora.token)).expect(200);
    expect(sem.body).toMatchObject({ tem_logo: false, logo_url: null });
  });

  it('recusa o que não é JPEG, PNG ou WebP pelo conteúdo (HTML disfarçado, SVG, GIF), o grande demais e o lixo (R19)', async () => {
    const { gestora } = await cadastrar(app).then((g) => ({ gestora: g }));
    const balde = armazenamentoPublico(app);
    const antes = balde.arquivos.size;
    for (const [dados, mime] of [
      [HTML, 'image/png'],
      [SVG, 'image/png'],
      [gif(), 'image/gif'],
    ] as const) {
      const r = await http().post('/api/clinica/logo').set(comToken(gestora.token)).send(emBase64(dados, mime));
      expect(r.status).toBe(422);
      expect(r.body).toMatchObject({ codigo: 'TIPO_DE_ARQUIVO_INVALIDO', campo: 'dados' });
    }
    const lixo = await http()
      .post('/api/clinica/logo')
      .set(comToken(gestora.token))
      .send({ dados: '%%%não é base64%%%', mime: 'image/png' })
      .expect(422);
    expect(lixo.body.codigo).toBe('TIPO_DE_ARQUIVO_INVALIDO');
    // 4 MB + 1 byte decodificados: 413 do arquivo (o corpo, de ~5,6 MB, passa no limite da rota)
    const grande = Buffer.concat([png(), Buffer.alloc(4 * 1024 * 1024 + 1 - png().length)]);
    const r = await http().post('/api/clinica/logo').set(comToken(gestora.token)).send(emBase64(grande)).expect(413);
    expect(r.body).toMatchObject({ codigo: 'ARQUIVO_GRANDE_DEMAIS', campo: 'dados' });
    expect(balde.arquivos.size).toBe(antes);
  });

  it('o limite do corpo é por rota: 6 MB no envio da imagem (em qualquer caixa), 1 MB no resto', async () => {
    const { gestora } = await cadastrar(app).then((g) => ({ gestora: g }));
    // ~2,7 MB de base64: passa na rota do logo, mesmo com o caminho em maiúsculas (o que vem depois
    // do fim do JPEG não vai ao balde)
    const media = Buffer.concat([jpeg(), Buffer.alloc(2 * 1024 * 1024)]);
    await http().post('/API/Clinica/Logo').set(comToken(gestora.token)).send(emBase64(media)).expect(200);
    const noResto = await http()
      .put('/api/clinica')
      .set(comToken(gestora.token))
      .send({ horario: 'x'.repeat(2 * 1024 * 1024) })
      .expect(413);
    expect(noResto.body.codigo).toBe('CONTEUDO_GRANDE_DEMAIS');
    const acimaDe6 = await http()
      .post('/api/clinica/logo')
      .set(comToken(gestora.token))
      .send({ dados: 'A'.repeat(6 * 1024 * 1024 + 10) })
      .expect(413);
    expect(acimaDe6.body.codigo).toBe('CONTEUDO_GRANDE_DEMAIS');
  });

  it('a recepção e o fisio não mexem no logo', async () => {
    const { recepcao, fisio } = await montarEquipe(app);
    for (const membro of [recepcao, fisio]) {
      await http().post('/api/clinica/logo').set(comToken(membro.token)).send(emBase64(png())).expect(403);
      await http().delete('/api/clinica/logo').set(comToken(membro.token)).expect(403);
    }
  });

  it('GET /api/public/clinica-logo/:id: 302 para o CDN pelo slug ou pelo uuid, só da clínica no ar e com logo', async () => {
    const { gestora, clinicaId } = await montarEquipe(app, 'Clínica Logo Público');
    await http().get('/api/public/clinica-logo/clinica-logo-publico').expect(404);
    await http().post('/api/clinica/logo').set(comToken(gestora.token)).send(emBase64(png())).expect(200);
    const { body } = await http().get('/api/clinica').set(comToken(gestora.token)).expect(200);
    for (const id of ['clinica-logo-publico', clinicaId, clinicaId.toUpperCase()]) {
      const r = await http().get(`/api/public/clinica-logo/${id}?v=123`).expect(302);
      expect(r.headers.location).toBe(body.logo_url);
      expect(r.headers['cache-control']).toBe('public, max-age=60');
    }
    await banco.dono.updateTable('clinicas').set({ ativa: false }).where('id', '=', clinicaId).execute();
    await http().get('/api/public/clinica-logo/clinica-logo-publico').expect(404);
  });
});

describe('o domínio próprio', () => {
  let equipe: Equipe;
  beforeAll(async () => {
    equipe = await montarEquipe(app, 'Clínica Domínio');
  });

  it('PUT limpa o domínio (esquema, porta, caminho, maiúsculas) e o deixa pendente; GET devolve o shape do antigo', async () => {
    const r = await http()
      .put('/api/dominio')
      .set(comToken(equipe.gestora.token))
      .send({ dominio: ' https://WWW.ClinicaDominio.com.br:443/agenda?x=1 ' })
      .expect(200);
    expect(r.body).toEqual({
      ok: true,
      dominio: 'www.clinicadominio.com.br',
      alvo: ALVO,
      status: 'pendente',
      registro: { automatico: false, motivo: expect.stringContaining('Dokploy') },
    });
    const lido = await http().get('/api/dominio').set(comToken(equipe.gestora.token)).expect(200);
    expect(lido.body).toEqual({
      nome: 'Clínica Domínio',
      dominio: 'www.clinicadominio.com.br',
      dominio_status: 'pendente',
      dominio_verificado_em: null,
      alvo: ALVO,
      automatico: false,
    });
  });

  it('recusa os hosts do sistema, os subdomínios nossos, IP e formato errado; aceita os domínios de teste', async () => {
    for (const dominio of [
      ALVO,
      'app.teste',
      'site.teste',
      'curto.teste',
      'www.curto.teste',
      'perfisio.com.br',
      'app2.perfisio.com.br',
      'perfis.io',
      'qualquer.localhost',
      '10.0.0.1',
      '-x.com.br',
      'semponto',
    ]) {
      const r = await http().put('/api/dominio').set(comToken(equipe.gestora.token)).send({ dominio });
      expect({ dominio, status: r.status, codigo: r.body.codigo }).toEqual({
        dominio,
        status: 422,
        codigo: 'DOMINIO_INVALIDO',
      });
    }
    const teste = await http()
      .put('/api/dominio')
      .set(comToken(equipe.gestora.token))
      .send({ dominio: 'movimento.clinica.localhost' })
      .expect(200);
    expect(teste.body.dominio).toBe('movimento.clinica.localhost');
  });

  it('o domínio de outra clínica não se toma: 409 DOMINIO_EM_USO, e o dela continua', async () => {
    const outra = await cadastrar(app, { clinica: 'Clínica Dona' });
    await http().put('/api/dominio').set(comToken(outra.token)).send({ dominio: 'dona.com.br' }).expect(200);
    const r = await http()
      .put('/api/dominio')
      .set(comToken(equipe.gestora.token))
      .send({ dominio: 'DONA.com.br' })
      .expect(409);
    expect(r.body.codigo).toBe('DOMINIO_EM_USO');
    const daOutra = await http().get('/api/dominio').set(comToken(outra.token)).expect(200);
    expect(daOutra.body.dominio).toBe('dona.com.br');
  });

  it('verificar: o CNAME para o alvo (ou o mesmo A) ativa; o que aponta para outro lugar fica pendente', async () => {
    const gestora = await cadastrar(app);
    await http().post('/api/dominio/verificar').set(comToken(gestora.token)).expect(400);
    await http().put('/api/dominio').set(comToken(gestora.token)).send({ dominio: 'ativa.com.br' }).expect(200);

    dns.cnames.set('ativa.com.br', ['outro.host.com.']);
    const errado = await http().post('/api/dominio/verificar').set(comToken(gestora.token)).expect(200);
    expect(errado.body).toEqual({
      ok: false,
      via: 'CNAME',
      valor: 'outro.host.com',
      dominio: 'ativa.com.br',
      alvo: ALVO,
      status: 'pendente',
    });
    dns.cnames.delete('ativa.com.br');
    const semDns = await http().post('/api/dominio/verificar').set(comToken(gestora.token)).expect(200);
    expect(semDns.body).toMatchObject({ ok: false, via: null, erro: expect.any(String), status: 'pendente' });

    dns.ips.set('ativa.com.br', ['203.0.113.5']);
    dns.ips.set(ALVO, ['203.0.113.5']);
    const certo = await http().post('/api/dominio/verificar').set(comToken(gestora.token)).expect(200);
    expect(certo.body).toMatchObject({ ok: true, via: 'A', status: 'ativo' });
    const lido = await http().get('/api/dominio').set(comToken(gestora.token)).expect(200);
    expect(lido.body).toMatchObject({ dominio_status: 'ativo', dominio_verificado_em: expect.any(String) });

    // Trocar o domínio volta a pendente; apagar volta a nenhum
    await http().put('/api/dominio').set(comToken(gestora.token)).send({ dominio: 'nova.com.br' }).expect(200);
    await http().delete('/api/dominio').set(comToken(gestora.token)).expect(200, { ok: true });
    const apagado = await http().get('/api/dominio').set(comToken(gestora.token)).expect(200);
    expect(apagado.body).toMatchObject({ dominio: null, dominio_status: 'nenhum', dominio_verificado_em: null });
  });

  it('verificar tem limite: a 11ª conferência na hora dá 429', async () => {
    const gestora = await cadastrar(app);
    await http().put('/api/dominio').set(comToken(gestora.token)).send({ dominio: 'limite.com.br' }).expect(200);
    for (let i = 0; i < 10; i++) await http().post('/api/dominio/verificar').set(comToken(gestora.token)).expect(200);
    const r = await http().post('/api/dominio/verificar').set(comToken(gestora.token)).expect(429);
    expect(r.body.codigo).toBe('LIMITE_DE_TENTATIVAS');
  });

  it('só o gestor; e a impersonação não troca nem apaga o domínio', async () => {
    for (const membro of [equipe.recepcao, equipe.fisio]) {
      await http().get('/api/dominio').set(comToken(membro.token)).expect(403);
      await http().put('/api/dominio').set(comToken(membro.token)).send({ dominio: 'x.com.br' }).expect(403);
      await http().delete('/api/dominio').set(comToken(membro.token)).expect(403);
      await http().post('/api/dominio/verificar').set(comToken(membro.token)).expect(403);
    }
    const admin = await criarUsuario(banco.dono, { superadmin: true });
    const tokenAdmin = await entrar(app, admin.email);
    const imp = await http().post(`/api/_p1/impersonar/${equipe.clinicaId}`).set(comToken(tokenAdmin)).expect(200);
    const token = imp.body.token as string;
    await http().get('/api/dominio').set(comToken(token)).expect(200);
    for (const [metodo, corpo] of [
      ['put', { dominio: 'imp.com.br' }],
      ['delete', {}],
    ] as const) {
      const r = await http()[metodo]('/api/dominio').set(comToken(token)).send(corpo).expect(403);
      expect(r.body.codigo).toBe('NAO_NA_IMPERSONACAO');
    }
  });
});
