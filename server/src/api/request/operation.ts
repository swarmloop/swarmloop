import { Injectable, type NestMiddleware } from '@nestjs/common';
import { inOperation } from '../../core/runtime/operation';

interface OperatedRequest {
  method: string;
  path: string;
  baseUrl: string;
  route?: { path?: unknown };
}

interface OperatedResponse {
  once(event: 'close', listener: () => void): unknown;
}

/** The route pattern routing resolved, as `GET /runs/:key`, or `GET (no route)` when no route took the request. */
function operationName(req: OperatedRequest): string {
  const pattern = req.route?.path;
  return `${req.method} ${typeof pattern === 'string' ? `${req.baseUrl}${pattern}` : '(no route)'}`;
}

/**
 * Runs every request inside an operation that counts its queries, from its arrival until its response closes.
 * Routing has not run yet when it starts, so the operation is named by the route pattern once the response closes.
 */
@Injectable()
export class RequestOperation implements NestMiddleware {
  use(req: OperatedRequest, res: OperatedResponse, next: () => void): void {
    void inOperation({ kind: 'request', name: `${req.method} ${req.path}` }, (operation) => {
      const closed = new Promise<void>((resolve) => {
        res.once('close', () => {
          operation.rename(operationName(req));
          resolve();
        });
      });
      next();
      return closed;
    });
  }
}
