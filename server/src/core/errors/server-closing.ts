/** The server closes: a command that waits on a step ends without an end, and it runs again at the next start. */
export class ServerClosing extends Error {
  constructor() {
    super('the server is closing');
    this.name = 'ServerClosing';
  }
}
