"""Minimal Ice protocol support for Murmur's authenticator API.

Implements only the subset of the publicly documented Ice wire protocol
(protocol 1.0, encoding 1.0, TCP, no compression) needed to register a
``MumbleServer::ServerAuthenticator`` with Murmur. This avoids distributing the
GPL-2.0-only ZeroC Ice runtime with this AGPL-3.0 project.
"""

import logging
import shlex
import socket
import struct
import threading
from typing import Callable, NamedTuple, Optional

logger = logging.getLogger(__name__)

_MAGIC = b'IceP'
_HEADER = struct.Struct('<4sBBBBBBi')
_INT = struct.Struct('<i')
_SHORT = struct.Struct('<h')

REQUEST = 0
BATCH_REQUEST = 1
REPLY = 2
VALIDATE_CONNECTION = 3
CLOSE_CONNECTION = 4

REPLY_OK = 0
REPLY_USER_EXCEPTION = 1
REPLY_OBJECT_NOT_EXIST = 2
REPLY_FACET_NOT_EXIST = 3
REPLY_OPERATION_NOT_EXIST = 4
REPLY_UNKNOWN_EXCEPTION = 7

MODE_NORMAL = 0
MODE_IDEMPOTENT = 2

_TCP_ENDPOINT_TYPE = 1
_COMPRESSED = 2
_DEFAULT_ENDPOINT_TIMEOUT_MS = 60000
MAX_MESSAGE_SIZE = 1 << 20

SERVER_AUTHENTICATOR_TYPE_ID = '::MumbleServer::ServerAuthenticator'
_AUTHENTICATOR_TYPE_IDS = ('::Ice::Object', SERVER_AUTHENTICATOR_TYPE_ID)


class IceProtocolError(Exception):
    pass


class IceRequestError(Exception):
    pass


class Identity(NamedTuple):
    name: str
    category: str = ''


class TcpEndpoint(NamedTuple):
    host: str
    port: int
    timeout: int = _DEFAULT_ENDPOINT_TIMEOUT_MS


class Proxy(NamedTuple):
    identity: Identity
    endpoints: tuple
    facet: str = ''


class _Writer:
    def __init__(self):
        self._buffer = bytearray()

    def getvalue(self) -> bytes:
        return bytes(self._buffer)

    def byte(self, value: int) -> None:
        self._buffer.append(value)

    def bool(self, value: bool) -> None:
        self.byte(1 if value else 0)

    def short(self, value: int) -> None:
        self._buffer += _SHORT.pack(value)

    def int(self, value: int) -> None:
        self._buffer += _INT.pack(value)

    def size(self, value: int) -> None:
        if value < 255:
            self.byte(value)
        else:
            self.byte(255)
            self.int(value)

    def byte_seq(self, value: bytes) -> None:
        self.size(len(value))
        self._buffer += value

    def string(self, value: str) -> None:
        self.byte_seq(value.encode('utf-8'))

    def string_seq(self, values) -> None:
        self.size(len(values))
        for value in values:
            self.string(value)

    def string_dict(self, values: dict) -> None:
        self.size(len(values))
        for key, value in values.items():
            self.string(key)
            self.string(value)

    def identity(self, identity: Identity) -> None:
        self.string(identity.name)
        self.string(identity.category)

    def facet(self, facet: str) -> None:
        self.string_seq([facet] if facet else [])

    def encapsulation(self, data: bytes, encoding_minor: int = 0) -> None:
        self.int(len(data) + 6)
        self.byte(1)
        self.byte(encoding_minor)
        self._buffer += data

    def proxy(self, proxy: Proxy) -> None:
        self.identity(proxy.identity)
        self.facet(proxy.facet)
        self.byte(0)  # twoway
        self.bool(False)  # secure
        self.size(len(proxy.endpoints))
        for endpoint in proxy.endpoints:
            endpoint_data = _Writer()
            endpoint_data.string(endpoint.host)
            endpoint_data.int(endpoint.port)
            endpoint_data.int(endpoint.timeout)
            endpoint_data.bool(False)  # compress
            self.short(_TCP_ENDPOINT_TYPE)
            self.encapsulation(endpoint_data.getvalue())


class _Reader:
    def __init__(self, data: bytes, encoding_minor: int = 0):
        self._data = data
        self._offset = 0
        self.encoding_minor = encoding_minor

    def _take(self, length: int) -> bytes:
        end = self._offset + length
        if length < 0 or end > len(self._data):
            raise IceProtocolError('Truncated Ice message')
        value = self._data[self._offset:end]
        self._offset = end
        return value

    def byte(self) -> int:
        return self._take(1)[0]

    def bool(self) -> bool:
        return self.byte() != 0

    def short(self) -> int:
        return _SHORT.unpack(self._take(2))[0]

    def int(self) -> int:
        return _INT.unpack(self._take(4))[0]

    def size(self) -> int:
        value = self.byte()
        if value != 255:
            return value
        value = self.int()
        if value < 0:
            raise IceProtocolError('Negative Ice sequence size')
        return value

    def byte_seq(self) -> bytes:
        return self._take(self.size())

    def string(self) -> str:
        try:
            return self.byte_seq().decode('utf-8')
        except UnicodeDecodeError as error:
            raise IceProtocolError('Invalid UTF-8 string in Ice message') from error

    def string_seq(self) -> list:
        return [self.string() for _ in range(self.size())]

    def string_dict(self) -> dict:
        return {self.string(): self.string() for _ in range(self.size())}

    def identity(self) -> Identity:
        name = self.string()
        return Identity(name, self.string())

    def facet(self) -> str:
        facets = self.string_seq()
        if len(facets) > 1:
            raise IceProtocolError('Invalid Ice facet path')
        return facets[0] if facets else ''

    def encapsulation(self) -> '_Reader':
        size = self.int()
        if size < 6:
            raise IceProtocolError('Invalid Ice encapsulation size')
        major = self.byte()
        minor = self.byte()
        if major != 1 or minor > 1:
            raise IceProtocolError('Unsupported Ice encoding version')
        return _Reader(self._take(size - 6), minor)

    def proxy(self) -> Optional[Proxy]:
        identity = self.identity()
        if not identity.name:
            return None
        facet = self.facet()
        self.byte()  # invocation mode
        self.bool()  # secure
        if self.encoding_minor >= 1:
            self._take(4)  # protocol and encoding versions
        endpoint_count = self.size()
        endpoints = []
        for _ in range(endpoint_count):
            endpoint_type = self.short()
            endpoint_data = self.encapsulation()
            if endpoint_type == _TCP_ENDPOINT_TYPE:
                endpoints.append(TcpEndpoint(
                    endpoint_data.string(), endpoint_data.int(), endpoint_data.int()
                ))
        if endpoint_count == 0:
            self.string()  # adapter id
        return Proxy(identity, tuple(endpoints), facet)


def _receive_exact(sock: socket.socket, length: int) -> bytes:
    buffer = bytearray()
    while len(buffer) < length:
        chunk = sock.recv(length - len(buffer))
        if not chunk:
            raise ConnectionError('Ice connection closed')
        buffer += chunk
    return bytes(buffer)


def _send_message(sock: socket.socket, message_type: int, body: bytes = b'') -> None:
    header = _HEADER.pack(_MAGIC, 1, 0, 1, 0, message_type, 0, _HEADER.size + len(body))
    sock.sendall(header + body)


def _receive_message(sock: socket.socket) -> tuple[int, bytes]:
    magic, protocol_major, _, encoding_major, _, message_type, compression, size = _HEADER.unpack(
        _receive_exact(sock, _HEADER.size)
    )
    if magic != _MAGIC or protocol_major != 1 or encoding_major != 1:
        raise IceProtocolError('Unsupported Ice protocol')
    if compression == _COMPRESSED:
        raise IceProtocolError('Compressed Ice messages are not supported')
    if size < _HEADER.size or size > MAX_MESSAGE_SIZE:
        raise IceProtocolError('Invalid Ice message size')
    return message_type, _receive_exact(sock, size - _HEADER.size)


def _split_unquoted(value: str, separator: str) -> list:
    parts = []
    current = []
    quote = None
    for character in value:
        if quote:
            if character == quote:
                quote = None
        elif character in ('"', "'"):
            quote = character
        elif character == separator:
            parts.append(''.join(current))
            current = []
            continue
        current.append(character)
    if quote:
        raise ValueError('Unterminated quote in Ice proxy string')
    parts.append(''.join(current))
    return parts


def parse_endpoint(value: str) -> TcpEndpoint:
    tokens = shlex.split(value)
    if not tokens or tokens[0] not in ('tcp', 'default'):
        raise ValueError('Only tcp Ice endpoints are supported')
    host = None
    port = None
    timeout = _DEFAULT_ENDPOINT_TIMEOUT_MS
    options = iter(tokens[1:])
    for option in options:
        if option == '-z':
            continue
        argument = next(options, None)
        if argument is None:
            raise ValueError('Missing Ice endpoint option argument')
        if option == '-h':
            host = argument
        elif option == '-p':
            port = int(argument)
        elif option == '-t':
            timeout = -1 if argument == 'infinite' else int(argument)
        else:
            raise ValueError('Unsupported Ice endpoint option')
    if not host or host in ('*', '0.0.0.0', '::'):
        raise ValueError('Ice endpoint requires an explicit -h host')
    if port is None or not 0 <= port <= 65535:
        raise ValueError('Ice endpoint requires a valid -p port')
    return TcpEndpoint(host, port, timeout)


def parse_proxy(value: str) -> Proxy:
    identity_part, *endpoint_parts = _split_unquoted(value, ':')
    tokens = shlex.split(identity_part)
    if not tokens or '\\' in tokens[0]:
        raise ValueError('Invalid Ice proxy identity')
    category, _, name = tokens[0].rpartition('/')
    facet = ''
    options = iter(tokens[1:])
    for option in options:
        if option == '-t':
            continue
        if option == '-f':
            facet = next(options, '')
        else:
            raise ValueError('Unsupported Ice proxy option')
    endpoints = tuple(parse_endpoint(part) for part in endpoint_parts)
    if not name or not endpoints or any(endpoint.port == 0 for endpoint in endpoints):
        raise ValueError('Ice proxy requires an identity and a tcp endpoint')
    return Proxy(Identity(name, category), endpoints, facet)


def _describe_failed_reply(status: int, reply: _Reader) -> str:
    try:
        if status == REPLY_USER_EXCEPTION:
            exception = reply.encapsulation()
            exception.bool()  # uses classes
            return f'Ice user exception {exception.string()}'
        if REPLY_OBJECT_NOT_EXIST <= status <= REPLY_OPERATION_NOT_EXIST:
            reply.identity()
            reply.facet()
            return f'Ice dispatch failure {status} for {reply.string()}'
        return f'Ice request failed: {reply.string()}'
    except IceProtocolError:
        return f'Ice request failed with status {status}'


class IceConnection:
    def __init__(self, endpoints: tuple, timeout: float):
        last_error = None
        for endpoint in endpoints:
            try:
                self._socket = socket.create_connection((endpoint.host, endpoint.port), timeout=timeout)
                break
            except OSError as error:
                last_error = error
        else:
            raise last_error or ConnectionError('No Ice endpoint available')
        self._next_request_id = 1
        try:
            message_type, _ = _receive_message(self._socket)
            if message_type != VALIDATE_CONNECTION:
                raise IceProtocolError('Ice connection was not validated')
        except Exception:
            self._socket.close()
            raise

    def __enter__(self) -> 'IceConnection':
        return self

    def __exit__(self, *exc_info) -> None:
        self.close()

    def close(self) -> None:
        try:
            _send_message(self._socket, CLOSE_CONNECTION)
        except OSError as error:
            logger.debug('Ice close message failed; closing socket anyway: %s', error)
        finally:
            self._socket.close()

    def invoke(
        self,
        target: Proxy,
        operation: str,
        mode: int,
        context: dict,
        params: bytes = b'',
    ) -> _Reader:
        request_id = self._next_request_id
        self._next_request_id += 1
        request = _Writer()
        request.int(request_id)
        request.identity(target.identity)
        request.facet(target.facet)
        request.string(operation)
        request.byte(mode)
        request.string_dict(context)
        request.encapsulation(params)
        _send_message(self._socket, REQUEST, request.getvalue())

        while True:
            message_type, body = _receive_message(self._socket)
            if message_type == VALIDATE_CONNECTION:
                continue
            if message_type == CLOSE_CONNECTION:
                raise ConnectionError('Ice connection closed by peer')
            if message_type != REPLY:
                raise IceProtocolError('Unexpected Ice message type')
            reply = _Reader(body)
            if reply.int() != request_id:
                raise IceProtocolError('Unexpected Ice reply id')
            status = reply.byte()
            if status == REPLY_OK:
                return reply.encapsulation()
            raise IceRequestError(_describe_failed_reply(status, reply))


def attach_authenticator(meta: Proxy, callback: Proxy, secret: str, timeout: float = 5.0) -> int:
    context = {'secret': secret}
    with IceConnection(meta.endpoints, timeout) as connection:
        booted = connection.invoke(meta, 'getBootedServers', MODE_IDEMPOTENT, context)
        servers = [booted.proxy() for _ in range(booted.size())]
        params = _Writer()
        params.proxy(callback)
        for server in servers:
            if server is None:
                continue
            # Murmur serves Meta and every virtual server from one object adapter,
            # so reusing the Meta connection avoids relying on published endpoints.
            connection.invoke(server, 'setAuthenticator', MODE_NORMAL, context, params.getvalue())
        return len(servers)


def dispatch_server_authenticator(authenticator, operation: str, params: _Reader) -> Optional[bytes]:
    result = _Writer()
    if operation == 'ice_isA':
        result.bool(params.string() in _AUTHENTICATOR_TYPE_IDS)
    elif operation == 'ice_ping':
        pass
    elif operation == 'ice_id':
        result.string(SERVER_AUTHENTICATOR_TYPE_ID)
    elif operation == 'ice_ids':
        result.string_seq(_AUTHENTICATOR_TYPE_IDS)
    elif operation == 'authenticate':
        name = params.string()
        password = params.string()
        for _ in range(params.size()):
            params.byte_seq()
        params.string()  # certificate hash
        params.bool()  # strong certificate
        outcome = authenticator.authenticate(name, password)
        # Ice encodes out-parameters in declaration order, then the return value.
        if isinstance(outcome, int):
            result.string('')
            result.string_seq([])
            result.int(outcome)
        else:
            result.string(outcome.username)
            result.string_seq([])
            result.int(outcome.user_id)
    elif operation == 'getInfo':
        params.int()
        result.size(0)
        result.bool(False)
    elif operation == 'nameToId':
        identity = authenticator.get_by_username(params.string())
        result.int(identity.user_id if identity else -2)
    elif operation == 'idToName':
        identity = authenticator.get_by_id(params.int())
        result.string(identity.username if identity else '')
    elif operation == 'idToTexture':
        params.int()
        result.size(0)
    else:
        return None
    return result.getvalue()


class IceObjectAdapter:
    def __init__(
        self,
        endpoint: TcpEndpoint,
        identity: Identity,
        dispatch: Callable[[str, _Reader], Optional[bytes]],
        idle_timeout: float = 60.0,
        max_connections: int = 32,
    ):
        address = socket.getaddrinfo(endpoint.host, endpoint.port, type=socket.SOCK_STREAM)[0]
        self._listener = socket.create_server(address[4][:2], family=address[0])
        self._listener.settimeout(0.5)
        self._identity = identity
        self._dispatch = dispatch
        self._idle_timeout = idle_timeout
        self._slots = threading.BoundedSemaphore(max_connections)
        self._stop = threading.Event()
        self._connections = set()
        self._connections_lock = threading.Lock()
        self._thread = None
        published = TcpEndpoint(endpoint.host, self._listener.getsockname()[1], endpoint.timeout)
        self.proxy = Proxy(identity, (published,))

    def start(self) -> None:
        self._thread = threading.Thread(target=self._accept_loop, daemon=True)
        self._thread.start()

    def close(self) -> None:
        self._stop.set()
        self._listener.close()
        if self._thread:
            self._thread.join(timeout=5)
        with self._connections_lock:
            connections = list(self._connections)
        for connection in connections:
            try:
                connection.shutdown(socket.SHUT_RDWR)
            except OSError as error:
                logger.debug('Ignoring shutdown failure on Ice connection: %s', error)

    def _accept_loop(self) -> None:
        while not self._stop.is_set():
            try:
                connection, _ = self._listener.accept()
            except socket.timeout:
                continue
            except OSError:
                return
            if not self._slots.acquire(blocking=False):
                connection.close()
                continue
            threading.Thread(target=self._serve_connection, args=(connection,), daemon=True).start()

    def _serve_connection(self, connection: socket.socket) -> None:
        with self._connections_lock:
            self._connections.add(connection)
        try:
            connection.settimeout(self._idle_timeout)
            _send_message(connection, VALIDATE_CONNECTION)
            while not self._stop.is_set():
                try:
                    message_type, body = _receive_message(connection)
                except socket.timeout:
                    _send_message(connection, CLOSE_CONNECTION)
                    return
                if message_type == REQUEST:
                    self._handle_request(connection, body)
                elif message_type == CLOSE_CONNECTION:
                    return
                elif message_type not in (VALIDATE_CONNECTION, BATCH_REQUEST):
                    return
        except (OSError, IceProtocolError):
            return
        finally:
            with self._connections_lock:
                self._connections.discard(connection)
            self._slots.release()
            connection.close()

    def _handle_request(self, connection: socket.socket, body: bytes) -> None:
        request = _Reader(body)
        request_id = request.int()
        identity = request.identity()
        facet = request.facet()
        operation = request.string()
        request.byte()  # mode
        request.string_dict()  # context
        params = request.encapsulation()

        reply = _Writer()
        reply.int(request_id)
        if identity != self._identity or facet:
            reply.byte(REPLY_OBJECT_NOT_EXIST if identity != self._identity else REPLY_FACET_NOT_EXIST)
            reply.identity(identity)
            reply.facet(facet)
            reply.string(operation)
        else:
            try:
                result = self._dispatch(operation, params)
            except Exception:
                reply.byte(REPLY_UNKNOWN_EXCEPTION)
                reply.string('Authenticator failure')
            else:
                if result is None:
                    reply.byte(REPLY_OPERATION_NOT_EXIST)
                    reply.identity(identity)
                    reply.facet(facet)
                    reply.string(operation)
                else:
                    reply.byte(REPLY_OK)
                    reply.encapsulation(result, params.encoding_minor)
        if request_id != 0:
            _send_message(connection, REPLY, reply.getvalue())
