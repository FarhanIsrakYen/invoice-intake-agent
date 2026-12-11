import { Controller, Get } from '@nestjs/common';

@Controller()
export class AppController {
  @Get()
  index() {
    return { service: 'invoice-intake-agent', version: '0.1.0', status: 'ok' };
  }
}
