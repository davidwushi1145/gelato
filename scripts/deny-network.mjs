import http from "node:http";
import https from "node:https";
import net from "node:net";

function blocked() {
  throw new Error("synthetic_demo_network_access_blocked");
}

http.request = blocked;
http.get = blocked;
https.request = blocked;
https.get = blocked;
net.connect = blocked;
net.createConnection = blocked;
net.Socket.prototype.connect = blocked;
globalThis.fetch = async () => blocked();
