import { Global, Module } from '@nestjs/common';
import { Calendario } from './calendario.js';
import { Relogio } from './relogio.js';

@Global()
@Module({ providers: [Relogio, Calendario], exports: [Relogio, Calendario] })
export class DatasModule {}
