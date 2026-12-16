import ctypes
import datetime
import ipaddress
import json
import os
import queue
import socket
import subprocess
import sys
import threading
import tkinter as tk
from tkinter import messagebox, ttk
import urllib.request
import webbrowser

# Make window crisp on HiDPI Windows displays
try:
    ctypes.windll.shcore.SetProcessDpiAwareness(1)
except Exception:
    pass

APP_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_FILE = os.path.join(APP_DIR, "server_config.json")
CERT_DIR = os.path.join(APP_DIR, "certs")
SERVER_JS = os.path.join(APP_DIR, "server.js")

# NetCord Dark Theme Palette
BG_ROOT = "#0b0f19"
BG_CARD = "#111827"
BG_INPUT = "#1f2937"
BG_CONSOLE = "#070a12"
BORDER = "#283548"
TEXT_MAIN = "#f3f4f6"
TEXT_MUTED = "#9ca3af"
TEXT_DIM = "#6b7280"
ACCENT_INDIGO = "#6366f1"
ACCENT_INDIGO_HOVER = "#4f46e5"
ACCENT_GREEN = "#10b981"
ACCENT_GREEN_DARK = "#059669"
ACCENT_RED = "#ef4444"
ACCENT_RED_DARK = "#dc2626"
ACCENT_AMBER = "#f59e0b"
ACCENT_CYAN = "#06b6d4"


def detect_network_interfaces():
    """Returns list of dicts: [{'name': 'Wi-Fi', 'ip': '192.168.1.106', 'kind': 'wifi'}, ...]"""
    results = []
    try:
        node_script = (
            "const os=require('os'); const out=[];"
            "for (const [name, list] of Object.entries(os.networkInterfaces())) {"
            "  for (const item of list) {"
            "    if (item.family === 'IPv4' && !item.internal) {"
            "      out.push({name, ip: item.address});"
            "    }"
            "  }"
            "}"
            "console.log(JSON.stringify(out));"
        )
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.run(
            ["node", "-e", node_script],
            capture_output=True,
            text=True,
            timeout=5,
            creationflags=creationflags,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            raw = json.loads(proc.stdout.strip())
            for item in raw:
                name = item.get("name", "Ağ")
                ip = item.get("ip", "")
                low = name.lower()
                if "hamachi" in low or ip.startswith("25."):
                    kind = "hamachi"
                elif "wi-fi" in low or "wifi" in low or "wlan" in low:
                    kind = "wifi"
                elif "ethernet" in low:
                    kind = "ethernet"
                else:
                    kind = "other"
                results.append({"name": name, "ip": ip, "kind": kind})
    except Exception:
        # Fallback via socket
        try:
            for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
                ip = info[4][0]
                if not ip.startswith("127.") and not any(r["ip"] == ip for r in results):
                    kind = "hamachi" if ip.startswith("25.") else "other"
                    results.append({"name": "Hamachi" if kind == "hamachi" else "Yerel Ağ", "ip": ip, "kind": kind})
        except Exception:
            pass
    return results


def generate_ssl_certificate(ip_list):
    """Generates/updates self-signed cert with SANs for localhost + all detected/custom IPs."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    os.makedirs(CERT_DIR, exist_ok=True)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    subject = issuer = x509.Name([
        x509.NameAttribute(NameOID.COMMON_NAME, "NetCord Local & Hamachi Server"),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, "NetCord"),
    ])

    san_entries = [
        x509.DNSName("localhost"),
        x509.IPAddress(ipaddress.IPv4Address("127.0.0.1")),
    ]
    for ip_str in ip_list:
        ip_str = (ip_str or "").strip()
        if not ip_str or ip_str == "0.0.0.0":
            continue
        try:
            entry = x509.IPAddress(ipaddress.IPv4Address(ip_str))
            if entry not in san_entries:
                san_entries.append(entry)
        except ValueError:
            pass

    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + datetime.timedelta(days=365))
        .add_extension(x509.SubjectAlternativeName(san_entries), critical=False)
        .sign(key, hashes.SHA256())
    )

    with open(os.path.join(CERT_DIR, "key.pem"), "wb") as f:
        f.write(
            key.private_bytes(
                encoding=serialization.Encoding.PEM,
                format=serialization.PrivateFormat.TraditionalOpenSSL,
                encryption_algorithm=serialization.NoEncryption(),
            )
        )

    with open(os.path.join(CERT_DIR, "cert.pem"), "wb") as f:
        f.write(cert.public_bytes(serialization.Encoding.PEM))

    return [str(e.value) for e in san_entries]


class NetCordManagerApp:
    def __init__(self, root: tk.Tk):
        self.root = root
        self.root.title("NetCord Sunucu Yöneticisi (Wi-Fi & Hamachi)")
        self.root.geometry("820x720")
        self.root.minsize(760, 660)
        self.root.configure(bg=BG_ROOT)

        self.server_proc = None
        self.log_queue = queue.Queue()
        self.interfaces = []
        self.config = self.load_config()

        self.host_var = tk.StringVar()
        self.http_port_var = tk.StringVar(value=str(self.config.get("httpPort", 3000)))
        self.https_port_var = tk.StringVar(value=str(self.config.get("httpsPort", 3443)))

        self.configure_ttk_styles()
        self.build_ui()
        self.refresh_interfaces(select_saved=True)
        self.update_links_display()
        self.set_running_ui(False)

        # Background pollers
        self.root.after(100, self.drain_log_queue)
        self.root.after(3000, self.poll_server_stats)
        self.root.protocol("WM_DELETE_WINDOW", self.on_close)

    def configure_ttk_styles(self):
        style = ttk.Style()
        try:
            style.theme_use("clam")
        except Exception:
            pass
        style.configure(
            "Dark.TCombobox",
            fieldbackground=BG_INPUT,
            background=BG_INPUT,
            foreground=TEXT_MAIN,
            arrowcolor=TEXT_MAIN,
            bordercolor=BORDER,
            lightcolor=BORDER,
            darkcolor=BORDER,
            padding=6,
        )
        style.map(
            "Dark.TCombobox",
            fieldbackground=[("readonly", BG_INPUT)],
            foreground=[("readonly", TEXT_MAIN)],
        )

    def load_config(self):
        default = {"host": "0.0.0.0", "httpPort": 3000, "httpsPort": 3443}
        if os.path.exists(CONFIG_FILE):
            try:
                with open(CONFIG_FILE, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    default.update(data)
            except Exception:
                pass
        return default

    def save_config(self, host, http_port, https_port):
        self.config = {"host": host, "httpPort": http_port, "httpsPort": https_port}
        try:
            with open(CONFIG_FILE, "w", encoding="utf-8") as f:
                json.dump(self.config, f, indent=2)
        except Exception as e:
            self.append_log(f"[UYARI] Ayarlar kaydedilemedi: {e}")

    def parse_selected_host(self):
        raw = self.host_var.get().strip()
        if " — " in raw:
            return raw.split(" — ")[0].strip()
        if " " in raw:
            return raw.split(" ")[0].strip()
        return raw or "0.0.0.0"

    def build_ui(self):
        # Top Header Bar
        header = tk.Frame(self.root, bg=BG_CARD, highlightbackground=BORDER, highlightthickness=1)
        header.pack(fill="x", padx=16, pady=(14, 10))

        left_h = tk.Frame(header, bg=BG_CARD)
        left_h.pack(side="left", padx=16, pady=12)
        tk.Label(
            left_h,
            text="NetCord Sunucu Yöneticisi",
            font=("Segoe UI", 15, "bold"),
            fg=TEXT_MAIN,
            bg=BG_CARD,
        ).pack(anchor="w")
        tk.Label(
            left_h,
            text="Wi-Fi & Hamachi Kontrollü Ses Sunucusu • IP, Port ve Otomatik HTTPS Yönetimi",
            font=("Segoe UI", 9),
            fg=TEXT_MUTED,
            bg=BG_CARD,
        ).pack(anchor="w")

        right_h = tk.Frame(header, bg=BG_CARD)
        right_h.pack(side="right", padx=16, pady=12)

        self.status_badge = tk.Label(
            right_h,
            text="● SUNUCU KAPALI",
            font=("Segoe UI", 10, "bold"),
            fg="#fca5a5",
            bg="#3b1219",
            padx=12,
            pady=5,
        )
        self.status_badge.pack(anchor="e")

        self.stats_label = tk.Label(
            right_h,
            text="Bağlı kullanıcı: -",
            font=("Segoe UI", 8),
            fg=TEXT_MUTED,
            bg=BG_CARD,
        )
        self.stats_label.pack(anchor="e", pady=(4, 0))

        # Card 1: Network & Port Settings
        settings_card = tk.Frame(self.root, bg=BG_CARD, highlightbackground=BORDER, highlightthickness=1)
        settings_card.pack(fill="x", padx=16, pady=(0, 10))

        sec1_top = tk.Frame(settings_card, bg=BG_CARD)
        sec1_top.pack(fill="x", padx=16, pady=(12, 6))
        tk.Label(
            sec1_top,
            text="SUNUCU IP VE PORT AYARLARI",
            font=("Segoe UI", 9, "bold"),
            fg=ACCENT_CYAN,
            bg=BG_CARD,
        ).pack(side="left")

        tk.Button(
            sec1_top,
            text="🔄 Ağları Yenile (Wi-Fi / Hamachi)",
            command=lambda: self.refresh_interfaces(select_saved=False),
            font=("Segoe UI", 9, "bold"),
            bg=BG_INPUT,
            fg=TEXT_MAIN,
            activebackground="#374151",
            activeforeground=TEXT_MAIN,
            relief="flat",
            padx=10,
            pady=3,
            cursor="hand2",
        ).pack(side="right")

        form_frame = tk.Frame(settings_card, bg=BG_CARD)
        form_frame.pack(fill="x", padx=16, pady=(2, 14))
        form_frame.columnconfigure(0, weight=3)
        form_frame.columnconfigure(1, weight=1)
        form_frame.columnconfigure(2, weight=1)

        # Host IP selector
        tk.Label(form_frame, text="Dinlenecek IP Adresi (0.0.0.0 = Wi-Fi + Hamachi birlikte)", font=("Segoe UI", 8), fg=TEXT_MUTED, bg=BG_CARD).grid(row=0, column=0, sticky="w", pady=(0, 4))
        tk.Label(form_frame, text="HTTP Port", font=("Segoe UI", 8), fg=TEXT_MUTED, bg=BG_CARD).grid(row=0, column=1, sticky="w", padx=(12, 0), pady=(0, 4))
        tk.Label(form_frame, text="HTTPS Port (Mikrofon)", font=("Segoe UI", 8), fg=TEXT_MUTED, bg=BG_CARD).grid(row=0, column=2, sticky="w", padx=(12, 0), pady=(0, 4))

        self.host_combo = ttk.Combobox(
            form_frame,
            textvariable=self.host_var,
            style="Dark.TCombobox",
            font=("Consolas", 10),
        )
        self.host_combo.grid(row=1, column=0, sticky="ew")
        self.host_combo.bind("<<ComboboxSelected>>", lambda _e: self.update_links_display())
        self.host_combo.bind("<KeyRelease>", lambda _e: self.update_links_display())

        self.http_entry = tk.Entry(
            form_frame,
            textvariable=self.http_port_var,
            font=("Consolas", 10, "bold"),
            bg=BG_INPUT,
            fg=TEXT_MAIN,
            insertbackground=TEXT_MAIN,
            relief="flat",
            highlightbackground=BORDER,
            highlightthickness=1,
        )
        self.http_entry.grid(row=1, column=1, sticky="ew", padx=(12, 0), ipady=6)
        self.http_entry.bind("<KeyRelease>", lambda _e: self.update_links_display())

        self.https_entry = tk.Entry(
            form_frame,
            textvariable=self.https_port_var,
            font=("Consolas", 10, "bold"),
            bg=BG_INPUT,
            fg=TEXT_MAIN,
            insertbackground=TEXT_MAIN,
            relief="flat",
            highlightbackground=BORDER,
            highlightthickness=1,
        )
        self.https_entry.grid(row=1, column=2, sticky="ew", padx=(12, 0), ipady=6)
        self.https_entry.bind("<KeyRelease>", lambda _e: self.update_links_display())

        # Control Buttons Row
        ctrl_frame = tk.Frame(self.root, bg=BG_ROOT)
        ctrl_frame.pack(fill="x", padx=16, pady=(0, 10))

        self.btn_start = tk.Button(
            ctrl_frame,
            text="▶  Sunucuyu Başlat",
            command=self.start_server,
            font=("Segoe UI", 10, "bold"),
            bg=ACCENT_GREEN,
            fg="#052e16",
            activebackground=ACCENT_GREEN_DARK,
            activeforeground="#ffffff",
            relief="flat",
            padx=18,
            pady=9,
            cursor="hand2",
        )
        self.btn_start.pack(side="left", padx=(0, 8))

        self.btn_stop = tk.Button(
            ctrl_frame,
            text="⏹  Sunucuyu Durdur",
            command=self.stop_server,
            font=("Segoe UI", 10, "bold"),
            bg=ACCENT_RED,
            fg="#ffffff",
            activebackground=ACCENT_RED_DARK,
            activeforeground="#ffffff",
            relief="flat",
            padx=18,
            pady=9,
            cursor="hand2",
        )
        self.btn_stop.pack(side="left", padx=(0, 8))

        self.btn_restart = tk.Button(
            ctrl_frame,
            text="🔄  Yeniden Başlat",
            command=self.restart_server,
            font=("Segoe UI", 10, "bold"),
            bg=ACCENT_INDIGO,
            fg="#ffffff",
            activebackground=ACCENT_INDIGO_HOVER,
            activeforeground="#ffffff",
            relief="flat",
            padx=16,
            pady=9,
            cursor="hand2",
        )
        self.btn_restart.pack(side="left", padx=(0, 8))

        self.btn_firewall = tk.Button(
            ctrl_frame,
            text="🛡️  Hamachi & Wi-Fi Firewall İzni Ver",
            command=self.apply_firewall_rules,
            font=("Segoe UI", 9, "bold"),
            bg="#3b2b0a",
            fg="#fcd34d",
            activebackground="#59400f",
            activeforeground="#fef3c7",
            relief="flat",
            highlightbackground="#92400e",
            highlightthickness=1,
            padx=14,
            pady=9,
            cursor="hand2",
        )
        self.btn_firewall.pack(side="right")

        # Card 2: Shareable Connection Links
        links_card = tk.Frame(self.root, bg=BG_CARD, highlightbackground=BORDER, highlightthickness=1)
        links_card.pack(fill="x", padx=16, pady=(0, 10))

        tk.Label(
            links_card,
            text="PAYLAŞILABİLİR BAĞLANTI ADRESLERİ (MİKROFON İÇİN HTTPS ÖNERİLİR)",
            font=("Segoe UI", 9, "bold"),
            fg=ACCENT_CYAN,
            bg=BG_CARD,
        ).pack(anchor="w", padx=16, pady=(10, 6))

        self.links_container = tk.Frame(links_card, bg=BG_CARD)
        self.links_container.pack(fill="x", padx=16, pady=(0, 12))

        # Card 3: Live Server Log Console
        log_card = tk.Frame(self.root, bg=BG_CARD, highlightbackground=BORDER, highlightthickness=1)
        log_card.pack(fill="both", expand=True, padx=16, pady=(0, 14))

        log_top = tk.Frame(log_card, bg=BG_CARD)
        log_top.pack(fill="x", padx=14, pady=(10, 6))
        tk.Label(
            log_top,
            text="CANLI SUNUCU LOGLARI",
            font=("Segoe UI", 9, "bold"),
            fg=ACCENT_CYAN,
            bg=BG_CARD,
        ).pack(side="left")

        tk.Button(
            log_top,
            text="Temizle",
            command=self.clear_logs,
            font=("Segoe UI", 8),
            bg=BG_INPUT,
            fg=TEXT_MUTED,
            activebackground="#374151",
            activeforeground=TEXT_MAIN,
            relief="flat",
            padx=8,
            pady=2,
            cursor="hand2",
        ).pack(side="right")

        log_wrap = tk.Frame(log_card, bg=BG_CONSOLE)
        log_wrap.pack(fill="both", expand=True, padx=14, pady=(0, 12))

        self.log_text = tk.Text(
            log_wrap,
            bg=BG_CONSOLE,
            fg="#d1d5db",
            font=("Consolas", 9),
            relief="flat",
            wrap="word",
            state="disabled",
            padx=10,
            pady=8,
        )
        scrollbar = tk.Scrollbar(log_wrap, command=self.log_text.yview)
        self.log_text.configure(yscrollcommand=scrollbar.set)
        scrollbar.pack(side="right", fill="y")
        self.log_text.pack(side="left", fill="both", expand=True)

        self.log_text.tag_config("info", foreground="#93c5fd")
        self.log_text.tag_config("ok", foreground="#6ee7b7")
        self.log_text.tag_config("warn", foreground="#fcd34d")
        self.log_text.tag_config("err", foreground="#fca5a5")

    def refresh_interfaces(self, select_saved=False):
        self.interfaces = detect_network_interfaces()
        options = ["0.0.0.0 — Tüm Ağlar (Wi-Fi + Hamachi + Localhost)"]

        for iface in self.interfaces:
            tag = ""
            if iface["kind"] == "hamachi":
                tag = "Hamachi"
            elif iface["kind"] == "wifi":
                tag = f"Wi-Fi ({iface['name']})"
            else:
                tag = iface["name"]
            options.append(f"{iface['ip']} — {tag}")

        options.append("127.0.0.1 — Sadece Bu Bilgisayar")
        self.host_combo["values"] = options

        if select_saved:
            saved_host = self.config.get("host", "0.0.0.0")
            matched = next((opt for opt in options if opt.startswith(saved_host + " ")), None)
            self.host_var.set(matched if matched else saved_host)
        elif not self.host_var.get():
            self.host_var.set(options[0])

        self.update_links_display()
        self.append_log(
            f"[AĞ] Algılanan arayüzler: "
            + (", ".join(f"{i['name']}={i['ip']}" for i in self.interfaces) or "Yalnızca Localhost"),
            "info",
        )

    def update_links_display(self):
        for w in self.links_container.winfo_children():
            w.destroy()

        host = self.parse_selected_host()
        https_port = self.https_port_var.get().strip() or "3443"
        http_port = self.http_port_var.get().strip() or "3000"

        rows = []
        if host == "0.0.0.0":
            rows.append(("Senin PC (Localhost)", f"https://localhost:{https_port}", True))
            hamachi_ifaces = [i for i in self.interfaces if i["kind"] == "hamachi"]
            wifi_ifaces = [i for i in self.interfaces if i["kind"] == "wifi"]
            other_ifaces = [i for i in self.interfaces if i["kind"] not in ("hamachi", "wifi")]

            for i in hamachi_ifaces:
                rows.append((f"Hamachi ({i['name']})", f"https://{i['ip']}:{https_port}", False))
            for i in wifi_ifaces:
                rows.append((f"Wi-Fi ({i['name']})", f"https://{i['ip']}:{https_port}", False))
            for i in other_ifaces:
                rows.append((f"Ağ ({i['name']})", f"https://{i['ip']}:{https_port}", False))
        else:
            rows.append((f"Seçili IP (HTTPS)", f"https://{host}:{https_port}", True))
            rows.append((f"Seçili IP (HTTP)", f"http://{host}:{http_port}", False))

        if not any("Hamachi" in r[0] for r in rows) and host == "0.0.0.0":
            rows.append(("Hamachi", "Hamachi adaptörü algılanmadı (Hamachi açık mı?)", None))

        for label_txt, url, show_open in rows:
            row = tk.Frame(self.links_container, bg=BG_INPUT, padx=10, pady=6)
            row.pack(fill="x", pady=3)

            tk.Label(
                row,
                text=label_txt,
                font=("Segoe UI", 9, "bold"),
                fg=ACCENT_GREEN if "Hamachi" in label_txt else TEXT_MUTED,
                bg=BG_INPUT,
                width=22,
                anchor="w",
            ).pack(side="left")

            tk.Label(
                row,
                text=url,
                font=("Consolas", 9, "bold"),
                fg=TEXT_MAIN if show_open is not None else TEXT_DIM,
                bg=BG_INPUT,
                anchor="w",
            ).pack(side="left", fill="x", expand=True)

            if show_open is not None:
                copy_btn = tk.Button(
                    row,
                    text="Kopyala",
                    font=("Segoe UI", 8, "bold"),
                    bg="#334155",
                    fg=TEXT_MAIN,
                    activebackground="#475569",
                    activeforeground="#ffffff",
                    relief="flat",
                    padx=10,
                    pady=2,
                    cursor="hand2",
                )
                copy_btn.configure(command=lambda u=url, b=copy_btn: self.copy_url(u, b))
                copy_btn.pack(side="right", padx=(6, 0))

                if show_open:
                    tk.Button(
                        row,
                        text="Tarayıcıda Aç",
                        command=lambda u=url: webbrowser.open(u),
                        font=("Segoe UI", 8, "bold"),
                        bg=ACCENT_INDIGO,
                        fg="#ffffff",
                        activebackground=ACCENT_INDIGO_HOVER,
                        activeforeground="#ffffff",
                        relief="flat",
                        padx=10,
                        pady=2,
                        cursor="hand2",
                    ).pack(side="right")

    def copy_url(self, url, btn):
        self.root.clipboard_clear()
        self.root.clipboard_append(url)
        btn.configure(text="Kopyalandı ✓", bg=ACCENT_GREEN, fg="#052e16")
        self.root.after(1400, lambda: btn.configure(text="Kopyala", bg="#334155", fg=TEXT_MAIN) if btn.winfo_exists() else None)

    def validate_inputs(self):
        host = self.parse_selected_host()
        try:
            http_port = int(self.http_port_var.get().strip())
            https_port = int(self.https_port_var.get().strip())
            if not (1 <= http_port <= 65535 and 1 <= https_port <= 65535):
                raise ValueError("Port aralığı 1-65535 olmalıdır.")
            if http_port == https_port:
                raise ValueError("HTTP ve HTTPS portları aynı olamaz.")
        except ValueError as e:
            messagebox.showerror("Geçersiz Port", str(e))
            return None
        return host, http_port, https_port

    def start_server(self):
        if self.is_running():
            return

        validated = self.validate_inputs()
        if not validated:
            return
        host, http_port, https_port = validated
        self.save_config(host, http_port, https_port)
        self.update_links_display()

        # Auto-regenerate SSL cert for all current Wi-Fi + Hamachi + chosen IP
        try:
            all_ips = [i["ip"] for i in self.interfaces]
            if host not in ("0.0.0.0", "127.0.0.1"):
                all_ips.append(host)
            sans = generate_ssl_certificate(all_ips)
            self.append_log(f"[SSL] Sertifika güncellendi -> {', '.join(sans)}", "ok")
        except Exception as e:
            self.append_log(f"[UYARI] SSL sertifikası yenilenemedi ({e}), mevcut sertifika kullanılacak.", "warn")

        env = os.environ.copy()
        env["HOST"] = host
        env["PORT"] = str(http_port)
        env["HTTPS_PORT"] = str(https_port)

        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            self.server_proc = subprocess.Popen(
                ["node", SERVER_JS],
                cwd=APP_DIR,
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                creationflags=creationflags,
            )
            self.append_log(f"[SİSTEM] Sunucu başlatıldı (PID: {self.server_proc.pid}) -> {host} | HTTP:{http_port} | HTTPS:{https_port}", "ok")
            self.set_running_ui(True)
            threading.Thread(target=self.read_server_output, args=(self.server_proc,), daemon=True).start()
        except FileNotFoundError:
            messagebox.showerror("Node.js Bulunamadı", "Sistemde Node.js (node) bulunamadı.")
        except Exception as e:
            messagebox.showerror("Başlatma Hatası", f"Sunucu başlatılamadı:\n{e}")

    def read_server_output(self, proc):
        try:
            for line in iter(proc.stdout.readline, ""):
                if not line:
                    break
                self.log_queue.put(line.rstrip())
        except Exception:
            pass
        finally:
            code = proc.wait()
            self.log_queue.put(f"__PROC_EXITED__:{code}")

    def stop_server(self):
        if not self.is_running():
            self.set_running_ui(False)
            return

        proc = self.server_proc
        self.append_log(f"[SİSTEM] Sunucu durduruluyor (PID: {proc.pid})...", "warn")
        try:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
        except Exception as e:
            self.append_log(f"[HATA] Durdurma hatası: {e}", "err")
        self.server_proc = None
        self.set_running_ui(False)

    def restart_server(self):
        if self.is_running():
            self.stop_server()
            self.root.after(400, self.start_server)
        else:
            self.start_server()

    def apply_firewall_rules(self):
        validated = self.validate_inputs()
        if not validated:
            return
        _, http_port, https_port = validated

        ps_cmd = (
            f"Remove-NetFirewallRule -DisplayName 'NetCord Manager*' -ErrorAction SilentlyContinue; "
            f"New-NetFirewallRule -DisplayName 'NetCord Manager HTTP {http_port}' -Direction Inbound -Protocol TCP -LocalPort {http_port} -Profile Any -Action Allow | Out-Null; "
            f"New-NetFirewallRule -DisplayName 'NetCord Manager HTTPS {https_port}' -Direction Inbound -Protocol TCP -LocalPort {https_port} -Profile Any -Action Allow | Out-Null"
        )
        try:
            ret = ctypes.windll.shell32.ShellExecuteW(
                None,
                "runas",
                "powershell.exe",
                f"-NoProfile -ExecutionPolicy Bypass -Command \"{ps_cmd}\"",
                None,
                0,
            )
            if ret > 32:
                self.append_log(
                    f"[FIREWALL] Yönetici onayı istendi -> Port {http_port} ve {https_port} (Hamachi + Wi-Fi / Tüm Profiller) için kural ekleniyor.",
                    "ok",
                )
            else:
                self.append_log("[FIREWALL] Yönetici izni iptal edildi veya başlatılamadı.", "warn")
        except Exception as e:
            messagebox.showerror("Firewall Hatası", str(e))

    def is_running(self):
        return self.server_proc is not None and self.server_proc.poll() is None

    def set_running_ui(self, running: bool):
        if running:
            pid = self.server_proc.pid if self.server_proc else "-"
            self.status_badge.configure(text=f"● SUNUCU ÇALIŞIYOR (PID: {pid})", fg="#6ee7b7", bg="#064e3b")
            self.btn_start.configure(state="disabled", bg="#1f2937", fg=TEXT_DIM)
            self.btn_stop.configure(state="normal", bg=ACCENT_RED, fg="#ffffff")
            self.host_combo.configure(state="disabled")
            self.http_entry.configure(state="disabled")
            self.https_entry.configure(state="disabled")
        else:
            self.status_badge.configure(text="● SUNUCU KAPALI", fg="#fca5a5", bg="#3b1219")
            self.stats_label.configure(text="Bağlı kullanıcı: -")
            self.btn_start.configure(state="normal", bg=ACCENT_GREEN, fg="#052e16")
            self.btn_stop.configure(state="disabled", bg="#1f2937", fg=TEXT_DIM)
            self.host_combo.configure(state="normal")
            self.http_entry.configure(state="normal")
            self.https_entry.configure(state="normal")

    def append_log(self, text, tag=None):
        ts = datetime.datetime.now().strftime("%H:%M:%S")
        line = f"[{ts}] {text}\n"
        if tag is None:
            low = text.lower()
            if "[hata]" in low or "error" in low:
                tag = "err"
            elif "[uyarı]" in low or "warn" in low:
                tag = "warn"
            elif "dinleniyor" in low or "https" in low or "[ssl]" in low:
                tag = "ok"
            else:
                tag = "info"

        self.log_text.configure(state="normal")
        self.log_text.insert("end", line, tag)
        self.log_text.see("end")
        self.log_text.configure(state="disabled")

    def clear_logs(self):
        self.log_text.configure(state="normal")
        self.log_text.delete("1.0", "end")
        self.log_text.configure(state="disabled")

    def drain_log_queue(self):
        try:
            while True:
                msg = self.log_queue.get_nowait()
                if msg.startswith("__PROC_EXITED__:"):
                    code = msg.split(":", 1)[1]
                    self.server_proc = None
                    self.set_running_ui(False)
                    self.append_log(f"[SİSTEM] Sunucu durdu (Çıkış kodu: {code}).", "warn" if code == "0" else "err")
                else:
                    self.append_log(msg)
        except queue.Empty:
            pass
        self.root.after(120, self.drain_log_queue)

    def poll_server_stats(self):
        if self.is_running():
            http_port = self.config.get("httpPort", 3000)
            host = self.config.get("host", "0.0.0.0")
            probe_host = "127.0.0.1" if host == "0.0.0.0" else host

            def fetch():
                try:
                    with urllib.request.urlopen(f"http://{probe_host}:{http_port}/api/network-stats", timeout=1.5) as resp:
                        data = json.loads(resp.read().decode("utf-8"))
                        rooms = data.get("activeRooms", {})
                        m = rooms.get("meeting", {}).get("userCount", 0)
                        g = rooms.get("gaming", {}).get("userCount", 0)
                        s = rooms.get("studio", {}).get("userCount", 0)
                        total = m + g + s
                        summary = f"Odalar ({total} kişi): Toplantı:{m} • Oyun:{g} • Stüdyo:{s}"
                        self.root.after(0, lambda: self.stats_label.configure(text=summary))
                except Exception:
                    pass

            threading.Thread(target=fetch, daemon=True).start()

        self.root.after(3000, self.poll_server_stats)

    def on_close(self):
        if self.is_running():
            self.stop_server()
        self.root.destroy()


if __name__ == "__main__":
    try:
        root = tk.Tk()
        app = NetCordManagerApp(root)
        root.mainloop()
    except Exception as exc:
        import traceback
        ctypes.windll.user32.MessageBoxW(
            0,
            f"NetCord Sunucu Yöneticisi başlatılırken hata oluştu:\n\n{traceback.format_exc()}",
            "NetCord Hata",
            0x10,
        )
