#!/usr/bin/env python3
"""
Auth Server for Mumble Web Client (Python version)

Validates Netlify Identity JWT tokens and returns server credentials.
Zero additional dependencies - uses only Python stdlib.
"""

import hashlib
import http.server
import ipaddress
import json
import os
import re
import secrets
import select
import socket
import socketserver
import sqlite3
import threading
import time as time_mod
import urllib.request
import urllib.error
from collections import defaultdict
from time import time
from typing import Any, Optional
from urllib.parse import urlsplit
from mumble_auth import MumbleIdentityRegistry, MumbleSessionStore, create_mumble_authenticator

PORT = int(os.environ.get('AUTH_SERVER_PORT', 8082))
RATE_LIMIT_ERROR_MESSAGE = 'Too many authentication attempts, please try again later'
_DEADLINE_EXCEEDED_MESSAGE = 'absolute HTTP request deadline exceeded'
# Binding to 0.0.0.0 is intentional - server runs in container behind nginx
HOST = os.environ.get('AUTH_SERVER_HOST', '0.0.0.0')  # nosec B104


def _parse_trusted_proxies(config: str) -> tuple:
    """Parse comma-separated proxy IP addresses or networks."""
    networks = []
    for value in config.split(','):
        value = value.strip()
        if value:
            networks.append(ipaddress.ip_network(value, strict=False))
    return tuple(networks)


TRUSTED_PROXIES = _parse_trusted_proxies(os.environ.get('TRUSTED_PROXIES', ''))
if not TRUSTED_PROXIES:
    raise RuntimeError('TRUSTED_PROXIES must be configured with the reverse proxy IP(s) or CIDR(s)')


def _is_trusted_proxy(address, trusted_proxies: tuple) -> bool:
    return any(address in network for network in trusted_proxies)


def _resolve_client_ip(
    peer_ip: str, forwarded_for: Optional[str], trusted_proxies: tuple
) -> str:
    """Resolve client IP, accepting XFF only from configured trusted proxies."""
    try:
        peer_address = ipaddress.ip_address(peer_ip)
    except ValueError:
        return peer_ip

    if not forwarded_for or not _is_trusted_proxy(peer_address, trusted_proxies):
        return str(peer_address)

    forwarded_values = [value.strip() for value in forwarded_for.split(',')]
    if not forwarded_values:
        return str(peer_address)

    # Walk only the trusted suffix. A malformed client-supplied prefix must
    # not invalidate the valid client address and proxy chain to its right.
    for index in range(len(forwarded_values) - 1, -1, -1):
        try:
            address = ipaddress.ip_address(forwarded_values[index])
        except ValueError:
            return str(peer_address)
        if not _is_trusted_proxy(address, trusted_proxies):
            return str(address)
        if index == 0:
            return str(address)
    return str(peer_address)

def generate_secure_password(length: int = 32) -> str:
    """Generate a cryptographically secure URL-safe password.
    
    Args:
        length: Desired output length (not byte count). The function generates
                more bytes than needed and slices to exact length.
    """
    return secrets.token_urlsafe(length)[:length]


MUMBLE_IDENTITIES = MumbleIdentityRegistry(
    os.environ.get('MUMBLE_IDENTITY_DB', '/var/lib/mumble-auth/identities.sqlite3')
)
MUMBLE_SESSIONS = MumbleSessionStore()
MURMUR_AUTHENTICATOR_READY = threading.Event()

_GUACAMOLE_PASSWORD_ENV = {
    'admin': 'GUAC_ADMIN_PASSWORD',
    'editor': 'GUAC_EDITOR_PASSWORD',
    'watcher': 'GUAC_WATCHER_PASSWORD',
}
GUACAMOLE_PASSWORDS = {}
for role, environment_name in _GUACAMOLE_PASSWORD_ENV.items():
    password = os.environ.get(environment_name)
    if not password:
        raise RuntimeError(f'{environment_name} must be configured')
    GUACAMOLE_PASSWORDS[role] = password
if len(set(GUACAMOLE_PASSWORDS.values())) != len(GUACAMOLE_PASSWORDS):
    raise RuntimeError('Guacamole role passwords must be distinct')

AUTH_PROVIDER = os.environ.get('AUTH_PROVIDER', 'netlify')
AUTH_PROVIDERS = {
    'netlify': {
        'userEndpoint': os.environ.get('NETLIFY_IDENTITY_URL', 'https://welcome.flexpair.com/identity-proxy'),
        'subjectClaim': 'id',
        'displayNameClaim': 'user_metadata.full_name',
        'rolesClaim': 'app_metadata.roles',
        'allowedHosts': ('welcome.flexpair.com',)
    },
    'supabase': {
        'userEndpoint': f"{os.environ.get('SUPABASE_URL')}/auth/v1" if os.environ.get('SUPABASE_URL') else None,
        'subjectClaim': 'id',
        'displayNameClaim': 'user_metadata.full_name',
        'rolesClaim': 'app_metadata.roles',
        'allowedHostSuffixes': ('.supabase.co', '.supabase.in'),
        'allowedHostPrefixLabels': (1,)
    },
    'auth0': {
        'userEndpoint': f"https://{os.environ.get('AUTH0_DOMAIN')}" if os.environ.get('AUTH0_DOMAIN') else None,
        'subjectClaim': 'sub',
        'displayNameClaim': 'name',
        'rolesClaim': 'https://flexpair.com/roles',
        'allowedHostSuffixes': ('.auth0.com',),
        'allowedHostPrefixLabels': (1, 2)
    }
}

class RateLimiter:
    """Manages rate limiting with thread-safe timestamp tracking."""
    def __init__(self, window_seconds: int = 15 * 60, max_requests: int = 30):
        self.store: dict = defaultdict(list)
        self.window = window_seconds
        self.max_requests = max_requests
        self.last_cleanup = time()
        self.cleanup_interval = min(window_seconds, 60)
        self.lock = threading.Lock()

    def check(self, client_ip: str) -> bool:
        """Check if client has exceeded rate limit. Returns True if allowed."""
        now = time()
        with self.lock:
            if now - self.last_cleanup >= self.cleanup_interval:
                self._cleanup_unsafe(now)
                self.last_cleanup = now

            # Clean old entries for this IP
            self.store[client_ip] = [
                timestamp for timestamp in self.store[client_ip]
                if now - timestamp < self.window
            ]
            
            if len(self.store[client_ip]) >= self.max_requests:
                return False
                
            self.store[client_ip].append(now)
            return True

    def cleanup(self):
        """Periodically remove empty IPs to prevent memory leaks."""
        with self.lock:
            now = time()
            self._cleanup_unsafe(now)
            self.last_cleanup = now

    def _cleanup_unsafe(self, now: float):
        expired_ips = []
        for ip, timestamps in self.store.items():
            active_timestamps = [
                timestamp for timestamp in self.store[ip]
                if now - timestamp < self.window
            ]
            if active_timestamps:
                self.store[ip] = active_timestamps
            else:
                expired_ips.append(ip)

        for ip in expired_ips:
            del self.store[ip]

# Initialize global rate limiter
rate_limiter = RateLimiter()
tunnel_rate_limiter = RateLimiter(window_seconds=10, max_requests=5)


def _normalize_origin(origin: Optional[str]) -> Optional[str]:
    """Return a canonical HTTP origin, rejecting paths and credentials."""
    if not isinstance(origin, str):
        return None

    try:
        parsed = urlsplit(origin.strip())
        port = parsed.port
    except ValueError:
        return None
    if (
        parsed.scheme.lower() not in {'http', 'https'}
        or not parsed.netloc
        or parsed.hostname is None
        or parsed.path not in {'', '/'}
        or parsed.query
        or parsed.fragment
        or parsed.username is not None
        or parsed.password is not None
    ):
        return None

    hostname = parsed.hostname.lower()
    scheme = parsed.scheme.lower()
    if (scheme == 'http' and port == 80) or (scheme == 'https' and port == 443):
        port = None
    if ':' in hostname:
        hostname = f'[{hostname}]'
    if port is not None:
        hostname = f'{hostname}:{port}'
    return f'{scheme}://{hostname}'


def _get_cors_origin(origin: Optional[str]) -> Optional[str]:
    """Return an allowed origin from AUTH_ALLOWED_ORIGINS, never a wildcard."""
    normalized_origin = _normalize_origin(origin)
    if normalized_origin is None:
        return None

    configured_origins = {
        normalized
        for configured in os.environ.get('AUTH_ALLOWED_ORIGINS', '').split(',')
        if (normalized := _normalize_origin(configured)) is not None
    }
    return normalized_origin if normalized_origin in configured_origins else None


def _get_cors_headers(origin: Optional[str]) -> dict[str, str]:
    """Build CORS headers for an explicitly configured origin."""
    allowed_origin = _get_cors_origin(origin)
    headers = {'Vary': 'Origin'}
    if allowed_origin is not None:
        headers.update({
            'Access-Control-Allow-Origin': allowed_origin,
            'Access-Control-Allow-Headers': 'Authorization, Content-Type',
            'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
        })
    return headers


def get_nested_property(obj: dict, path: str) -> Any:
    """Extract nested property using dot notation (e.g., 'app_metadata.roles')."""
    result: object = obj
    for part in path.split('.'):
        if isinstance(result, dict):
            result = result.get(part)
        else:
            return None
    return result


def get_guacamole_user(roles: object) -> Optional[str]:
    """Determine Guacamole user from an explicitly assigned application role."""
    if not isinstance(roles, list):
        return None
    if 'admin' in roles:
        return 'admin'
    if 'edit' in roles:
        return 'editor'
    if 'watch' in roles:
        return 'watcher'
    return None


def _is_valid_url_scheme(url: str) -> bool:
    """Validate URL scheme for security (OWASP A10 SSRF prevention).
    
    Only https:// is allowed by default. http:// requires AUTH_ALLOW_HTTP=true.
    """
    if url.startswith('https://'):
        return True
    if url.startswith('http://'):
        return os.environ.get('AUTH_ALLOW_HTTP', '').lower() == 'true'
    return False


_HOST_LABEL_PATTERN = re.compile(r'^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$')


def _is_allowed_provider_host(hostname: str, provider_config: dict) -> bool:
    """Allow only hostnames belonging to the configured auth provider."""
    normalized_hostname = hostname.lower()
    if normalized_hostname in provider_config.get('allowedHosts', ()):
        return True

    for suffix in provider_config.get('allowedHostSuffixes', ()):
        if not normalized_hostname.endswith(suffix):
            continue
        prefix = normalized_hostname[:-len(suffix)]
        prefix_labels = prefix.split('.')
        allowed_label_counts = provider_config.get('allowedHostPrefixLabels')
        if (
            not prefix
            or (allowed_label_counts and len(prefix_labels) not in allowed_label_counts)
            or not all(_HOST_LABEL_PATTERN.fullmatch(label) for label in prefix_labels)
        ):
            continue
        return True
    return False


def _is_valid_provider_url(url: str, provider_config: dict) -> bool:
    """Validate provider URL scheme, authority, port, and hostname."""
    if not isinstance(url, str) or not _is_valid_url_scheme(url):
        return False

    try:
        parsed = urlsplit(url)
        port = parsed.port
    except ValueError:
        return False

    if (
        not parsed.netloc
        or parsed.hostname is None
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        return False

    default_port = 443 if parsed.scheme.lower() == 'https' else 80
    if port is not None and port != default_port:
        return False
    return _is_allowed_provider_host(parsed.hostname, provider_config)


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Prevent provider requests from following redirects to other hosts."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        """Reject redirects instead of creating a request for the target URL."""
        return None



def _remaining_request_time(deadline: Optional[float], default_timeout: float = 10) -> float:
    if deadline is None:
        return default_timeout
    remaining = deadline - time_mod.monotonic()
    if remaining <= 0:
        raise socket.timeout(_DEADLINE_EXCEEDED_MESSAGE)
    return remaining


def _set_response_timeout(response, timeout: float):
    stream = getattr(response, 'fp', None)
    for _ in range(4):
        if stream is None:
            return
        response_socket = getattr(stream, '_sock', None)
        if response_socket is not None:
            response_socket.settimeout(timeout)
            return
        stream = getattr(stream, 'fp', None) or getattr(stream, 'raw', None)


def _execute_auth_request(
    url: str, token: str, deadline: Optional[float] = None
) -> Optional[dict]:
    """Execute the HTTP request to the auth provider with retry logic."""
    max_retries = 3
    base_delay = 0.5

    req = urllib.request.Request(
        url,
        headers={
            'Authorization': f'Bearer {token}',
            'Content-Type': 'application/json',
            'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        }
    )

    for attempt in range(max_retries):
        try:
            _remaining_request_time(deadline)
            return _make_single_request(req, deadline)
        except urllib.error.HTTPError as e:
            print(f'[AUTH] Token validation failed: {e.code}')
            return None
        except urllib.error.URLError as e:
            print(f'[AUTH] Token validation network error on attempt {attempt + 1}: {e.reason}')
        except (json.JSONDecodeError, OSError) as e:
            print(f'[AUTH] Token validation error on attempt {attempt + 1}: {e}')

        if attempt == max_retries - 1:
            return None
        try:
            remaining = _remaining_request_time(deadline)
        except socket.timeout:
            return None
        time_mod.sleep(min(base_delay * (2 ** attempt), remaining))
    
    return None


def _make_single_request(
    req: urllib.request.Request, deadline: Optional[float] = None
) -> Optional[dict]:
    """Perform one provider request without following redirects."""
    opener = urllib.request.build_opener(_NoRedirectHandler())
    with opener.open(req, timeout=_remaining_request_time(deadline)) as response:
        if response.status != 200:
            print(f'[AUTH] Token validation failed: {response.status}')
            return None
        body = bytearray()
        while True:
            remaining = _remaining_request_time(deadline)
            _set_response_timeout(response, remaining)
            chunk = response.read1(4096)
            _remaining_request_time(deadline)
            if not chunk:
                break
            body.extend(chunk)
        return json.loads(body.decode('utf-8'))



def validate_token(
    token: str, provider_config: dict, deadline: Optional[float] = None
) -> Optional[dict]:
    """Validate JWT by calling the auth provider's user endpoint."""
    endpoint = provider_config.get('userEndpoint')
    if not endpoint:
        print('[AUTH] Provider endpoint not configured')
        return None

    url = f"{endpoint}/user"
    if not _is_valid_provider_url(url, provider_config):
        print('[AUTH] Invalid auth provider URL configuration')
        return None


    return _execute_auth_request(url, token, deadline)



def hash_email(email: Optional[str]) -> str:
    """Hash email for privacy-compliant logging (GDPR/CCPA)."""
    if not email:
        return 'unknown'
    return hashlib.sha256(email.encode()).hexdigest()[:8]





def _extract_token(auth_header: str) -> Optional[str]:
    """Extract and validate token from Authorization header."""
    if not auth_header.startswith('Bearer '):
        return None
    token = auth_header[7:].strip()
    return token if token else None


def _extract_roles(user: dict, roles_claim: str) -> list:
    """Extract roles from user object, ensuring list format."""
    raw_roles = get_nested_property(user, roles_claim)
    if isinstance(raw_roles, list):
        return raw_roles
    if raw_roles:
        return [str(raw_roles)]
    return []


class _DeadlineReader:
    """Read HTTP lines from a socket without allowing slow-drip extensions."""

    def __init__(self, request, original_file, timeout):
        self.request = request
        self.original_file = original_file
        self.timeout = timeout
        self.deadline = 0.0
        self.buffer = bytearray()

    @property
    def closed(self):
        return self.original_file.closed

    def start_request(self):
        self.deadline = time_mod.monotonic() + self.timeout

    def readline(self, limit=-1):
        if limit == 0:
            return b''
        while True:
            newline = self.buffer.find(b'\n')
            if newline >= 0:
                end = newline + 1
                if limit >= 0:
                    end = min(end, limit)
                result = bytes(self.buffer[:end])
                del self.buffer[:end]
                self._check_deadline()
                return result
            if limit >= 0 and len(self.buffer) >= limit:
                result = bytes(self.buffer[:limit])
                del self.buffer[:limit]
                self._check_deadline()
                return result

            self._read_more()

    def read(self, size=-1):
        if size == 0:
            return b''
        if size < 0:
            while len(self.buffer) < 65536:
                self._read_more(min(4096, 65536 - len(self.buffer)))
                readable, _, _ = select.select([self.request], [], [], 0)
                if not readable:
                    break
            result = bytes(self.buffer)
            self.buffer.clear()
            return result
        else:
            while len(self.buffer) < size:
                self._read_more(min(4096, size - len(self.buffer)))
        result = bytes(self.buffer[:size])
        del self.buffer[:size]
        return result

    def _read_more(self, max_bytes=4096):
        self._check_deadline()
        remaining = self.deadline - time_mod.monotonic()
        readable, _, _ = select.select([self.request], [], [], remaining)
        if not readable:
            raise socket.timeout(_DEADLINE_EXCEEDED_MESSAGE)
        chunk = self.request.recv(max_bytes)
        if not chunk:
            raise EOFError('client disconnected during HTTP request')
        self.buffer.extend(chunk)

    def _check_deadline(self):
        if time_mod.monotonic() >= self.deadline:
            raise socket.timeout(_DEADLINE_EXCEEDED_MESSAGE)

    def close(self):
        self.original_file.close()


class AuthHandler(http.server.BaseHTTPRequestHandler):
    """HTTP request handler for auth endpoints."""

    def setup(self):
        super().setup()
        timeout = getattr(self.server, 'request_timeout', None)
        if timeout is not None:
            self.rfile = _DeadlineReader(  # type: ignore[assignment]
                self.request,
                self.rfile,
                timeout,
            )

    def parse_request(self):
        if not super().parse_request():
            return False
        if self.request_version == 'HTTP/0.9':
            self.send_error(400, 'HTTP/1.x required')
            return False
        return True

    def handle_one_request(self):
        if isinstance(self.rfile, _DeadlineReader):
            self.rfile.start_request()
        try:
            return super().handle_one_request()
        except EOFError:
            self.close_connection = True

    def log_message(self, fmt, *args):  # pylint: disable=arguments-differ
        """Override to use custom log format."""
        print(f'[AUTH] {self.address_string()} - {fmt % args}')

    def send_json(self, status: int, data: dict):
        """Send JSON response with security and CORS headers."""
        body = json.dumps(data).encode('utf-8')
        if not self._set_response_timeout():
            return
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        # Security headers (OWASP recommendations)
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header('X-XSS-Protection', '1; mode=block')
        self._send_cors_headers()
        if not self._set_response_timeout():
            return
        self.end_headers()
        if self._set_response_timeout():
            self.wfile.write(body)

    def _set_response_timeout(self) -> bool:
        reader = getattr(self, 'rfile', None)
        if not isinstance(reader, _DeadlineReader):
            return True
        try:
            self.request.settimeout(_remaining_request_time(reader.deadline))
        except socket.timeout:
            self.close_connection = True
            return False
        return True

    def _send_cors_headers(self):
        """Send CORS headers only for an explicitly configured origin."""
        for name, value in _get_cors_headers(self.headers.get('Origin')).items():
            self.send_header(name, value)

    def do_OPTIONS(self):
        """Handle CORS preflight requests."""
        if not self._set_response_timeout():
            return
        self.send_response(204)
        self._send_cors_headers()
        if self._set_response_timeout():
            self.end_headers()

    def do_GET(self):
        """Handle GET requests (health check only)."""
        if self.path == '/api/health':
            self.send_json(200, {'status': 'ok', 'provider': AUTH_PROVIDER})
        else:
            self.send_json(404, {'error': 'Not found'})

    def _check_rate_limit(self) -> bool:
        client_ip = _resolve_client_ip(
            self.client_address[0],
            self.headers.get('X-Forwarded-For'),
            TRUSTED_PROXIES,
        )
        if not rate_limiter.check(client_ip):
            self.send_json(429, {'error': RATE_LIMIT_ERROR_MESSAGE})
            return False
        return True

    def _get_token_from_header(self) -> Optional[str]:
        auth_header = self.headers.get('Authorization', '')
        token = _extract_token(auth_header)
        if not token:
            self.send_json(401, {'error': 'Missing authorization header'})
            return None
        return token

    def do_POST(self):
        """Handle POST requests (credentials endpoint)."""
        if self.path not in {'/api/credentials', '/api/tunnel-authorize'}:
            self.send_json(404, {'error': 'Not found'})
            return

        is_tunnel_authorization = self.path == '/api/tunnel-authorize'
        client_ip = _resolve_client_ip(
            self.client_address[0],
            self.headers.get('X-Forwarded-For'),
            TRUSTED_PROXIES,
        )

        token = self._get_token_from_header()
        if not token:
            return

        if is_tunnel_authorization:
            if not tunnel_rate_limiter.check(f'ip:{client_ip}'):
                self.send_json(429, {'error': RATE_LIMIT_ERROR_MESSAGE})
                return
        elif not self._check_rate_limit():
            return

        if not is_tunnel_authorization and not MURMUR_AUTHENTICATOR_READY.is_set():
            self.send_json(503, {'error': 'Mumble authentication is unavailable'})
            return

        provider_config = AUTH_PROVIDERS.get(AUTH_PROVIDER)
        if not provider_config:
            print(f'[AUTH] Unknown provider: {AUTH_PROVIDER}')
            self.send_json(500, {'error': 'Auth provider misconfigured'})
            return

        reader = getattr(self, 'rfile', None)
        deadline = reader.deadline if isinstance(reader, _DeadlineReader) else None
        user = validate_token(token, provider_config, deadline)
        if not user:
            self.send_json(401, {'error': 'Invalid or expired token'})
            return

        self._send_authenticated_response(user, provider_config, token, is_tunnel_authorization)

    def _send_authenticated_response(
        self,
        user: dict,
        provider_config: dict,
        token: str,
        is_tunnel_authorization: bool,
    ) -> None:
        roles = _extract_roles(user, provider_config['rolesClaim'])
        guacamole_user = get_guacamole_user(roles)
        if guacamole_user is None:
            self.send_json(403, {'error': 'User is not authorized'})
            return

        if is_tunnel_authorization:
            user_id = user.get('sub') or user.get('id') or user.get('email') or token
            user_key = hashlib.sha256(str(user_id).encode('utf-8')).hexdigest()
            if not tunnel_rate_limiter.check(f'user:{user_key}'):
                self.send_json(429, {'error': RATE_LIMIT_ERROR_MESSAGE})
                return
            self.send_json(200, {'authorized': True})
            return

        subject = get_nested_property(user, provider_config['subjectClaim'])
        display_name = get_nested_property(user, provider_config['displayNameClaim'])
        if not isinstance(subject, str) or not subject:
            self.send_json(401, {'error': 'Invalid identity'})
            return

        try:
            mumble_identity = MUMBLE_IDENTITIES.get_or_create(subject, display_name)
            mumble_password = MUMBLE_SESSIONS.issue(mumble_identity)
        except ValueError:
            self.send_json(401, {'error': 'Invalid identity'})
            return
        except (RuntimeError, sqlite3.Error):
            self.send_json(503, {'error': 'Mumble authentication is unavailable'})
            return

        print(
            f"[AUTH] Credentials issued for user:{hash_email(user.get('email'))} "
            f"(roles: {', '.join(map(str, roles))})"
        )

        self.send_json(200, {
            'mumblePassword': mumble_password,
            'mumbleUsername': mumble_identity.username,
            'guacamoleUser': guacamole_user,
            'guacamolePassword': GUACAMOLE_PASSWORDS[guacamole_user]
        })


class ThreadedHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    """HTTP server with threading support for concurrent requests."""
    allow_reuse_address = True
    daemon_threads = True
    max_concurrent_requests = 32
    request_timeout = 10

    def __init__(self, *args, **kwargs):
        self._request_slots = threading.BoundedSemaphore(self.max_concurrent_requests)
        super().__init__(*args, **kwargs)

    def process_request(self, request, client_address):
        if not self._request_slots.acquire(blocking=False):
            try:
                request.setblocking(False)
                request.sendall(
                    b'HTTP/1.1 503 Service Unavailable\r\n'
                    b'Connection: close\r\nContent-Length: 0\r\n\r\n'
                )
            except OSError as e:
                print(
                    f'[AUTH] {client_address[0]} - Could not send 503 overload response '
                    f'({type(e).__name__}: {e})'
                )
            finally:
                self.shutdown_request(request)
            return

        try:
            super().process_request(request, client_address)
        except BaseException:
            self._request_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            try:
                request.settimeout(self.request_timeout)
            except BaseException:
                self.shutdown_request(request)
                raise
            super().process_request_thread(request, client_address)
        finally:
            self._request_slots.release()



def main():
    print(f'[AUTH] Server listening on {HOST}:{PORT}')
    print(f'[AUTH] Provider: {AUTH_PROVIDER}')

    mumble_authenticator = create_mumble_authenticator(
        MUMBLE_IDENTITIES,
        MUMBLE_SESSIONS,
        MURMUR_AUTHENTICATOR_READY,
    )
    mumble_authenticator.start()
    server = ThreadedHTTPServer((HOST, PORT), AuthHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\n[AUTH] Shutting down...')
    finally:
        server.shutdown()
        mumble_authenticator.stop()
        server.server_close()


if __name__ == '__main__':
    main()
