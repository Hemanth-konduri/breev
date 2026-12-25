const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { Server } = require("socket.io");
const { io: connect } = require("../../client/node_modules/socket.io-client");

test("group call room invites members and routes mesh signaling", { timeout: 30000 }, async (t) => {
  process.env.DATABASE_URL = "postgres://localhost:1/unused";
  const db = require("../dist/db");
  const crypto = require("../dist/utils/crypto");
  const privacy = require("../dist/services/privacy");
  const { registerChatHandlers } = require("../dist/sockets/chatSocket");
  t.mock.method(crypto, "verifyAccessToken", (sub) => ({ sub, username: sub, sid: sub }));
  t.mock.method(privacy, "getUserPrivacySettings", async () => null);
  t.mock.method(privacy, "canViewSetting", async () => true);
  t.mock.method(db, "withUserTx", async () => 0);
  t.mock.method(db.db, "insert", () => ({ values: () => ({ onConflictDoUpdate: async () => {} }) }));
  t.mock.method(db.db, "select", () => ({
    from() { return this; },
    innerJoin() { return this; },
    where() {
      return [
        { userId: "00000000-0000-4000-8000-000000000001", id: "00000000-0000-4000-8000-000000000001", name: "Caller", handle: "caller", username: "caller", displayName: "Caller" },
        { userId: "00000000-0000-4000-8000-000000000002", id: "00000000-0000-4000-8000-000000000002", name: "Participant One", handle: "p1", username: "p1", displayName: "Participant One" },
        { userId: "00000000-0000-4000-8000-000000000003", id: "00000000-0000-4000-8000-000000000003", name: "Participant Two", handle: "p2", username: "p2", displayName: "Participant Two" },
      ];
    },
  }));

  const io = new Server();
  registerChatHandlers(io);
  const http = require("node:http").createServer();
  io.attach(http);
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const clients = [];
  t.after(async () => {
    clients.forEach((client) => client.disconnect());
    await io.close();
  });
  async function device(token) {
    const client = connect("http://127.0.0.1:" + http.address().port, {
      forceNew: true, auth: { token }, transports: ["websocket"], reconnection: false,
    });
    clients.push(client);
    await once(client, "connect");
    return client;
  }

  const caller = await device("00000000-0000-4000-8000-000000000001");
  const p1 = await device("00000000-0000-4000-8000-000000000002");
  const p2 = await device("00000000-0000-4000-8000-000000000003");
  const call = { callId: "group-1", conversationId: "22222222-2222-4222-8222-222222222222", mediaType: "audio" };
  const invite1 = once(p1, "group_call_invite");
  const invite2 = once(p2, "group_call_invite");
  caller.emit("group_call_start", call);
  assert.equal((await invite1)[0].callerName, "Caller");
  assert.equal((await invite2)[0].mediaType, "audio");

  p1.emit("group_call_join", { callId: call.callId });
  const p1Peers = await once(p1, "group_call_peers");
  assert.ok(p1Peers[0].peers.length > 0);

  const p1Joined = once(p1, "group_call_peer_joined");
  p2.emit("group_call_join", { callId: call.callId });
  const p2Peers = await once(p2, "group_call_peers");
  assert.ok(p2Peers[0].peers.length > 0);
  assert.equal((await p1Joined)[0].userId, "00000000-0000-4000-8000-000000000003");

  const offer = once(p1, "group_call_offer");
  caller.emit("group_call_offer", { callId: call.callId, targetUserId: "00000000-0000-4000-8000-000000000002", sdp: { type: "offer", sdp: "offer" } });
  assert.equal((await offer)[0].fromUserId, "00000000-0000-4000-8000-000000000001");
  const answer = once(caller, "group_call_answer");
  p1.emit("group_call_answer", { callId: call.callId, targetUserId: "00000000-0000-4000-8000-000000000001", sdp: { type: "answer", sdp: "answer" } });
  assert.equal((await answer)[0].sdp.sdp, "answer");
  const ice = once(p2, "group_call_ice");
  caller.emit("group_call_ice", { callId: call.callId, targetUserId: "00000000-0000-4000-8000-000000000003", candidate: { candidate: "candidate" } });
  assert.equal((await ice)[0].fromUserId, "00000000-0000-4000-8000-000000000001");
});
