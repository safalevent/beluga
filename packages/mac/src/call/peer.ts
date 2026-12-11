import type { ShareMode } from '@beluga/shared/calls.js';
import { type CameraSize, cameraEncoding } from './camera-size.js';
import { type IceConfig, type IceStat, type LinePath, bridgeCandidate, iceConfig, linePath } from './ice.js';

export type { CameraSize };

/**
 * One person's line in a call (BLG-706): a WebRTC connection between your window and theirs, set
 * up with "perfect negotiation" (either side may change what it sends at any time; when both offer
 * at once, the polite side gives way). Setup travels through the daemons (`calls.signal`), the
 * media straight between the two computers, encrypted (DTLS-SRTP), or through the TURN relay when
 * no direct path works (BLG-1232, ice.ts): still end-to-end encrypted, the relay sees only packets.
 *
 * It carries your voice, your camera, the screen share when the tree says this person gets it
 * from you (`setVideo`), and a data channel for the stage (pointers, marks, ink), negotiated up
 * front so it costs no extra round trip. WebRTC only says which stream a picture belongs to, so
 * each line says once which of its streams is the camera and which the screen (`streams`).
 */

/** Voice: Opus with in-band error correction, at a rate that sounds like being in the room. */
const VOICE_BITRATE = 64_000;
/** A line that lost its path for this long (Wi-Fi to Ethernet, a VPN) looks for a new one, before WebRTC gives up on it. */
const STALL_MS = 3_000;
/** How a screen is sent, by the sharer's choice: text keeps its pixels, motion keeps its frames. */
const SCREEN: Record<ShareMode, { readonly maxBitrate: number; readonly maxFramerate: number; readonly degradation: RTCDegradationPreference }> = {
  sharp: { maxBitrate: 3_500_000, maxFramerate: 24, degradation: 'maintain-resolution' },
  smooth: { maxBitrate: 4_500_000, maxFramerate: 60, degradation: 'maintain-framerate' },
};

type Slot = 'screen' | 'cam';

type Signal = { readonly desc: RTCSessionDescriptionInit } | { readonly cand: RTCIceCandidateInit | null };

export type LineState = 'connecting' | 'connected' | 'failed';

export interface PeerHost {
  /** Your peer id (it signs what this line says on the stage). */
  readonly me: string;
  readonly polite: boolean;
  readonly send: (data: string) => void;
  readonly onAudio: (stream: MediaStream) => void;
  /** A picture from them (or one ended): the stream id says whether it's their camera or a screen. */
  readonly onVideo: (track: MediaStreamTrack, streamId: string, live: boolean) => void;
  readonly onStage: (text: string) => void;
  readonly onState: (state: LineState) => void;
}

/** H.264 first: the Mac encodes and decodes it in hardware, so a share costs almost no CPU. */
function preferH264(t: RTCRtpTransceiver): void {
  const caps = typeof RTCRtpReceiver !== 'undefined' ? RTCRtpReceiver.getCapabilities?.('video') : null;
  if (!caps || !t.setCodecPreferences) return;
  const rank = (c: RTCRtpCodec): number => (c.mimeType === 'video/H264' ? 0 : c.mimeType === 'video/H265' ? 1 : c.mimeType === 'video/VP9' ? 2 : 3);
  try {
    t.setCodecPreferences([...caps.codecs].sort((a, b) => rank(a) - rank(b)));
  } catch {
    // Some engines refuse a reordered list: their default is fine.
  }
}

export class Peer {
  readonly pc: RTCPeerConnection;
  private readonly stage: RTCDataChannel;
  private readonly pointers: RTCDataChannel;
  /** They said (in `streams`) their Beluga has the pointers channel: yours go on it. */
  pointersOk = false;
  private making = false;
  private ignoring = false;
  /** The screen and the camera this line sends: a sender once there's been something to send, and what's wanted now. */
  private readonly slots: Record<Slot, { sender?: RTCRtpSender; wanted?: MediaStreamTrack; params: string; readonly stream: MediaStream }> = {
    screen: { params: '', stream: new MediaStream() },
    cam: { params: '', stream: new MediaStream() },
  };
  private readonly voice: RTCRtpSender;
  private closed = false;
  private stall: ReturnType<typeof setTimeout> | undefined;
  /** Setup is handled one message at a time, in the order it came. */
  private queue: Promise<void> = Promise.resolve();
  /** Candidates that came before their offer or answer: added once it's set. */
  private early: RTCIceCandidateInit[] = [];
  /** The daemon's port for this line through the friends' link (BLG-1237), once it gave one. */
  private bridge: number | undefined;

  constructor(private readonly host: PeerHost, mic: MediaStreamTrack | undefined, ice: IceConfig = iceConfig(undefined)) {
    this.pc = new RTCPeerConnection({ ...ice, bundlePolicy: 'max-bundle' });
    // Reliable and in order: a stroke's end, Clear and an ask must arrive (they're tiny).
    this.stage = this.pc.createDataChannel('stage', { negotiated: true, id: 0 });
    this.stage.onmessage = (e) => typeof e.data === 'string' && e.data.length <= 64_000 && host.onStage(e.data);
    this.stage.onopen = () => this.stage.send(JSON.stringify({ k: 'streams', by: host.me, cam: this.slots.cam.stream.id, screen: this.slots.screen.stream.id, pointers: true }));
    // Pointers (BLG-733): many a second, where only the newest counts, so never in order and never
    // sent twice (a late one would only hold the next ones up). Used once they say they have it.
    this.pointers = this.pc.createDataChannel('pointers', { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });
    this.pointers.onmessage = (e) => typeof e.data === 'string' && e.data.length <= 512 && host.onStage(e.data);
    // Voice both ways from the start, even before your microphone opens (it's put in when it does).
    const stream = new MediaStream(mic ? [mic] : []);
    // The voice's rate and priority, set with the line itself: they hold from its first packet.
    this.voice = this.pc.addTransceiver(mic ?? 'audio', { direction: 'sendrecv', streams: [stream], sendEncodings: [{ maxBitrate: VOICE_BITRATE, priority: 'high', networkPriority: 'high' }] }).sender;
    this.pc.onnegotiationneeded = () => void this.offer();
    this.pc.onicecandidate = (e) => this.send({ cand: e.candidate ? e.candidate.toJSON() : null });
    this.pc.ontrack = (e) => {
      if (e.track.kind === 'audio') host.onAudio(e.streams[0] ?? new MediaStream([e.track]));
      if (e.track.kind === 'video') {
        const id = e.streams[0]?.id ?? '';
        const track = e.track;
        host.onVideo(track, id, !track.muted);
        track.onunmute = () => host.onVideo(track, id, true);
        track.onmute = () => host.onVideo(track, id, false);
        track.onended = () => host.onVideo(track, id, false);
      }
    };
    this.pc.onconnectionstatechange = () => {
      const s = this.pc.connectionState;
      host.onState(s === 'connected' ? 'connected' : s === 'failed' ? 'failed' : 'connecting');
      // A network change (Wi-Fi to Ethernet, a VPN): try new paths without ending the call, and
      // without waiting the long while WebRTC takes to call a lost path failed.
      clearTimeout(this.stall);
      if (s === 'failed') this.pc.restartIce();
      else if (s === 'disconnected') this.stall = setTimeout(() => !this.closed && this.pc.connectionState === 'disconnected' && this.pc.restartIce(), STALL_MS);
    };
  }

  private send(s: Signal): void {
    if (!this.closed) this.host.send(JSON.stringify(s));
  }

  private async offer(): Promise<void> {
    try {
      this.making = true;
      await this.pc.setLocalDescription();
      if (this.pc.localDescription) this.send({ desc: this.pc.localDescription.toJSON() });
    } catch {
      // The next negotiationneeded tries again.
    } finally {
      this.making = false;
    }
  }

  /** Your microphone, once it's open (it goes on the line without asking again). */
  async setMic(track: MediaStreamTrack | undefined): Promise<void> {
    if (!this.closed && this.voice.track !== (track ?? null)) await this.voice.replaceTrack(track ?? null).catch(() => undefined);
  }

  /** Setup from their window (an offer, an answer or a candidate), handled in order. */
  receive(data: string): Promise<void> {
    this.queue = this.queue.then(() => this.handle(data));
    return this.queue;
  }

  private async handle(data: string): Promise<void> {
    let s: Signal;
    try {
      s = JSON.parse(data) as Signal;
    } catch {
      return;
    }
    try {
      if ('desc' in s) {
        const collision = s.desc.type === 'offer' && (this.making || this.pc.signalingState !== 'stable');
        this.ignoring = !this.host.polite && collision;
        if (this.ignoring) return;
        await this.pc.setRemoteDescription(s.desc);
        for (const c of this.early.splice(0)) await this.pc.addIceCandidate(c).catch(() => undefined);
        // Every description may start a new round of checks (an ICE restart): the link's path joins each.
        await this.addBridge();
        if (s.desc.type === 'offer') {
          await this.pc.setLocalDescription();
          if (this.pc.localDescription) this.send({ desc: this.pc.localDescription.toJSON() });
        }
      } else if ('cand' in s) {
        if (!this.pc.remoteDescription) {
          if (s.cand && this.early.length < 64) this.early.push(s.cand);
          return;
        }
        try {
          await this.pc.addIceCandidate(s.cand ?? undefined);
        } catch (err) {
          if (!this.ignoring) throw err;
        }
      }
    } catch {
      // A bad or stale message: negotiation goes on with the next one.
    }
  }

  /**
   * The path through the friends' link (BLG-1237): your daemon's port on this computer, added as one
   * more of their candidates. Its priority is the lowest there is, so ICE takes it only when no
   * direct or relayed path works; then the daemons carry the line's packets, still encrypted end to end.
   */
  setBridge(port: number): Promise<void> {
    if (this.closed || this.bridge === port) return Promise.resolve();
    this.bridge = port;
    this.queue = this.queue.then(() => this.addBridge());
    return this.queue;
  }

  private async addBridge(): Promise<void> {
    if (this.closed || this.bridge === undefined || !this.pc.remoteDescription) return;
    await this.pc.addIceCandidate(bridgeCandidate(this.bridge)).catch(() => undefined);
  }

  /** The screen this person should get from you now (yours, or one you pass on), or none. */
  setVideo(track: MediaStreamTrack | undefined, mode: ShareMode = 'sharp'): Promise<void> {
    const m = SCREEN[mode];
    return this.setSlot('screen', track, { maxBitrate: m.maxBitrate, maxFramerate: m.maxFramerate }, m.degradation);
  }

  /** Your camera for this person (or none), as big as they show it, within `budget` kbit/s. */
  setCamera(track: MediaStreamTrack | undefined, size: CameraSize, budget?: number): Promise<void> {
    return this.setSlot('cam', track, { ...cameraEncoding(size, budget), maxFramerate: size === 'big' ? 30 : 20 }, 'balanced');
  }

  private setSlot(slot: Slot, track: MediaStreamTrack | undefined, encoding: RTCRtpEncodingParameters, degradation: RTCDegradationPreference): Promise<void> {
    const s = this.slots[slot];
    const params = JSON.stringify([encoding, degradation]);
    if (this.closed || (track === s.wanted && params === s.params)) return Promise.resolve();
    s.wanted = track;
    s.params = params;
    this.queue = this.queue.then(() => this.applySlot(slot, track, encoding, degradation)).catch(() => undefined);
    return this.queue;
  }

  private async applySlot(slot: Slot, track: MediaStreamTrack | undefined, encoding: RTCRtpEncodingParameters, degradation: RTCDegradationPreference): Promise<void> {
    const s = this.slots[slot];
    if (this.closed || track !== s.wanted) return;
    if (!s.sender) {
      if (!track) return;
      s.sender = this.pc.addTrack(track, s.stream);
      const t = this.pc.getTransceivers().find((x) => x.sender === s.sender);
      if (t) preferH264(t);
    } else if (s.sender.track !== track) await s.sender.replaceTrack(track ?? null);
    if (track) {
      const p = s.sender.getParameters();
      const encodings = (p.encodings?.length ? p.encodings : [{}]).map((e) => ({ ...e, ...encoding }));
      await s.sender.setParameters({ ...p, encodings, degradationPreference: degradation } as RTCRtpSendParameters).catch(() => undefined);
    }
  }

  /** Something for the stage (ink, the laser): dropped while the channel isn't open yet. */
  sendStage(text: string): void {
    if (this.stage.readyState === 'open') this.stage.send(text);
  }

  /** Where your pointer is: on the fast channel when they have it (skipped while it's backed up), else the stage's. */
  sendPointer(text: string): void {
    if (!this.pointersOk) return this.sendStage(text);
    if (this.pointers.readyState === 'open' && this.pointers.bufferedAmount < 8_192) this.pointers.send(text);
  }

  /**
   * New servers for this line (the relay came, or its logins were renewed). A line that isn't
   * connected looks for paths again with them; one that goes through the relay does too, so its
   * relay is held with the new logins before the old ones expire. A direct line stays as it is.
   */
  async setIce(ice: IceConfig): Promise<void> {
    if (this.closed) return;
    try {
      this.pc.setConfiguration({ ...this.pc.getConfiguration(), ...ice });
    } catch {
      // This engine can't change them on a live line: the next restart uses what it has.
      return;
    }
    // Mid-handshake, the offer being made already takes the new servers (or a failed line's own
    // restart does): a restart now would only collide with it.
    if (this.pc.signalingState !== 'stable' || !this.pc.remoteDescription || this.making) return;
    const relayed = (await this.health()).path === 'relayed';
    if (!this.closed && (this.pc.connectionState !== 'connected' || relayed)) this.pc.restartIce();
  }

  /** How long a round trip to them takes (ms), how much this line can send now (kbit/s, WebRTC's own estimate), and whether it's direct or relayed, if known. */
  async health(): Promise<{ readonly rtt?: number; readonly send?: number; readonly path?: LinePath }> {
    const stats = await this.pc.getStats().catch(() => undefined);
    let rtt: number | undefined;
    let send: number | undefined;
    const reports: IceStat[] = [];
    stats?.forEach((r: IceStat & { currentRoundTripTime?: number; availableOutgoingBitrate?: number }) => {
      reports.push(r);
      if (r.type !== 'candidate-pair' || r.state !== 'succeeded' || !r.nominated) return;
      if (r.currentRoundTripTime !== undefined) rtt = Math.round(r.currentRoundTripTime * 1000);
      if (r.availableOutgoingBitrate !== undefined) send = Math.round(r.availableOutgoingBitrate / 1000);
    });
    const path = linePath(reports);
    return { ...(rtt !== undefined ? { rtt } : {}), ...(send !== undefined ? { send } : {}), ...(path ? { path } : {}) };
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.stall);
    this.pc.close();
  }
}
