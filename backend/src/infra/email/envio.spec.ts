import { enderecoDoRemetente, EnvioSmtp } from './envio.js';

// O envelope que vai ao SMTP: o remetente com o nome de quem manda (a
// clínica da campanha) e o endereço de sempre, a resposta e os cabeçalhos a
// mais, sempre numa linha só (quebra de linha em header de e-mail é injeção).

type Enviado = { from: unknown; replyTo?: string; headers?: Record<string, string> };

function smtpQueGuarda(): { envio: EnvioSmtp; enviados: Enviado[] } {
  const envio = new EnvioSmtp('smtp://localhost:1', 'PerFisio <nao-responda@perfisio.com.br>');
  const enviados: Enviado[] = [];
  const transporte = (envio as unknown as { transporte: { sendMail: (m: Enviado) => Promise<unknown> } }).transporte;
  vi.spyOn(transporte, 'sendMail').mockImplementation(async (m: Enviado) => {
    enviados.push(m);
    return {};
  });
  return { envio, enviados };
}

describe('o envelope do SMTP', () => {
  it('sem nada a mais, o remetente da configuração, sem Reply-To nem cabeçalhos', async () => {
    const { envio, enviados } = smtpQueGuarda();
    await envio.enviar({ para: 'a@b.c', assunto: 'Oi', html: '<p>Oi</p>' });
    expect(enviados).toEqual([
      expect.objectContaining({ from: 'PerFisio <nao-responda@perfisio.com.br>', to: 'a@b.c', subject: 'Oi' }),
    ]);
    expect(enviados[0]).not.toHaveProperty('replyTo');
    expect(enviados[0]).not.toHaveProperty('headers');
  });

  it('o nome da clínica no remetente (o endereço continua o do PerFisio), a resposta para ela e o List-Unsubscribe', async () => {
    const { envio, enviados } = smtpQueGuarda();
    await envio.enviar({
      para: 'a@b.c',
      assunto: 'Oi',
      html: 'x',
      nomeDoRemetente: 'Clínica "Boa"\r\nBcc: x@y.z <z>',
      responderPara: 'contato@clinica.com.br',
      cabecalhos: { 'List-Unsubscribe': '<https://www.perfisio.com.br/descadastro?c=1>\r\nBcc: x@y.z' },
    });
    expect(enviados[0]).toMatchObject({
      from: { name: 'Clínica  Boa Bcc: x@y.z  z', address: 'nao-responda@perfisio.com.br' },
      replyTo: 'contato@clinica.com.br',
      headers: { 'List-Unsubscribe': '<https://www.perfisio.com.br/descadastro?c=1> Bcc: x@y.z' },
    });
  });

  it('o endereço do remetente configurado, com ou sem nome', () => {
    expect(enderecoDoRemetente('PerFisio <nao-responda@perfisio.com.br>')).toBe('nao-responda@perfisio.com.br');
    expect(enderecoDoRemetente(' nao-responda@perfisio.com.br ')).toBe('nao-responda@perfisio.com.br');
  });
});
