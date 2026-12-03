import { Global, Module } from '@nestjs/common';
import { CONFIG, type Config } from '../../config/config.js';
import { EmailService } from './email.service.js';
import { EnvioDeEmail, EnvioSmtp } from './envio.js';

@Global()
@Module({
  providers: [
    {
      provide: EnvioDeEmail,
      inject: [CONFIG],
      useFactory: (config: Config) => new EnvioSmtp(config.SMTP_URL, config.EMAIL_REMETENTE),
    },
    EmailService,
  ],
  exports: [EmailService],
})
export class EmailModule {}
