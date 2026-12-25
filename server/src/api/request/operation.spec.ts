import 'reflect-metadata';
import { Controller, Get, Module, Param, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { AddressInfo } from 'net';
import { currentOperations, onOperationEnd, recordStatement, type OperationReport } from '../../core/runtime/operation';
import { RequestOperation } from './operation';

@Controller()
class ThingsController {
  @Get('things/:id')
  thing(@Param('id') id: string): string {
    recordStatement(currentOperations(), { text: 'SELECT * FROM things WHERE id = $1', values: [id], rows: 1 });
    return id;
  }
}

@Module({ controllers: [ThingsController] })
class ThingsModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestOperation).forRoutes('{*path}');
  }
}

describe('RequestOperation', () => {
  let app: NestExpressApplication;
  let base: string;
  let stop: () => void;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [ThingsModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    stop = () => undefined;
  });

  afterEach(async () => {
    stop();
    await app.close();
  });

  /** Sends a GET and waits for the operation of that request to end. */
  async function get(path: string): Promise<OperationReport> {
    const ended = new Promise<OperationReport>((resolve) => {
      stop = onOperationEnd(resolve);
    });
    await (await fetch(`${base}${path}`)).text();
    return ended;
  }

  it('names a GET by its route pattern and holds the statements its handler sent', async () => {
    const report = await get('/things/7');
    expect(report).toMatchObject({ kind: 'request', name: 'GET /things/:id' });
    expect(report.statements.map((one) => one.text)).toEqual(['SELECT * FROM things WHERE id = $1']);
  });

  it('names a request that no route took', async () => {
    const report = await get('/nothing-here');
    expect(report).toMatchObject({ kind: 'request', name: 'GET (no route)', statements: [] });
  });
});
