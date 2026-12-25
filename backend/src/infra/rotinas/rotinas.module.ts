import { Global, Module } from '@nestjs/common';
import { RotinasService } from './rotinas.service.js';

@Global()
@Module({ providers: [RotinasService], exports: [RotinasService] })
export class RotinasModule {}
