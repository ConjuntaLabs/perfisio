import { Global, Module } from '@nestjs/common';
import { OrigensConfiaveis } from './origens-confiaveis.js';

@Global()
@Module({ providers: [OrigensConfiaveis], exports: [OrigensConfiaveis] })
export class CorsModule {}
