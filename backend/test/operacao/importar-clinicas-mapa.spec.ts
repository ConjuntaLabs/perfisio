import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { BancoService } from '../../src/infra/banco/banco.service.js';
import {
  analisarCsv,
  ARQUIVO_DO_MAPA,
  fichaDoArquivo,
  importarClinicasMapa,
  nomeSemConteudo,
} from '../../src/modulos/clinicas-mapa/importacao.js';
import { configDeTeste, criarAppDeTeste } from '../apoio/app.js';
import { criarBancoDeTeste, type BancoDeTeste } from '../apoio/banco.js';

// O comando importar:clinicas-mapa (o diretório do `main` do antigo, agora
// fora da subida da API): idempotente pelo place_id, o nome sem conteúdo
// nasce oculto (bae5ae8) e não volta a se esconder, a categoria em inglês
// entra traduzida (d84a0bf), cada campo entra limpo, e o que a equipe e a
// clínica fizeram (a situação, a clínica, o slug) não muda na reimportação.

let banco: BancoDeTeste;
let app: NestExpressApplication;
let pasta: string;

const CABECALHO = 'place_id,nome,tipo,categoria,endereco,rua,bairro,cidade,uf,cep,telefone,site,lat,lng';

function arquivo(nome: string, linhas: string[]): string {
  const caminho = join(pasta, nome);
  writeFileSync(caminho, gzipSync(Buffer.from([CABECALHO, ...linhas].join('\n'), 'utf8')));
  return caminho;
}

const LINHAS = [
  'ChIJ_um_aaaaaaa,Fisiocenter,clinica,Physical therapy clinic,"R. do Progresso, 429 - Recife - PE","R. do Progresso, 429",Soledade,Recife/PE,PE,50070050,8130917475,http://fisiocenter.com.br,-8.0583847,-34.8921907',
  'ChIJ_dois_aaaaa,Fisiocenter,profissional,Fisioterapeuta,,,Boa Viagem,Recife/PE,PE,51020-000,81999998888,,,',
  'ChIJ_tres_aaaaa,-,clinica,Clínica de Fisioterapia,,,,Recife/PE,PE,,,,,',
  'ChIJ_quatro_aaa,0,outro,,,,,Olinda/PE,pe,123,12,javascript:alert(1),91,10',
  'ChIJ_cinco_aaaa,<script>alert(1)</script> Studio,inventado,Pilates studio,,,,Cidade Sem UF,XX,,,https://studio.com.br,,',
  'ChIJ_um_aaaaaaa,Repetida no Arquivo,clinica,,,,,Recife/PE,PE,,,,,',
  'curto,Sem Place Id Bom,clinica,,,,,Recife/PE,PE,,,,,',
  'ChIJ_seis_aaaaa,,clinica,,,,,Recife/PE,PE,,,,,',
  'linha,com,colunas,a,menos',
];

beforeAll(async () => {
  banco = await criarBancoDeTeste();
  app = await criarAppDeTeste(configDeTeste(banco.urlApp));
  pasta = mkdtempSync(join(tmpdir(), 'pf-mapa-'));
});

afterAll(async () => {
  rmSync(pasta, { recursive: true, force: true });
  await app.close();
  await banco.destruir();
});

const fichas = () =>
  banco.dono
    .selectFrom('clinicas_mapa')
    .select([
      'place_id',
      'slug',
      'nome',
      'tipo',
      'categoria',
      'cidade',
      'uf',
      'cep',
      'telefone',
      'site',
      'lat',
      'lng',
      'status',
    ])
    .orderBy('place_id')
    .execute();

describe('o comando importar:clinicas-mapa', () => {
  it('importa limpo: a categoria traduzida, o nome sem conteúdo oculto, o slug único, o place_id repetido e o sem nome de fora', async () => {
    const caminho = arquivo('primeira.csv.gz', LINHAS);
    const r = await importarClinicasMapa(app.get(BancoService, { strict: false }), caminho);
    expect(r).toEqual({ lidas: 5, ignoradas: 3, novas: 5, atualizadas: 0, ocultas: 2, traduzidas: 0 });
    const porPlace = Object.fromEntries((await fichas()).map((f) => [f.place_id, f]));
    expect(porPlace['ChIJ_um_aaaaaaa']).toMatchObject({
      slug: 'fisiocenter-recife-pe',
      categoria: 'Clínica de fisioterapia',
      cep: '50070050',
      telefone: '8130917475',
      site: 'http://fisiocenter.com.br',
      lat: '-8.0583847',
      status: 'nova',
    });
    expect(porPlace['ChIJ_dois_aaaaa']).toMatchObject({
      slug: 'fisiocenter-recife-pe-2',
      tipo: 'profissional',
      cep: '51020000',
    });
    expect(porPlace['ChIJ_tres_aaaaa']).toMatchObject({ nome: '-', status: 'oculta' });
    // O que não serve fica nulo: o CEP curto, o telefone curto, o javascript:, a latitude fora da faixa, a UF minúscula
    expect(porPlace['ChIJ_quatro_aaa']).toMatchObject({
      nome: '0',
      status: 'oculta',
      cep: null,
      telefone: null,
      site: null,
      lat: null,
      uf: 'PE',
    });
    // Sem < e >, o tipo desconhecido vira "outro", a cidade fora do formato fica nula
    expect(porPlace['ChIJ_cinco_aaaa']).toMatchObject({
      nome: 'script alert(1) /script Studio',
      tipo: 'outro',
      categoria: 'Estúdio de pilates',
      cidade: null,
      uf: null,
    });
  });

  it('rodar de novo com o mesmo arquivo não muda nada (nem o carimbo)', async () => {
    const antes = await banco.dono.selectFrom('clinicas_mapa').select(['id', 'atualizado_em']).orderBy('id').execute();
    const r = await importarClinicasMapa(app.get(BancoService, { strict: false }), join(pasta, 'primeira.csv.gz'));
    expect(r).toMatchObject({ novas: 0, atualizadas: 0, traduzidas: 0 });
    expect(
      await banco.dono.selectFrom('clinicas_mapa').select(['id', 'atualizado_em']).orderBy('id').execute(),
    ).toEqual(antes);
  });

  it('a planilha nova: acrescenta e atualiza os dados; a situação, a clínica e o slug ficam; a ficha mostrada à mão não volta a se esconder; a categoria em inglês do banco é traduzida', async () => {
    const clinica = await banco.dono
      .insertInto('clinicas')
      .values({ nome: 'Dona da Ficha' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await banco.dono
      .updateTable('clinicas_mapa')
      .set({ status: 'claimada', clinica_id: clinica.id })
      .where('place_id', '=', 'ChIJ_um_aaaaaaa')
      .execute();
    await banco.dono
      .updateTable('clinicas_mapa')
      .set({ status: 'nova' })
      .where('place_id', '=', 'ChIJ_tres_aaaaa')
      .execute();
    await banco.dono
      .updateTable('clinicas_mapa')
      .set({ categoria: 'Gym' })
      .where('place_id', '=', 'ChIJ_dois_aaaaa')
      .execute();
    const segunda = arquivo('segunda.csv.gz', [
      'ChIJ_um_aaaaaaa,Fisiocenter Renovada,clinica,Clínica de fisioterapia,Endereço Novo,,,Recife/PE,PE,,8130917475,,,',
      'ChIJ_tres_aaaaa,-,clinica,Clínica de Fisioterapia,,,,Recife/PE,PE,,,,,',
      'ChIJ_sete_aaaaa,Fisiocenter,clinica,,,,,Recife/PE,PE,,,,,',
    ]);
    const r = await importarClinicasMapa(app.get(BancoService, { strict: false }), segunda);
    expect(r).toEqual({ lidas: 3, ignoradas: 0, novas: 1, atualizadas: 1, ocultas: 0, traduzidas: 1 });
    const porPlace = Object.fromEntries((await fichas()).map((f) => [f.place_id, f]));
    expect(porPlace['ChIJ_um_aaaaaaa']).toMatchObject({
      nome: 'Fisiocenter Renovada',
      slug: 'fisiocenter-recife-pe',
      status: 'claimada',
    });
    const assumida = await banco.dono
      .selectFrom('clinicas_mapa')
      .select('clinica_id')
      .where('place_id', '=', 'ChIJ_um_aaaaaaa')
      .executeTakeFirstOrThrow();
    expect(assumida.clinica_id).toBe(clinica.id);
    expect(porPlace['ChIJ_tres_aaaaa']).toMatchObject({ status: 'nova' });
    expect(porPlace['ChIJ_dois_aaaaa']).toMatchObject({ categoria: 'Academia' });
    // O slug da nova não toma o de ninguém (nem o de uma ficha que não veio nesta planilha)
    expect(porPlace['ChIJ_sete_aaaaa']).toMatchObject({ slug: 'fisiocenter-recife-pe-3', status: 'nova' });
    expect(await banco.dono.selectFrom('clinicas_mapa').select('id').execute()).toHaveLength(6);
  });

  it('o arquivo do repositório: o mesmo do server/dados do antigo, 23.779 fichas, todas aproveitadas, 8 com o nome sem conteúdo', () => {
    const doBackend = readFileSync(ARQUIVO_DO_MAPA);
    const doAntigo = join('..', 'server', 'dados', 'clinicas-mapa.csv.gz');
    // Enquanto o antigo existir (até a virada), as duas cópias são o mesmo arquivo
    if (existsSync(doAntigo)) {
      const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
      expect(hash(doBackend)).toBe(hash(readFileSync(doAntigo)));
    }
    const linhas = analisarCsv(gunzipSync(doBackend).toString('utf8'));
    const fichasDoArquivo = linhas.map(fichaDoArquivo);
    expect(linhas).toHaveLength(23_779);
    expect(fichasDoArquivo.filter((f) => f === null)).toEqual([]);
    expect(new Set(fichasDoArquivo.map((f) => f?.place_id)).size).toBe(23_779);
    expect(
      fichasDoArquivo
        .filter((f) => f && nomeSemConteudo(f.nome))
        .map((f) => f?.nome)
        .sort(),
    ).toEqual(['-', '-', '.', '.', '.', '.', '0', 'A']);
    // As categorias conhecidas em inglês não sobram
    expect(fichasDoArquivo.some((f) => f?.categoria === 'Physical therapy clinic')).toBe(false);
  });
});
