import type { WebSocket } from '@fastify/websocket';

/** Fans events out to every connected device, which is how they stay in sync. */
export class Hub {
  private sockets = new Map<WebSocket, string>();

  add(socket: WebSocket, deviceId: string): void {
    this.sockets.set(socket, deviceId);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => this.sockets.delete(socket));
  }

  broadcast(event: { type: string; [key: string]: unknown }): void {
    const data = JSON.stringify(event);
    for (const socket of this.sockets.keys()) {
      if (socket.readyState === socket.OPEN) socket.send(data);
    }
  }

  disconnect(deviceId: string): void {
    for (const [socket, owner] of this.sockets) {
      if (owner !== deviceId) continue;
      socket.close(4001, 'device removed');
      this.sockets.delete(socket);
    }
  }

  closeAll(): void {
    for (const socket of this.sockets.keys()) socket.close(1001, 'server stopping');
    this.sockets.clear();
  }
}
