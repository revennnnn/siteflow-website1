#!/usr/bin/env python3
"""A small, dependency-free website-order platform with SQLite persistence."""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import sys
import time
import uuid
from datetime import datetime, timezone
from getpass import getpass
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DATA_DIR = BASE_DIR / "data"
DB_PATH = DATA_DIR / "orders.sqlite3"
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8000"))
DATABASE_URL = os.environ.get("DATABASE_URL", "").strip()
USE_POSTGRES = bool(DATABASE_URL)
SESSION_TTL = 12 * 60 * 60
PBKDF2_ITERATIONS = 310_000
MAX_BODY = 64 * 1024
ORDER_STATUSES = {"В работе", "Не принят"}
RATE_LIMIT: dict[str, list[float]] = {}
LOGIN_RATE_LIMIT: dict[str, list[float]] = {}


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class PostgresConnection:
    """Small adapter so the application can use the same ? placeholders on SQLite and PostgreSQL."""

    def __init__(self, connection: Any):
        self.connection = connection

    def __enter__(self):
        self.connection.__enter__()
        return self

    def __exit__(self, exc_type, exc, tb):
        return self.connection.__exit__(exc_type, exc, tb)

    def execute(self, query: str, params: tuple = ()):
        return self.connection.execute(query.replace("?", "%s"), params)


def connect_db():
    if USE_POSTGRES:
        try:
            import psycopg
            from psycopg.rows import dict_row
        except ImportError as exc:
            raise RuntimeError("PostgreSQL support is missing. Install requirements.txt.") from exc
        connection = psycopg.connect(DATABASE_URL, sslmode="require", row_factory=dict_row)
        return PostgresConnection(connection)

    con = sqlite3.connect(DB_PATH, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    con.execute("PRAGMA busy_timeout = 10000")
    return con


def init_db() -> None:
    if USE_POSTGRES:
        # The free Render filesystem is temporary, so production uses Neon PostgreSQL.
        with connect_db() as con:
            statements = [
                """CREATE TABLE IF NOT EXISTS admins (
                    username TEXT PRIMARY KEY,
                    password_salt BYTEA NOT NULL,
                    password_hash BYTEA NOT NULL,
                    created_at TEXT NOT NULL
                )""",
                """CREATE TABLE IF NOT EXISTS orders (
                    id TEXT PRIMARY KEY,
                    access_hash TEXT NOT NULL UNIQUE,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL,
                    budget TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'Ожидает рассмотрения',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )""",
                """CREATE TABLE IF NOT EXISTS sessions (
                    token_hash TEXT PRIMARY KEY,
                    csrf_token TEXT NOT NULL,
                    created_at DOUBLE PRECISION NOT NULL,
                    expires_at DOUBLE PRECISION NOT NULL
                )""",
                "CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at DESC)",
                "CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at)",
            ]
            for statement in statements:
                con.execute(statement)
        return

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with connect_db() as con:
        con.execute("PRAGMA journal_mode = WAL")
        con.executescript(
            """
            CREATE TABLE IF NOT EXISTS admins (
                username TEXT PRIMARY KEY,
                password_salt BLOB NOT NULL,
                password_hash BLOB NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS orders (
                id TEXT PRIMARY KEY,
                access_hash TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                description TEXT NOT NULL,
                budget TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'Ожидает рассмотрения',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                csrf_token TEXT NOT NULL,
                created_at REAL NOT NULL,
                expires_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
            """
        )


def password_record(password: str, salt: bytes | None = None) -> tuple[bytes, bytes]:
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return salt, digest


def set_admin(username: str, password: str) -> None:
    salt, digest = password_record(password)
    with connect_db() as con:
        if USE_POSTGRES:
            con.execute(
                """INSERT INTO admins(username, password_salt, password_hash, created_at)
                   VALUES (?, ?, ?, ?)
                   ON CONFLICT(username) DO UPDATE SET
                     password_salt = EXCLUDED.password_salt,
                     password_hash = EXCLUDED.password_hash,
                     created_at = EXCLUDED.created_at""",
                (username, salt, digest, utc_now()),
            )
        else:
            con.execute(
                "INSERT OR REPLACE INTO admins(username, password_salt, password_hash, created_at) VALUES (?, ?, ?, ?)",
                (username, salt, digest, utc_now()),
            )
        con.execute("DELETE FROM sessions")


def setup_admin(reset: bool = False) -> None:
    with connect_db() as con:
        existing = con.execute("SELECT username FROM admins LIMIT 1").fetchone()
    if existing and not reset:
        return

    env_user = os.environ.get("ADMIN_USERNAME", "admin").strip() or "admin"
    env_password = os.environ.get("ADMIN_PASSWORD", "")
    if env_password:
        if len(env_password) < 12:
            raise SystemExit("ADMIN_PASSWORD must contain at least 12 characters.")
        set_admin(env_user, env_password)
        print(f"Admin account '{env_user}' has been configured from environment variables.")
        return

    if not sys.stdin.isatty():
        raise SystemExit(
            "Admin account is not configured. Run this app in a terminal for first-time setup, "
            "or set ADMIN_USERNAME and ADMIN_PASSWORD (minimum 12 characters)."
        )

    print("\n=== Initial administrator setup ===")
    print("Create a strong password (at least 12 characters). It will be stored as a password hash.\n")
    username = input(f"Administrator username [{env_user}]: ").strip() or env_user
    while True:
        password = getpass("Administrator password: ")
        if len(password) < 12:
            print("The password must contain at least 12 characters.")
            continue
        confirmation = getpass("Repeat password: ")
        if not hmac.compare_digest(password, confirmation):
            print("Passwords do not match. Try again.")
            continue
        break
    set_admin(username, password)
    print(f"Administrator '{username}' created. Keep the password in a safe place.\n")


def sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


class AppHandler(BaseHTTPRequestHandler):
    server_version = "OrderStudio/1.0"

    def log_message(self, fmt: str, *args) -> None:
        # Avoid logging customer-provided content or secret tokens.
        super().log_message(fmt, *args)

    def end_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
            "font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
        )
        super().end_headers()

    def send_json(self, payload: dict, status: int = 200, extra_headers: dict[str, str] | None = None) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for key, value in extra_headers.items():
                self.send_header(key, value)
        self.end_headers()
        self.wfile.write(raw)

    def read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > MAX_BODY:
            raise ValueError("Некорректный размер запроса.")
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ValueError("Некорректный формат данных.")
        if not isinstance(data, dict):
            raise ValueError("Ожидался объект JSON.")
        return data

    def client_ip(self) -> str:
        # Do not trust arbitrary X-Forwarded-For headers; use the direct peer.
        return self.client_address[0]

    def get_session(self) -> tuple[str | None, Any | None]:
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
        except Exception:
            return None, None
        if "sid" not in cookie:
            return None, None
        raw_token = cookie["sid"].value
        if len(raw_token) < 32 or len(raw_token) > 128:
            return None, None
        token_hash = sha256_hex(raw_token)
        with connect_db() as con:
            row = con.execute(
                "SELECT token_hash, csrf_token, expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?",
                (token_hash, time.time()),
            ).fetchone()
        return raw_token, row

    def require_admin(self, data: dict | None = None) -> tuple[bool, Any | None]:
        _, session = self.get_session()
        if not session:
            self.send_json({"error": "Требуется вход администратора."}, HTTPStatus.UNAUTHORIZED)
            return False, None
        if data is not None:
            supplied = str(data.get("csrf", ""))
            if not hmac.compare_digest(supplied, session["csrf_token"]):
                self.send_json({"error": "Проверка безопасности не пройдена. Обновите страницу."}, HTTPStatus.FORBIDDEN)
                return False, session
        return True, session

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        if path == "/api/health":
            self.send_json({"ok": True, "storage": "PostgreSQL" if USE_POSTGRES else "SQLite"})
            return
        if path == "/api/admin/session":
            _, session = self.get_session()
            if session:
                self.send_json({"authenticated": True, "csrf": session["csrf_token"]})
            else:
                self.send_json({"authenticated": False})
            return
        if path == "/api/admin/orders":
            ok, _ = self.require_admin()
            if not ok:
                return
            with connect_db() as con:
                rows = con.execute(
                    "SELECT id, name, description, budget, status, created_at, updated_at FROM orders ORDER BY created_at DESC"
                ).fetchall()
            self.send_json({"orders": [dict(row) for row in rows]})
            return

        static_files = {
            "/": (STATIC_DIR / "index.html", "text/html; charset=utf-8"),
            "/index.html": (STATIC_DIR / "index.html", "text/html; charset=utf-8"),
            "/admin": (STATIC_DIR / "admin.html", "text/html; charset=utf-8"),
            "/admin/": (STATIC_DIR / "admin.html", "text/html; charset=utf-8"),
            "/static/site.css": (STATIC_DIR / "site.css", "text/css; charset=utf-8"),
            "/static/app.js": (STATIC_DIR / "app.js", "application/javascript; charset=utf-8"),
            "/static/admin.js": (STATIC_DIR / "admin.js", "application/javascript; charset=utf-8"),
            "/static/favicon.svg": (STATIC_DIR / "favicon.svg", "image/svg+xml"),
        }
        if path not in static_files:
            self.send_json({"error": "Страница не найдена."}, HTTPStatus.NOT_FOUND)
            return
        file_path, content_type = static_files[path]
        if not file_path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        raw = file_path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(raw)

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        try:
            data = self.read_json()
        except ValueError as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
            return

        if path == "/api/orders":
            self.create_order(data)
        elif path == "/api/my-order":
            self.get_customer_order(data)
        elif path == "/api/admin/login":
            self.admin_login(data)
        elif path == "/api/admin/logout":
            if not self.require_admin(data)[0]:
                return
            _, session = self.get_session()
            if session:
                with connect_db() as con:
                    con.execute("DELETE FROM sessions WHERE token_hash = ?", (session["token_hash"],))
            secure = "; Secure" if self.headers.get("X-Forwarded-Proto", "").lower() == "https" else ""
            self.send_json({"ok": True}, extra_headers={"Set-Cookie": f"sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0{secure}"})
        else:
            self.send_json({"error": "Маршрут не найден."}, HTTPStatus.NOT_FOUND)

    def do_PATCH(self) -> None:
        path = urlparse(self.path).path
        prefix = "/api/admin/orders/"
        if not path.startswith(prefix) or not path.endswith("/status"):
            self.send_json({"error": "Маршрут не найден."}, HTTPStatus.NOT_FOUND)
            return
        try:
            data = self.read_json()
        except ValueError as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
            return
        ok, _ = self.require_admin(data)
        if not ok:
            return
        order_id = path[len(prefix):-len("/status")].strip("/")
        if not order_id or len(order_id) > 32:
            self.send_json({"error": "Некорректный номер заказа."}, HTTPStatus.BAD_REQUEST)
            return
        status = str(data.get("status", ""))
        if status not in ORDER_STATUSES:
            self.send_json({"error": "Недопустимый статус."}, HTTPStatus.BAD_REQUEST)
            return
        with connect_db() as con:
            cursor = con.execute(
                "UPDATE orders SET status = ?, updated_at = ? WHERE id = ?",
                (status, utc_now(), order_id),
            )
        if cursor.rowcount == 0:
            self.send_json({"error": "Заказ не найден."}, HTTPStatus.NOT_FOUND)
            return
        self.send_json({"ok": True, "status": status})

    def create_order(self, data: dict) -> None:
        now = time.time()
        ip = self.client_ip()
        hits = [stamp for stamp in RATE_LIMIT.get(ip, []) if now - stamp < 60]
        if len(hits) >= 8:
            self.send_json({"error": "Слишком много попыток. Попробуйте через минуту."}, HTTPStatus.TOO_MANY_REQUESTS)
            return
        hits.append(now)
        RATE_LIMIT[ip] = hits

        # Honeypot field used only to quietly reject simple bots.
        if str(data.get("website", "")).strip():
            self.send_json({"error": "Не удалось отправить заявку."}, HTTPStatus.BAD_REQUEST)
            return
        name = str(data.get("name", "")).strip()
        description = str(data.get("description", "")).strip()
        budget = str(data.get("budget", "")).strip()
        if not name or not description or not budget:
            self.send_json({"error": "Заполните все обязательные поля."}, HTTPStatus.BAD_REQUEST)
            return
        if len(name) > 80 or len(description) > 5000 or len(budget) > 100:
            self.send_json({"error": "Слишком длинное значение в одном из полей."}, HTTPStatus.BAD_REQUEST)
            return
        token = secrets.token_urlsafe(32)
        token_hash = sha256_hex(token)
        order_id = "VC-" + uuid.uuid4().hex[:8].upper()
        created = utc_now()
        with connect_db() as con:
            con.execute(
                "INSERT INTO orders(id, access_hash, name, description, budget, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (order_id, token_hash, name, description, budget, "Ожидает рассмотрения", created, created),
            )
        self.send_json(
            {
                "ok": True,
                "order": {
                    "id": order_id,
                    "name": name,
                    "description": description,
                    "budget": budget,
                    "status": "Ожидает рассмотрения",
                    "created_at": created,
                },
                # Returned once; only the hash is persisted in the database.
                "access_token": token,
            },
            HTTPStatus.CREATED,
        )

    def get_customer_order(self, data: dict) -> None:
        token = str(data.get("token", ""))
        if len(token) < 32 or len(token) > 128:
            self.send_json({"error": "Проверьте секретную ссылку или код доступа."}, HTTPStatus.BAD_REQUEST)
            return
        with connect_db() as con:
            row = con.execute(
                "SELECT id, name, description, budget, status, created_at, updated_at FROM orders WHERE access_hash = ?",
                (sha256_hex(token),),
            ).fetchone()
        if not row:
            self.send_json({"error": "Заказ не найден. Проверьте ссылку или код доступа."}, HTTPStatus.NOT_FOUND)
            return
        self.send_json({"order": dict(row)})

    def admin_login(self, data: dict) -> None:
        now = time.time()
        ip = self.client_ip()
        attempts = [stamp for stamp in LOGIN_RATE_LIMIT.get(ip, []) if now - stamp < 60]
        if len(attempts) >= 8:
            self.send_json({"error": "Слишком много попыток входа. Попробуйте через минуту."}, HTTPStatus.TOO_MANY_REQUESTS)
            return
        attempts.append(now)
        LOGIN_RATE_LIMIT[ip] = attempts
        username = str(data.get("username", "")).strip()
        password = str(data.get("password", ""))
        with connect_db() as con:
            admin = con.execute(
                "SELECT username, password_salt, password_hash FROM admins WHERE username = ?",
                (username,),
            ).fetchone()
        if not admin:
            # Similar-cost operation reduces username enumeration timing differences.
            password_record(password or "invalid-password", b"\x00" * 16)
            self.send_json({"error": "Неверный логин или пароль."}, HTTPStatus.UNAUTHORIZED)
            return
        _, candidate = password_record(password, bytes(admin["password_salt"]))
        if not hmac.compare_digest(candidate, bytes(admin["password_hash"])):
            self.send_json({"error": "Неверный логин или пароль."}, HTTPStatus.UNAUTHORIZED)
            return
        raw_token = secrets.token_urlsafe(36)
        csrf = secrets.token_urlsafe(24)
        token_hash = sha256_hex(raw_token)
        now = time.time()
        with connect_db() as con:
            con.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
            con.execute(
                "INSERT INTO sessions(token_hash, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?)",
                (token_hash, csrf, now, now + SESSION_TTL),
            )
        secure = "; Secure" if self.headers.get("X-Forwarded-Proto", "").lower() == "https" else ""
        cookie = f"sid={raw_token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={SESSION_TTL}{secure}"
        LOGIN_RATE_LIMIT.pop(ip, None)
        self.send_json({"ok": True, "username": admin["username"], "csrf": csrf}, extra_headers={"Set-Cookie": cookie})


def main() -> None:
    init_db()
    reset = "--reset-admin" in sys.argv
    setup_admin(reset=reset)
    print("==============================================")
    print("  OrderStudio is running")
    print(f"  Local address: http://127.0.0.1:{PORT}")
    print(f"  Admin panel:   http://127.0.0.1:{PORT}/admin")
    print(f"  Database:      {'PostgreSQL (external)' if USE_POSTGRES else DB_PATH}")
    print("  Press Ctrl+C to stop the server")
    print("==============================================")
    server = ThreadingHTTPServer((HOST, PORT), AppHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
