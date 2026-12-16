// Audio Engine: Real-time Web Audio PCM capture, downsampling, multi-peer jitter-buffered playback, VAD, and Gaming visualizer
class AudioEngine {
  constructor() {
    this.audioCtx = null;
    this.masterGain = null;
    this.analyser = null;
    this.micStream = null;
    this.sourceNode = null;
    this.processorNode = null;
    this.silentGain = null;

    this.isMuted = false;
    this.isDeafened = false;
    this.forceDeafened = false;
    this.isSpeaking = false;
    this.isTransmitting = false; // True only when user is inside a voice room
    this.forceTransmit = false;  // True when Push-to-Talk key is held
    this.micReady = false;
    this.micError = null;

    this.vadSpeakThreshold = 0.012;
    this.vadSendThreshold = 0.0018;
    this.lastSpeakTime = 0;
    this.lastSendTime = 0;
    this.lastLocalVoiceTime = 0;
    this.packetSeq = 0;

    this.peerNextPlayTime = new Map(); // senderId -> scheduled AudioContext time
    this.onSpeakingChange = null;
    this.onAudioPacket = null;
    this.animationFrameId = null;
    this.gamingCanvas = null;
    this.gamingCanvasCtx = null;
    this.mode = 'meeting'; // 'meeting', 'gaming', 'studio'
  }

  async init(canvasElement = null) {
    if (canvasElement) {
      this.gamingCanvas = canvasElement;
      this.gamingCanvasCtx = canvasElement.getContext('2d');
      this.startVisualizerLoop();
    }
  }

  ensureAudioContext() {
    if (!this.audioCtx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new AudioContextClass();
      this.masterGain = this.audioCtx.createGain();
      this.masterGain.gain.value = (this.isDeafened || this.forceDeafened) ? 0 : 1;
      this.masterGain.connect(this.audioCtx.destination);
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  async startMicrophone() {
    this.ensureAudioContext();

    // Check if browser supports getUserMedia (requires HTTPS or localhost)
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.micReady = false;
      this.micError = 'insecure_context';
      console.warn('navigator.mediaDevices is unavailable. HTTPS is required for microphone access over Wi-Fi/Hamachi.');
      return { ok: false, reason: 'insecure_context' };
    }

    // Already active?
    if (this.micStream && this.micStream.getAudioTracks().some(t => t.readyState === 'live')) {
      this.micReady = true;
      this.micError = null;
      return { ok: true };
    }

    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1
        },
        video: false
      });

      this.sourceNode = this.audioCtx.createMediaStreamSource(this.micStream);

      // Analyser for gaming wave visualization
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = this.mode === 'gaming' ? 256 : 512;
      this.sourceNode.connect(this.analyser);

      // Real PCM Capture Processor (2048 samples @ 48kHz ≈ 42ms per frame)
      const bufferSize = 2048;
      this.processorNode = this.audioCtx.createScriptProcessor(bufferSize, 1, 1);
      this.silentGain = this.audioCtx.createGain();
      this.silentGain.gain.value = 0; // Prevents local echo playback

      this.processorNode.onaudioprocess = (event) => {
        this.handleAudioProcess(event);
      };

      this.sourceNode.connect(this.processorNode);
      this.processorNode.connect(this.silentGain);
      this.silentGain.connect(this.audioCtx.destination);

      // Respect current mute flag
      this.micStream.getAudioTracks().forEach(track => {
        track.enabled = !this.isMuted;
      });

      this.micReady = true;
      this.micError = null;
      this.startVisualizerLoop();
      return { ok: true };
    } catch (err) {
      this.micReady = false;
      this.micError = err.name || 'permission_denied';
      console.warn('Microphone permission denied or unavailable:', err.message);
      return { ok: false, reason: this.micError, message: err.message };
    }
  }

  handleAudioProcess(event) {
    if (!this.isTransmitting || this.isMuted) {
      if (this.isSpeaking) {
        this.isSpeaking = false;
        if (this.onSpeakingChange) this.onSpeakingChange(false);
      }
      return;
    }

    const input = event.inputBuffer.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < input.length; i++) {
      sum += input[i] * input[i];
    }
    const rms = Math.sqrt(sum / input.length);
    const now = performance.now();

    // Accurate visual speaking indicator (with 300ms hangover)
    if (rms > this.vadSpeakThreshold || this.forceTransmit) {
      this.lastSpeakTime = now;
    }
    const nowSpeaking = (now - this.lastSpeakTime) < 320;
    if (nowSpeaking !== this.isSpeaking) {
      this.isSpeaking = nowSpeaking;
      if (this.onSpeakingChange) this.onSpeakingChange(this.isSpeaking);
    }

    // Gentle audio transmission gate (with 900ms hangover so speech never clips)
    if (rms > this.vadSendThreshold || this.forceTransmit) {
      this.lastSendTime = now;
    }
    if (rms > 0.003 || this.forceTransmit) {
      this.lastLocalVoiceTime = now;
    }
    const shouldSend = (now - this.lastSendTime) < 900;
    if (!shouldSend || !this.onAudioPacket) return;

    const targetRate = this.mode === 'studio' ? 24000 : 16000;
    const pcm16 = this.downsampleToInt16(input, this.audioCtx.sampleRate, targetRate);
    const base64Audio = this.int16ToBase64(pcm16);

    this.packetSeq++;
    this.onAudioPacket({
      seq: this.packetSeq,
      volume: Math.min(1, rms * 6),
      sampleRate: targetRate,
      audioData: base64Audio,
      payloadSize: pcm16.byteLength
    });
  }

  downsampleToInt16(float32Buffer, inputRate, targetRate) {
    if (inputRate === targetRate) {
      const out = new Int16Array(float32Buffer.length);
      for (let i = 0; i < float32Buffer.length; i++) {
        const s = Math.max(-1, Math.min(1, float32Buffer[i]));
        out[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
      }
      return out;
    }

    const ratio = inputRate / targetRate;
    const newLength = Math.floor(float32Buffer.length / ratio);
    const result = new Int16Array(newLength);

    for (let i = 0; i < newLength; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = float32Buffer[idx] || 0;
      const s1 = float32Buffer[Math.min(idx + 1, float32Buffer.length - 1)] || 0;
      const sample = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
      result[i] = sample < 0 ? sample * 0x8000 : sample * 0x7FFF;
    }
    return result;
  }

  int16ToBase64(int16Array) {
    const bytes = new Uint8Array(int16Array.buffer, int16Array.byteOffset, int16Array.byteLength);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  base64ToInt16(base64Str) {
    const binary = atob(base64Str);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Int16Array(bytes.buffer);
  }

  // Play incoming real PCM voice packet from a peer with per-room jitter buffer
  playRemoteAudio(senderId, base64Audio, sampleRate = 16000) {
    if (this.isDeafened || this.forceDeafened || !base64Audio || !this.isTransmitting) return;

    try {
      const ctx = this.ensureAudioContext();
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const pcm16 = this.base64ToInt16(base64Audio);
      if (pcm16.length === 0) return;

      const float32 = new Float32Array(pcm16.length);
      for (let i = 0; i < pcm16.length; i++) {
        float32[i] = pcm16[i] / 32768.0;
      }

      const audioBuffer = ctx.createBuffer(1, float32.length, sampleRate);
      audioBuffer.getChannelData(0).set(float32);

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(this.masterGain);

      // Dynamic Jitter Buffer target depth based on QoS profile
      const jitterBufferSec = this.mode === 'gaming' ? 0.025 : (this.mode === 'meeting' ? 0.05 : 0.10);
      const now = ctx.currentTime;
      let nextTime = this.peerNextPlayTime.get(senderId) || 0;

      // Recover cleanly from underrun or large drift
      if (nextTime < now + 0.005 || nextTime > now + jitterBufferSec + 0.30) {
        nextTime = now + jitterBufferSec;
      }

      source.start(nextTime);
      this.peerNextPlayTime.set(senderId, nextTime + audioBuffer.duration);
    } catch (err) {
      console.warn('Remote audio playback error:', err.message);
    }
  }

  setTransmitting(active) {
    this.isTransmitting = Boolean(active);
    if (!this.isTransmitting) {
      this.peerNextPlayTime.clear();
      if (this.isSpeaking) {
        this.isSpeaking = false;
        if (this.onSpeakingChange) this.onSpeakingChange(false);
      }
    }
  }

  clearRemotePeers() {
    this.peerNextPlayTime.clear();
  }

  wasLocalMicActive(withinMs = 3500) {
    if (this.isMuted) return false;
    if (!this.micReady) return true;
    return (performance.now() - this.lastLocalVoiceTime) <= withinMs;
  }

  stopMicrophone() {
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
    if (this.processorNode) {
      this.processorNode.disconnect();
      this.processorNode = null;
    }
    if (this.silentGain) {
      this.silentGain.disconnect();
      this.silentGain = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach(t => t.stop());
      this.micStream = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    this.micReady = false;
  }

  toggleMute() {
    this.isMuted = !this.isMuted;
    if (this.micStream) {
      this.micStream.getAudioTracks().forEach(track => {
        track.enabled = !this.isMuted;
      });
    }
    if (this.isMuted && this.isSpeaking) {
      this.isSpeaking = false;
      if (this.onSpeakingChange) this.onSpeakingChange(false);
    }
    return this.isMuted;
  }

  toggleDeafen() {
    this.isDeafened = !this.isDeafened;
    if (this.masterGain) {
      this.masterGain.gain.value = (this.isDeafened || this.forceDeafened) ? 0 : 1;
    }
    return this.isDeafened;
  }

  setForceDeafened(active) {
    this.forceDeafened = Boolean(active);
    if (this.masterGain) {
      this.masterGain.gain.value = (this.isDeafened || this.forceDeafened) ? 0 : 1;
    }
  }

  setMode(mode) {
    this.mode = mode;
    this.peerNextPlayTime.clear();
    if (mode === 'gaming' && this.analyser) {
      this.analyser.fftSize = 256;
    } else if (this.analyser) {
      this.analyser.fftSize = 512;
    }
  }

  startVisualizerLoop() {
    if (this.animationFrameId) return;
    let phase = 0;
    const render = () => {
      this.animationFrameId = requestAnimationFrame(render);
      if (this.mode === 'gaming' && this.gamingCanvasCtx) {
        phase += 0.045;
        let energy = 0;
        if (this.analyser && this.isTransmitting && !this.isMuted) {
          const dataArray = new Uint8Array(this.analyser.fftSize);
          this.analyser.getByteTimeDomainData(dataArray);
          let sum = 0;
          for (let i = 0; i < dataArray.length; i++) {
            const v = (dataArray[i] - 128) / 128;
            sum += v * v;
          }
          energy = Math.min(1, Math.sqrt(sum / dataArray.length) * 5.5);
        }
        this.drawGamingWave(phase, energy);
      }
    };
    render();
  }

  drawGamingWave(phase = 0, energy = 0) {
    const ctx = this.gamingCanvasCtx;
    const canvas = this.gamingCanvas;
    if (!ctx || !canvas) return;

    const w = canvas.width;
    const h = canvas.height;
    const midY = h / 2;

    ctx.clearRect(0, 0, w, h);

    // Subtle horizontal center baseline
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(20, midY);
    ctx.lineTo(w - 20, midY);
    ctx.stroke();

    // Smooth Amber -> Emerald -> Cyan -> Amber gradient (matching Gaming Room mockup)
    const grad = ctx.createLinearGradient(40, 0, w - 40, 0);
    grad.addColorStop(0.0, 'rgba(245, 158, 11, 0.0)');
    grad.addColorStop(0.15, '#f59e0b');
    grad.addColorStop(0.35, '#10b981');
    grad.addColorStop(0.55, '#f59e0b');
    grad.addColorStop(0.75, '#10b981');
    grad.addColorStop(0.88, '#f59e0b');
    grad.addColorStop(1.0, 'rgba(16, 185, 129, 0.0)');

    const baseAmp = this.isSpeaking ? (22 + energy * 34) : 13;

    // Soft ambient glow wave behind main line
    ctx.save();
    ctx.lineWidth = 7;
    ctx.strokeStyle = grad;
    ctx.globalAlpha = this.isSpeaking ? 0.28 : 0.14;
    ctx.beginPath();
    for (let x = 20; x <= w - 20; x += 4) {
      const norm = (x - 20) / (w - 40);
      const envelope = Math.sin(norm * Math.PI);
      const y =
        midY +
        Math.sin(norm * 18 + phase) * baseAmp * envelope * 0.72 +
        Math.sin(norm * 10 - phase * 1.35) * baseAmp * envelope * 0.35;
      if (x === 20) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();

    // Crisp foreground glowing sine wave
    ctx.save();
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = grad;
    ctx.shadowBlur = this.isSpeaking ? 16 : 8;
    ctx.shadowColor = this.isSpeaking ? '#10b981' : '#f59e0b';
    ctx.beginPath();
    for (let x = 20; x <= w - 20; x += 3) {
      const norm = (x - 20) / (w - 40);
      const envelope = Math.sin(norm * Math.PI);
      const y =
        midY +
        Math.sin(norm * 18 + phase) * baseAmp * envelope * 0.72 +
        Math.sin(norm * 10 - phase * 1.35) * baseAmp * envelope * 0.35;
      if (x === 20) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  playNotification(type = 'join') {
    try {
      const ctx = this.ensureAudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(this.masterGain || ctx.destination);

      if (type === 'join') {
        osc.frequency.setValueAtTime(440, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);
        gain.gain.setValueAtTime(0.08, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
        osc.start();
        osc.stop(ctx.currentTime + 0.12);
      } else if (type === 'leave') {
        osc.frequency.setValueAtTime(520, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(280, ctx.currentTime + 0.12);
        gain.gain.setValueAtTime(0.08, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
        osc.start();
        osc.stop(ctx.currentTime + 0.12);
      }
    } catch (e) {
      // Ignore audio autoplay restrictions
    }
  }
}

window.AudioEngine = AudioEngine;
