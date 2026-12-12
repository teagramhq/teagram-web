/**
 * The window a ping came from. A tab pings over the message port the worker sent it (`port`), so the
 * ping's source is that port, not a client: the client the port was sent to is recorded here.
 */
const portClients: WeakMap<object, Client> = new WeakMap();

export function setPortClient(port: object, client: Client) {
  portClients.set(port, client);
}

export function getPingClient(source: MessageEventSource): Client {
  return portClients.get(source) ?? source as any as Client;
}
