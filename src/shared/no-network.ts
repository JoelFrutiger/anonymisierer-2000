/**
 * Closes the network for Node code of the calling process. Chromium's request
 * filter does not see sockets opened by Node, and a library must not be able
 * to load anything or report anything by accident.
 */
import dgram from 'node:dgram'
import dns from 'node:dns'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'

export function blockNodeNetwork(): void {
  // http, https, tls, fetch and WebSocket all end up here.
  net.Socket.prototype.connect = function blockedConnect(this: net.Socket) {
    return this.destroy(blocked())
  }
  dgram.Socket.prototype.bind = refuse
  dgram.Socket.prototype.connect = refuse
  dgram.Socket.prototype.send = refuse

  // A name lookup alone already sends data.
  for (const target of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
    for (const name of Object.getOwnPropertyNames(target)) {
      if (/^(lookup|resolve|reverse)/.test(name)) Object.assign(target, { [name]: refuse })
    }
  }
  syncBuiltinESMExports()
}

function blocked(): Error {
  return new Error('Netzwerkzugriff ist gesperrt')
}

function refuse(): never {
  throw blocked()
}
