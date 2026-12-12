import crypto from "node:crypto";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/**
 * Minimal zero-dependency RFC 6455 WebSocket hub for broadcasting
 * live simulation snapshots to connected frontend clients.
 */
export class WebSocketHub {
  constructor() {
    this.clients = new Set();
  }

  handleUpgrade(req, socket) {
    const key = req.headers["sec-websocket-key"];
    if (!key) {
      socket.destroy();
      return;
    }

    const accept = crypto
      .createHash("sha1")
      .update(key + WS_GUID)
      .digest("base64");

    const headers = [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "",
      "",
    ].join("\r\n");

    socket.write(headers);
    this.clients.add(socket);

    let buffer = Buffer.alloc(0);

    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        const firstByte = buffer[0];
        const secondByte = buffer[1];
        const opcode = firstByte & 0x0f;
        const masked = (secondByte & 0x80) !== 0;
        let payloadLen = secondByte & 0x7f;
        let offset = 2;

        if (payloadLen === 126) {
          if (buffer.length < 4) return;
          payloadLen = buffer.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buffer.length < 10) return;
          payloadLen = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }

        const maskLen = masked ? 4 : 0;
        if (buffer.length < offset + maskLen + payloadLen) return;

        let payload = buffer.subarray(
          offset + maskLen,
          offset + maskLen + payloadLen
        );
        if (masked) {
          const mask = buffer.subarray(offset, offset + 4);
          const unmasked = Buffer.alloc(payloadLen);
          for (let i = 0; i < payloadLen; i++) {
            unmasked[i] = payload[i] ^ mask[i % 4];
          }
          payload = unmasked;
        }

        buffer = buffer.subarray(offset + maskLen + payloadLen);

        if (opcode === 0x8) {
          // Close frame
          this.clients.delete(socket);
          socket.end();
          return;
        } else if (opcode === 0x9) {
          // Ping -> Pong
          this._sendFrame(socket, 0x0a, payload);
        }
      }
    });

    const cleanup = () => this.clients.delete(socket);
    socket.on("close", cleanup);
    socket.on("error", cleanup);
  }

  _sendFrame(socket, opcode, payloadBuf) {
    if (socket.destroyed) return;
    const len = payloadBuf.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(2);
      header[0] = 0x80 | opcode;
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    socket.write(Buffer.concat([header, payloadBuf]));
  }

  sendTo(socket, data) {
    const json = typeof data === "string" ? data : JSON.stringify(data);
    this._sendFrame(socket, 0x01, Buffer.from(json, "utf8"));
  }

  broadcast(data) {
    if (this.clients.size === 0) return;
    const json = typeof data === "string" ? data : JSON.stringify(data);
    const buf = Buffer.from(json, "utf8");
    for (const client of this.clients) {
      this._sendFrame(client, 0x01, buf);
    }
  }
}
