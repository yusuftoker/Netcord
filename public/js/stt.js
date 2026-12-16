// STT Manager: Independent Per-Browser Real-Time Edge Speech Recognition
// Handles automatic continuous listening, sentence-loss protection across restarts, and clean recovery
class STTManager {
  constructor() {
    this.SpeechRecognitionClass = window.SpeechRecognition || window.webkitSpeechRecognition || null;
    this.recognition = null;
    this.isListening = false;
    this.isStarting = false;
    this.restartTimer = null;
    this.captureRetries = 0;
    this.lang = localStorage.getItem('netcord_stt_lang') || 'en-US';
    this.transcripts = [];
    this.currentSpeaker = 'User_1';
    this.isSupported = Boolean(this.SpeechRecognitionClass);

    this.lastInterimText = '';
    this.lastFinalText = '';
    this.lastFinalAt = 0;
    this.sessionSeq = 0;

    this.onTranscriptAdded = null;
    this.onInterimUpdate = null;
    this.onStatusChange = null;
  }

  createRecognizer(sessionId) {
    if (!this.SpeechRecognitionClass) return null;
    const rec = new this.SpeechRecognitionClass();
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.lang = this.lang;

    const finalizedIndices = new Set();

    rec.onstart = () => {
      if (sessionId !== this.sessionSeq) return;
      this.isStarting = false;
      this.captureRetries = 0;
      if (this.onStatusChange) this.onStatusChange('listening', `Listening (${this.lang})`);
    };

    rec.onresult = (event) => {
      if (sessionId !== this.sessionSeq || !this.isListening) return;

      let interimText = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const phrase = (result[0] && result[0].transcript) ? result[0].transcript.trim() : '';
        if (!phrase) continue;

        if (result.isFinal) {
          if (finalizedIndices.has(i)) continue;
          finalizedIndices.add(i);
          this.lastInterimText = '';
          this.emitFinalPhrase(phrase);
        } else {
          interimText += (interimText ? ' ' : '') + phrase;
        }
      }

      this.lastInterimText = interimText;
      if (this.onInterimUpdate) {
        this.onInterimUpdate(interimText);
      }
    };

    rec.onerror = (event) => {
      if (sessionId !== this.sessionSeq) return;
      this.isStarting = false;
      const err = event.error || 'unknown';
      console.warn('SpeechRecognition error:', err);

      if (err === 'not-allowed' || err === 'service-not-allowed') {
        this.isListening = false;
        this.lastInterimText = '';
        if (this.onInterimUpdate) this.onInterimUpdate('');
        if (this.onStatusChange) this.onStatusChange('error', 'Mic/STT blocked — check browser permissions');
      } else if (err === 'audio-capture') {
        // Windows Chrome can briefly report audio-capture while getUserMedia initializes; retry a few times
        if (this.isListening && this.captureRetries < 4) {
          this.captureRetries++;
          if (this.onStatusChange) this.onStatusChange('warn', 'Syncing mic for STT...');
          this.scheduleRestart(600);
        } else {
          this.isListening = false;
          this.lastInterimText = '';
          if (this.onInterimUpdate) this.onInterimUpdate('');
          if (this.onStatusChange) this.onStatusChange('error', 'No active microphone input detected');
        }
      } else if (err === 'network') {
        if (this.onStatusChange) this.onStatusChange('warn', 'Reconnecting STT...');
      } else if (err === 'no-speech' || err === 'aborted') {
        // Normal idle / restart cycle; handled cleanly by onend
        if (this.isListening && this.onStatusChange) {
          this.onStatusChange('listening', `Listening (${this.lang})`);
        }
      } else {
        if (this.onStatusChange) this.onStatusChange('warn', `STT: ${err}`);
      }
    };

    rec.onend = () => {
      if (sessionId !== this.sessionSeq) return;
      this.isStarting = false;

      // Flush any trailing in-progress speech so Chrome's periodic restarts never drop spoken words
      const pending = this.lastInterimText.trim();
      this.lastInterimText = '';
      if (pending && this.isListening) {
        this.emitFinalPhrase(pending);
      }
      if (this.onInterimUpdate) this.onInterimUpdate('');

      if (this.isListening) {
        this.scheduleRestart(220);
      } else {
        if (this.onStatusChange) this.onStatusChange('idle', '');
      }
    };

    return rec;
  }

  emitFinalPhrase(phrase) {
    const clean = (phrase || '').trim();
    if (!clean) return;
    const now = Date.now();
    // Prevent immediate duplicate firing from browser restart flush
    if (clean.toLowerCase() === this.lastFinalText.toLowerCase() && (now - this.lastFinalAt) < 1500) {
      return;
    }
    this.lastFinalText = clean;
    this.lastFinalAt = now;
    this.addTranscriptEntry(this.currentSpeaker, clean);
  }

  scheduleRestart(delayMs = 220) {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (!this.isListening) return;
      this.startInternal();
    }, delayMs);
  }

  startInternal() {
    if (!this.isSupported || this.isStarting || !this.isListening) return false;
    try {
      this.isStarting = true;
      this.sessionSeq++;
      const sessionId = this.sessionSeq;
      this.recognition = this.createRecognizer(sessionId);
      this.recognition.start();
      return true;
    } catch (e) {
      this.isStarting = false;
      console.warn('STT start failed:', e.message);
      if (this.isListening) {
        this.scheduleRestart(500);
      }
      return false;
    }
  }

  setSpeaker(name) {
    this.currentSpeaker = name;
  }

  setLanguage(langCode) {
    this.lang = langCode || 'en-US';
    localStorage.setItem('netcord_stt_lang', this.lang);

    if (this.isListening) {
      const oldRec = this.recognition;
      this.sessionSeq++;
      this.isStarting = false;
      this.lastInterimText = '';
      if (oldRec) {
        try { oldRec.abort(); } catch (_) {}
      }
      if (this.onInterimUpdate) this.onInterimUpdate('');
      this.scheduleRestart(220);
    }
  }

  start() {
    if (!this.isSupported) {
      return { success: false, reason: 'unsupported', listening: false };
    }
    if (this.isListening) {
      return { success: true, listening: true };
    }
    this.isListening = true;
    this.captureRetries = 0;
    const started = this.startInternal();
    if (!started) {
      this.isListening = false;
      return { success: false, reason: 'start_failed', listening: false };
    }
    return { success: true, listening: true };
  }

  stop() {
    const wasListening = this.isListening;
    this.isListening = false;
    this.isStarting = false;
    this.sessionSeq++;
    this.lastInterimText = '';
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.recognition) {
      const oldRec = this.recognition;
      this.recognition = null;
      try { oldRec.stop(); } catch (_) {}
    }
    if (this.onInterimUpdate) this.onInterimUpdate('');
    if (wasListening && this.onStatusChange) this.onStatusChange('idle', '');
    return { success: true, listening: false };
  }

  toggleListening() {
    if (!this.isSupported) {
      return { success: false, reason: 'unsupported' };
    }
    return this.isListening ? this.stop() : this.start();
  }

  addTranscriptEntry(speaker, text) {
    const entry = {
      id: 'stt_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
      speaker,
      text,
      timestamp: Date.now(),
      words: text.split(/\s+/).filter(Boolean).length
    };
    this.transcripts.push(entry);

    if (this.onTranscriptAdded) {
      this.onTranscriptAdded(entry, this.getBufferStats());
    }
    return entry;
  }

  getBufferStats() {
    const totalWords = this.transcripts.reduce((sum, item) => sum + item.words, 0);
    const totalChars = this.transcripts.reduce((sum, item) => sum + item.text.length, 0);
    const bufferBytes = totalChars * 2 + (this.transcripts.length * 60);
    const bufferKB = (bufferBytes / 1024).toFixed(2);

    return {
      totalEntries: this.transcripts.length,
      totalWords,
      bufferBytes,
      bufferKB
    };
  }

  clearTranscripts() {
    this.transcripts = [];
  }
}

window.STTManager = STTManager;
