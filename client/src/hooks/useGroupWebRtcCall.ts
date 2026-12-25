import { useEffect, useRef, useState } from "react";
import { currentRelay } from "../lib/socket";
import { camera, captureError, microphone } from "./callMedia";
import type { AuthUser } from "../types/auth";
import type { CallMediaType, ClientToServerEvents, ServerToClientEvents } from "../types/chat";
import type { ConversationSummary } from "../types/messaging";
import type { Socket } from "socket.io-client";
import type { CallSessionState } from "./useWebRtcCall";

type Peer = {
  userId: string;
  pc: RTCPeerConnection;
  stream: MediaStream;
  ice: RTCIceCandidateInit[];
  applyingRemote: boolean;
};
type Group = {
  id: string;
  conversationId: string;
  mediaType: CallMediaType;
  callerId: string;
  joined: boolean;
  local?: MediaStream;
  peers: Map<string, Peer>;
  pendingInvite?: ServerToClientEvents["group_call_invite"] extends (p: infer P) => void ? P : never;
};

function iceServers(): RTCIceServer[] {
  const servers: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }];
  const relay = currentRelay();
  if (relay) return [...servers, relay];
  const url = import.meta.env.VITE_TURN_URL;
  if (url) servers.push({ urls: url.split(",").map((x: string) => x.trim()).filter(Boolean), username: import.meta.env.VITE_TURN_USERNAME, credential: import.meta.env.VITE_TURN_CREDENTIAL });
  return servers;
}

export function useGroupWebRtcCall({
  currentUser,
  socket,
  isPreview,
}: {
  currentUser: AuthUser;
  socket: Socket<ServerToClientEvents, ClientToServerEvents>;
  isPreview: boolean;
}) {
  const [call, setCall] = useState<CallSessionState>({
    phase: "idle", callId: "", conversationId: "", peerId: "", peerName: "", mediaType: "audio",
    isMuted: false, isCameraOff: true, facingMode: "user", statusText: "", startedAt: null,
  });
  const callRef = useRef(call);
  const groupRef = useRef<Group | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  function change(next: Partial<CallSessionState>) {
    const value = { ...callRef.current, ...next };
    callRef.current = value;
    setCall(value);
  }
  function aggregate(group: Group) {
    const stream = new MediaStream();
    for (const peer of group.peers.values()) for (const track of peer.stream.getTracks()) stream.addTrack(track);
    setRemoteStream(stream.getTracks().length ? stream : null);
  }
  function closePeer(group: Group, userId: string) {
    const peer = group.peers.get(userId);
    if (!peer) return;
    peer.pc.close();
    group.peers.delete(userId);
    aggregate(group);
  }
  function finish(status = "Call ended", notify = true) {
    const group = groupRef.current;
    if (!group) return;
    if (notify && socket.connected) socket.emit(group.joined ? "group_call_leave" : "group_call_end", { callId: group.id });
    for (const peer of group.peers.values()) peer.pc.close();
    group.local?.getTracks().forEach((track) => track.stop());
    groupRef.current = null;
    setLocalStream(null);
    setRemoteStream(null);
    change({ phase: "ended", statusText: status, startedAt: null });
    window.setTimeout(() => {
      callRef.current = { ...callRef.current, phase: "idle", callId: "", statusText: "" };
      setCall(callRef.current);
    }, 1500);
  }
  async function capture(group: Group) {
    const local = await navigator.mediaDevices.getUserMedia({ audio: microphone, video: group.mediaType === "video" ? camera("user") : false });
    if(groupRef.current !== group) {
      local.getTracks().forEach(track=>track.stop());
      throw new Error("Call ended");
    }
    group.local = local;
    setLocalStream(local);
    if (group.mediaType === "video") change({ isCameraOff: false });
  }
  async function peer(group: Group, userId: string, offer: boolean) {
    if (group.peers.has(userId) || !group.local) return;
    const pc = new RTCPeerConnection({ iceServers: iceServers() });
    const remote = new MediaStream();
    const item: Peer = { userId, pc, stream: remote, ice: [], applyingRemote: false };
    group.peers.set(userId, item);
    for (const track of group.local.getTracks()) pc.addTrack(track, group.local);
    pc.ontrack = ({ track }) => { remote.addTrack(track); aggregate(group); };
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) socket.emit("group_call_ice", { callId: group.id, targetUserId: userId, candidate: candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") change({ phase: "active", statusText: "Connected", startedAt: callRef.current.startedAt ?? Date.now() });
      if (pc.connectionState === "failed" || pc.connectionState === "closed") closePeer(group, userId);
    };
    if (offer) {
      const description = await pc.createOffer();
      await pc.setLocalDescription(description);
      socket.emit("group_call_offer", { callId: group.id, targetUserId: userId, sdp: pc.localDescription!.toJSON() });
    }
  }
  async function acceptIncoming() {
    const group = groupRef.current;
    if (!group || group.joined || !group.pendingInvite) return;
    change({ phase: "connecting", statusText: "Joining group call…", isCameraOff: group.mediaType === "audio" });
    try {
      await capture(group);
      group.joined = true;
      socket.emit("group_call_join", { callId: group.id });
    } catch (error) {
      if(groupRef.current===group) finish(captureError(error));
    }
  }
  async function startCall({ conversation, title, mediaType }: { conversation: ConversationSummary; title: string; mediaType: CallMediaType }): Promise<string | null> {
    if (isPreview) return "Calling is disabled in preview mode.";
    if (conversation.type !== "group") return "Choose a group chat for a group call.";
    if (!socket.connected) return "Waiting for the call server. Try again shortly.";
    if (callRef.current.phase !== "idle") return "You are already in a call.";
    const group: Group = { id: crypto.randomUUID(), conversationId: conversation.id, mediaType, callerId: currentUser.id, joined: true, peers: new Map() };
    groupRef.current = group;
    change({ phase: "outgoing", callId: group.id, conversationId: group.conversationId, peerId: currentUser.id, peerName: title, mediaType, isCameraOff: mediaType === "audio", statusText: "Getting ready…" });
    try {
      await capture(group);
      socket.emit("group_call_start", { callId: group.id, conversationId: group.conversationId, mediaType });
      change({ statusText: "Calling…" });
      return null;
    } catch (error) {
      if(groupRef.current===group) finish(captureError(error), false);
      return captureError(error);
    }
  }
  function endCall() { finish(); }
  function declineCall() { finish("Declined"); }
  function toggleMute() {
    const group = groupRef.current;
    if (!group?.local) return;
    const muted = !callRef.current.isMuted;
    group.local.getAudioTracks().forEach((track) => { track.enabled = !muted; });
    change({ isMuted: muted });
  }
  function toggleCamera() {
    const group = groupRef.current;
    if (!group?.local || group.mediaType !== "video") return;
    const off = !callRef.current.isCameraOff;
    group.local.getVideoTracks().forEach((track) => { track.enabled = !off; });
    change({ isCameraOff: off });
  }
  async function flipCamera() { return undefined; }
  function react() { return undefined; }

  useEffect(() => {
    if (isPreview) return;
    const onInvite: ServerToClientEvents["group_call_invite"] = (p) => {
      if (callRef.current.phase !== "idle") return;
      const group: Group = { id: p.callId, conversationId: p.conversationId, mediaType: p.mediaType, callerId: p.fromUserId, joined: false, peers: new Map(), pendingInvite: p };
      groupRef.current = group;
      change({ phase: "incoming", callId: p.callId, conversationId: p.conversationId, peerId: p.fromUserId, peerName: p.callerName, peerUsername: p.callerUsername, mediaType: p.mediaType, isCameraOff: true, statusText: p.mediaType === "video" ? "Incoming group video call" : "Incoming group voice call" });
    };
    const onPeers: ServerToClientEvents["group_call_peers"] = (p) => {
      const group = groupRef.current;
      if (!group || group.id !== p.callId || !group.local) return;
      for (const item of p.peers) if (currentUser.id < item.userId) void peer(group, item.userId, true);
    };
    const onJoined: ServerToClientEvents["group_call_peer_joined"] = (p) => {
      const group = groupRef.current;
      if (!group || group.id !== p.callId || !group.local || currentUser.id > p.userId) return;
      void peer(group, p.userId, true);
    };
    const onOffer: ServerToClientEvents["group_call_offer"] = async (p) => {
      const group = groupRef.current;
      if (!group || group.id !== p.callId || !group.local) return;
      await peer(group, p.fromUserId, false);
      const item = group.peers.get(p.fromUserId);
      if (!item) return;
      item.applyingRemote = true;
      await item.pc.setRemoteDescription(p.sdp);
      item.applyingRemote = false;
      for (const candidate of item.ice.splice(0)) await item.pc.addIceCandidate(candidate).catch(() => {});
      const answer = await item.pc.createAnswer();
      await item.pc.setLocalDescription(answer);
      socket.emit("group_call_answer", { callId: group.id, targetUserId: p.fromUserId, sdp: item.pc.localDescription!.toJSON() });
    };
    const onAnswer: ServerToClientEvents["group_call_answer"] = async (p) => {
      const group = groupRef.current, item = group?.peers.get(p.fromUserId);
      if (!group || group.id !== p.callId || !item) return;
      await item.pc.setRemoteDescription(p.sdp);
      for (const candidate of item.ice.splice(0)) await item.pc.addIceCandidate(candidate).catch(() => {});
    };
    const onIce: ServerToClientEvents["group_call_ice"] = (p) => {
      const group = groupRef.current, item = group?.peers.get(p.fromUserId);
      if (!group || group.id !== p.callId || !item) return;
      if (item.pc.remoteDescription && !item.applyingRemote) void item.pc.addIceCandidate(p.candidate).catch(() => {});
      else item.ice.push(p.candidate);
    };
    const onLeft: ServerToClientEvents["group_call_peer_left"] = (p) => { const group = groupRef.current; if (group?.id === p.callId) closePeer(group, p.userId); };
    const onEnd: ServerToClientEvents["group_call_end"] = (p) => { if (groupRef.current?.id === p.callId) finish("Call ended", false); };
    socket.on("group_call_invite", onInvite); socket.on("group_call_peers", onPeers); socket.on("group_call_peer_joined", onJoined);
    socket.on("group_call_offer", onOffer); socket.on("group_call_answer", onAnswer); socket.on("group_call_ice", onIce); socket.on("group_call_peer_left", onLeft); socket.on("group_call_end", onEnd);
    return () => {
      socket.off("group_call_invite", onInvite); socket.off("group_call_peers", onPeers); socket.off("group_call_peer_joined", onJoined);
      socket.off("group_call_offer", onOffer); socket.off("group_call_answer", onAnswer); socket.off("group_call_ice", onIce); socket.off("group_call_peer_left", onLeft); socket.off("group_call_end", onEnd);
    };
  }, [socket, isPreview, currentUser.id]);
  useEffect(() => {
    if (!call.startedAt) return;
    const timer = window.setInterval(() => setElapsedSeconds(Math.floor((Date.now() - call.startedAt!) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [call.startedAt]);
  return { call, localStream, remoteStream, elapsedSeconds, startCall, acceptCall: acceptIncoming, declineCall, endCall, toggleMute, toggleCamera, flipCamera, react };
}
