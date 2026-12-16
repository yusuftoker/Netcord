# NetCord — QoS-Driven Voice, Edge-AI & Secure Network Platform

**NetCord** is a multi-mode real-time voice, collaboration, and network diagnostics web application built for **Computer Networks**. It demonstrates context-aware **Quality of Service (QoS)** transport adaptation across 3 specialized voice channels, **Edge Computing Speech-to-Text (Edge-STT)** bandwidth minimization, **SHA-256 verified TCP segmented file sharing**, an **In-App Wireshark Packet Inspector**, and **Chapter 8 Network Security** with server-enforced **Role-Based Access Control (RBAC)**.

---

## ✨ Key Features

### 1. Three Context-Aware QoS Voice Rooms (Strict Single-Room Enforcement)
Users start in a live **Lobby** displaying real-time occupancy and participant roles across every room, and can join strictly **one room at a time** (with Discord-style live sidebar presence and one-click leave):
- **Meeting Room (`Balanced QoS + Shared Edge-STT`):**
  - Real-time **16 kHz PCM** voice with **50 ms jitter buffer**.
  - **Shared Edge Speech-to-Text:** Speech is transcribed locally in each participant's browser (`Web Speech API`, supporting both `en-US` and `tr-TR` with live word-by-word preview) and synced as lightweight JSON text packets into a shared room log—saving **~99.6% uplink bandwidth** compared to streaming raw 64 kbps audio to a central STT server.
  - **Focused AI Meeting Summary:** Generates an extractive summary of core concepts discussed plus the complete chronological shared conversation log (downloadable as Markdown or PDF/Print).
- **Gaming Room (`Pure UDP / Ultra-Low Latency`):**
  - Minimalist, distraction-free UI with live Ping (RTT) and Jitter badges.
  - Aggressive **25 ms jitter buffer**, open mic or **Spacebar Push-to-Talk**, and background Edge-STT suspended for zero overhead.
- **Studio & Chat (`High-Fidelity Audio + Downloadable TCP File Transfer`):**
  - **24 kHz HQ PCM** voice with **100 ms deep smoothing buffer**.
  - Fixed-height **scrollable TCP room chat**.
  - **Real Binary File Transfer (16 KB TCP Segments):** Files up to 10 MB (PDF, PNG/JPG, TXT, ZIP, etc.) are sliced into 16 KB segments, reassembled by peers in sequence order, verified with **SHA-256 checksums**, and rendered with image previews plus clickable **Open File** and **Download** buttons.

### 2. Chapter 8 Network Security & Role-Based Access Control (RBAC)
- **Transport Encryption:** Dual **HTTP + TLS/HTTPS (`wss://`)** server support so remote Wi-Fi and Hamachi devices get encrypted transport and browser microphone access.
- **Credential & Session Security:** Per-user salted **`crypto.scryptSync`** password hashing with timing-safe verification + **HMAC-SHA256** signed session tokens verified on WebSocket handshake.
- **3 Server-Enforced Roles:**

| Capability | Administrator | Manager | Viewer |
| :--- | :---: | :---: | :---: |
| Join Open Rooms & Listen to Voice | ✅ | ✅ | ✅ |
| Read Chat & Download Shared Files | ✅ | ✅ | ✅ |
| Transmit Voice, Send Chat & Upload Files | ✅ | ✅ | ❌ (`403 RBAC`) |
| Generate Meeting Reports, Lock Rooms, Mute & Deafen Users | ✅ | ✅ | ❌ |
| Kick Users, Change Live Roles, Self-Override & Full Audit Log | ✅ | ❌ | ❌ |

- **Inline Room Moderation:** Administrators and Managers get compact square **Mute / Deafen / Kick** buttons directly inside each participant's card, plus a **Security & RBAC Control Panel** with a live **Security Audit Log**.

### 3. Live Network Packet Inspector (In-App Wireshark)
Expandable bottom drawer capturing live `UDP`, `UDP/RTP`, `TCP`, `STT`, `TLS`, and `SEC` packets with timestamps, sequence numbers, payload sizes, and a live **RTT & Jitter Canvas Graph** (RFC 3550).

### 4. Windows Desktop Server Manager (Wi-Fi & Hamachi Ready)
Includes a dark-themed Python/Tkinter desktop GUI (`netcord_server_manager.py`) to:
- Start, Stop, and Restart the server with one click.
- Pick any bind IP (`0.0.0.0` for Wi-Fi + Hamachi simultaneously, or a specific interface/custom IP) and configure custom HTTP & HTTPS ports.
- Auto-generate self-signed TLS certificates (`certs/cert.pem`) matching your current Wi-Fi and Hamachi IPs.
- Apply Windows Firewall inbound allow rules for Hamachi & Wi-Fi in one click.

---

## 🏗️ System Architecture & Design Diagrams

| UML Component Architecture | Algorithm Flowchart |
| :---: | :---: |
| ![UML Component Architecture](assets/figure_uml_architecture.png) | ![Algorithm Flowchart](assets/figure_algorithm_flowchart.png) |

---

## 🚀 Quick Start (Run in 30 Seconds)

### Prerequisites
- **[Node.js](https://nodejs.org/) v18+** (tested on Node.js v24)
- *(Optional, for the Desktop Server Manager GUI & auto-HTTPS)* **Python 3.10+**

### Option A — Run via Terminal (Cross-Platform: Windows / macOS / Linux)
```bash
git clone https://github.com/yusuftoker/netcord.git
cd netcord
npm install
npm start
```
Open your browser at:
- **Local PC:** `http://localhost:3000`

### Option B — Run with the Windows Desktop Server Manager (Wi-Fi + Hamachi + Auto HTTPS)
1. Install Node.js dependencies and optional Python TLS helper:
   ```powershell
   npm install
   pip install -r requirements.txt
   ```
2. Double-click **`NetCord_Sunucu_Yonetici.vbs`** (or `NetCord_Sunucu_Yonetici.bat`).
3. Click **`🛡️ Hamachi & Wi-Fi Firewall İzni Ver`** once (to allow incoming LAN/Hamachi traffic through Windows Defender Firewall).
4. Click **`▶ Sunucuyu Başlat`** and copy the generated **Wi-Fi HTTPS** or **Hamachi HTTPS** link (`https://<your-ip>:3443`) to share with friends!

> **Note for Wi-Fi / Hamachi friends:** Because the server uses a locally generated self-signed TLS certificate, click **Advanced → Proceed** once in your browser to unlock encrypted WebSockets (`wss://`) and microphone access. On the host PC itself, `http://localhost:3000` works directly with full microphone and Web Speech API support.

---

## 🔑 Default Demo Accounts (RBAC)

You can sign in immediately with any of the pre-seeded demo accounts (or create your own account via the **Create Account** tab):

| Role | Username | Password |
| :--- | :--- | :--- |
| **Administrator** | `admin` | `admin123` |
| **Manager** | `manager` | `manager123` |
| **Viewer** | `viewer` | `viewer123` |

---

## 📁 Project Structure

```text
netcord/
├── server.js                      # Node.js HTTP/HTTPS + WebSocket Relay, RBAC Auth & AI Summary Engine
├── package.json                   # Node.js metadata & dependencies (express, ws)
├── requirements.txt               # Optional Python dependency for Desktop Manager auto-TLS
├── netcord_server_manager.py      # Windows Desktop Server Manager GUI (IP/Port, Wi-Fi & Hamachi)
├── NetCord_Sunucu_Yonetici.vbs    # One-click GUI launcher (no console window)
├── NetCord_Sunucu_Yonetici.bat    # Alternative batch launcher
├── assets/                        # UML & Flowchart architectural diagrams
└── public/                        # Frontend web application (100% Vanilla HTML/CSS/JS)
    ├── index.html                 # Sign-In Gate, Lobby, 3 Rooms, Packet Inspector & Modals
    ├── styles.css                 # Dark slate UI, scrollable chat, moderation controls & modals
    └── js/
        ├── app.js                 # Room lifecycle, RBAC UI enforcement, inline moderation & chat
        ├── audio.js               # Real-time Web Audio PCM capture & dynamic jitter-buffered playback
        ├── network.js             # Authenticated WebSocket client, SHA-256 file reassembly & telemetry
        ├── stt.js                 # Live word-by-word Edge Speech-to-Text (en-US / tr-TR)
        └── ai-summarizer.js       # Clean meeting summary & shared conversation log renderer
```

---

## 📄 License

This project is licensed under the **MIT License** — see [LICENSE](LICENSE) for details.
