import { ArgumentsHost, BadRequestException, Catch, ExceptionFilter } from '@nestjs/common';
import type { Socket } from 'socket.io';
import type { ClientToServerEvents, ServerToClientEvents, WatchAck } from '../../contract/views/live';

/**
 * Answers a socket message the input door refused to its sender only, as an `exception` event with the door's words. A
 * message the client sent with an acknowledgement is acknowledged as not answered, so the client never waits for it.
 */
@Catch(BadRequestException)
export class InputRefusal implements ExceptionFilter<BadRequestException> {
  catch(refusal: BadRequestException, host: ArgumentsHost): void {
    host
      .switchToWs()
      .getClient<Socket<ClientToServerEvents, ServerToClientEvents>>()
      .emit('exception', { status: 400, message: refusal.message });
    const acknowledge = host.getArgs().find((arg): arg is (ack: WatchAck) => void => typeof arg === 'function');
    acknowledge?.({ answered: false });
  }
}
