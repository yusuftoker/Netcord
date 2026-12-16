// STT Manager: Real-Time Edge Speech Recognition with Live Word-by-Word Interim Tracking & Language Switching
class STTManager {
  constructor() {
    this.SpeechRecognitionClass = window.SpeechRecognition || window.webkitSpeechRecognition || null;
    this.recognition = null;
    this.isListening = false;
    this.isStarting = false;
    this.restartTimer = null;
    this.lang = localStorage.getItem('netcord_stt_lang') || 'en-US';
    this.transcripts = [];
    this.currentSpeaker = 'User_1';
    this.isSupported = Boolean(this.SpeechRecognitionClass);

    this.onTranscriptAdded = null;
    this.onInterimUpdate = null;
    this.onStatusChange = null;
  }

  createRecognizer() {
    if (!this.SpeechRecognitionClass) return null;
    const rec = new this.SpeechRecognitionClass();
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.lang = this.lang;

    rec.onstart = () => {
      this.isStarting = false;
      if (this.onStatusChange) this.onStatusChange('listening', `Listening (${this.lang})`);
    };

    rec.onresult = (event) => {
      let interimText = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const phrase = (result[0] && result[0].transcript) ? result[0].transcript.trim() : '';
        if (!phrase) continue;

        if (result.isFinal) {
          this.addTranscriptEntry(this.currentSpeaker, phrase);
        } else {
          interimText += (interimText ? ' ' : '') + phrase;
        }
      }

      if (this.onInterimUpdate) {
        this.onInterimUpdate(interimText);
      }
    };

    rec.onerror = (event) => {
      this.isStarting = false;
      const err = event.error || 'unknown';
      console.warn('SpeechRecognition error:', err);

      if (err === 'not-allowed' || err === 'service-not-allowed') {
        this.isListening = false;
        if (this.onInterimUpdate) this.onInterimUpdate('');
        if (this.onStatusChange) this.onStatusChange('error', 'Mic/STT blocked — check browser permissions or use Chrome');
      } else if (err === 'audio-capture') {
        this.isListening = false;
        if (this.onInterimUpdate) this.onInterimUpdate('');
        if (this.onStatusChange) this.onStatusChange('error', 'No active microphone input detected');
      } else if (err === 'network') {
        if (this.onStatusChange) this.onStatusChange('warn', 'Speech service network hiccup — retrying...');
      } else if (err === 'no-speech') {
        if (this.onStatusChange) this.onStatusChange('listening', `Listening (${this.lang}) — waiting for voice...`);
      } else {
        if (this.onStatusChange) this.onStatusChange('warn', `STT warning: ${err}`);
      }
    };

    rec.onend = () => {
      this.isStarting = false;
      if (this.onInterimUpdate) this.onInterimUpdate('');

      // Clean delayed restart to avoid Chrome synchronous-restart deadlock
      if (this.isListening) {
        if (this.restartTimer) clearTimeout(this.restartTimer);
        this.restartTimer = setTimeout(() => {
          if (!this.isListening) return;
          this.startInternal();
        }, 260);
      } else {
        if (this.onStatusChange) this.onStatusChange('idle', 'Edge STT Ready');
      }
    };

    return rec;
  }

  startInternal() {
    if (!this.isSupported || this.isStarting) return false;
    try {
      this.isStarting = true;
      this.recognition = this.createRecognizer();
      this.recognition.start();
      return true;
    } catch (e) {
      this.isStarting = false;
      console.warn('STT start failed:', e.message);
      return false;
    }
  }

  setSpeaker(name) {
    this.currentSpeaker = name;
  }

  setLanguage(langCode) {
    this.lang = langCode || 'en-US';
    localStorage.setItem('netcord_stt_lang', this.lang);

    if (this.isListening && this.recognition) {
      // Restart recognizer immediately with new language model
      try { this.recognition.abort(); } catch (_) {}
      if (this.restartTimer) clearTimeout(this.restartTimer);
      this.restartTimer = setTimeout(() => {
        if (this.isListening) this.startInternal();
      }, 220);
    }
  }

  toggleListening() {
    if (!this.isSupported) {
      return { success: false, reason: 'unsupported' };
    }

    if (this.isListening) {
      this.isListening = false;
      if (this.restartTimer) {
        clearTimeout(this.restartTimer);
        this.restartTimer = null;
      }
      if (this.recognition) {
        try { this.recognition.stop(); } catch (_) {}
      }
      if (this.onInterimUpdate) this.onInterimUpdate('');
      if (this.onStatusChange) this.onStatusChange('idle', 'Edge STT Stopped');
      return { success: true, listening: false };
    } else {
      this.isListening = true;
      const started = this.startInternal();
      if (!started) {
        this.isListening = false;
        return { success: false, reason: 'start_failed' };
      }
      return { success: true, listening: true };
    }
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
