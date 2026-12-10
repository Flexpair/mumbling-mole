import socket
import struct
import sys
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import murmur_ice
from mumble_auth import MumbleAuthenticator, MumbleIdentityRegistry, MumbleSessionStore, MurmurIceAuthenticator

VALIDATE_CONNECTION_MESSAGE = b'IceP\x01\x00\x01\x00\x03\x00\x0e\x00\x00\x00'


def _receive_exact(sock, length):
    data = b''
    while len(data) < length:
        chunk = sock.recv(length - len(data))
        if not chunk:
            raise ConnectionError('closed')
        data += chunk
    return data


def _receive_message(sock):
    header = _receive_exact(sock, 14)
    size = struct.unpack('<i', header[10:])[0]
    return header, _receive_exact(sock, size - 14)


def _string(value):
    encoded = value.encode('utf-8')
    return bytes([len(encoded)]) + encoded


def _encapsulation(data):
    return struct.pack('<i', len(data) + 6) + b'\x01\x00' + data


def _reply(request_id, params):
    body = struct.pack('<i', request_id) + b'\x00' + _encapsulation(params)
    return b'IceP\x01\x00\x01\x00\x02\x00' + struct.pack('<i', 14 + len(body)) + body


def _endpoint(protocol, host, port, timeout=60000):
    data = _string(host) + struct.pack('<ii', port, timeout) + b'\x00'
    return struct.pack('<h', protocol) + _encapsulation(data)


def _proxy(identity, endpoints, adapter_id=None):
    fields = [
        _string(identity),
        _string(''),
        b'\x00',
        b'\x00',
        b'\x00',
        bytes([len(endpoints)]),
        *endpoints,
    ]
    if adapter_id is not None:
        fields.append(_string(adapter_id))
    return b''.join(fields)


class FakeMurmurMeta:
    """Answers registration requests with hand-built Ice 1.0 wire bytes."""

    def __init__(self):
        self.listener = socket.create_server(('127.0.0.1', 0))
        self.port = self.listener.getsockname()[1]
        self.requests = []
        self.callback_proxy = None
        self.attached = threading.Event()
        self.thread = threading.Thread(target=self._serve, daemon=True)
        self.thread.start()

    def _serve(self):
        connection, _ = self.listener.accept()
        with connection:
            connection.sendall(VALIDATE_CONNECTION_MESSAGE)
            self.requests.append(_receive_message(connection))
            server_proxy = b''.join([
                _string('1'),
                _string('s'),
                b'\x00',
                b'\x00\x00',
                b'\x01',
                _endpoint(1, '127.0.0.1', self.port),
            ])
            connection.sendall(_reply(1, b'\x01' + server_proxy))
            header, body = _receive_message(connection)
            self.requests.append((header, body))
            request = murmur_ice._Reader(body)
            request.int()
            request.identity()
            request.facet()
            request.string()
            request.byte()
            request.string_dict()
            self.callback_proxy = request.encapsulation().proxy()
            connection.sendall(_reply(2, b''))
            self.attached.set()

    def close(self):
        self.listener.close()


class TestMurmurIceProtocol(unittest.TestCase):
    def setUp(self):
        self.murmur = FakeMurmurMeta()
        self.ready = threading.Event()
        self.identities = MumbleIdentityRegistry(':memory:')
        self.sessions = MumbleSessionStore()
        self.identity = self.identities.get_or_create('integration-subject', 'Integration User')
        self.authenticator = MurmurIceAuthenticator(
            MumbleAuthenticator(self.identities, self.sessions),
            f'Meta:tcp -h 127.0.0.1 -p {self.murmur.port}',
            'integration-secret',
            'tcp -h 127.0.0.1 -p 0',
            self.ready,
        )
        self.authenticator.start()
        self.assertTrue(self.murmur.attached.wait(5), 'Murmur authenticator was not attached')
        self.assertTrue(self.ready.wait(5), 'Murmur authenticator was not ready')

    def tearDown(self):
        self.authenticator.stop()
        self.murmur.close()

    def test_registration_requests_use_ice_1_0_wire_format_and_secret_context(self):
        context = b'\x01' + _string('secret') + _string('integration-secret')
        header, body = self.murmur.requests[0]
        self.assertEqual(header, b'IceP\x01\x00\x01\x00\x00\x00' + struct.pack('<i', 14 + len(body)))
        self.assertEqual(
            body,
            b''.join([
                struct.pack('<i', 1),
                _string('Meta'),
                _string(''),
                b'\x00',
                _string('getBootedServers'),
                b'\x02',
                context,
                _encapsulation(b''),
            ]),
        )

        _, body = self.murmur.requests[1]
        expected_prefix = b''.join([
            struct.pack('<i', 2),
            _string('1'),
            _string('s'),
            b'\x00',
            _string('setAuthenticator'),
            b'\x00',
            context,
        ])
        self.assertTrue(body.startswith(expected_prefix))
        self.assertEqual(self.murmur.callback_proxy.identity, murmur_ice.Identity('MumbleAuthenticator'))
        self.assertEqual(self.murmur.callback_proxy.endpoints[0].host, '127.0.0.1')
        self.assertNotEqual(self.murmur.callback_proxy.endpoints[0].port, 0)

    def _invoke(self, operation, params=b''):
        with murmur_ice.IceConnection(self.murmur.callback_proxy.endpoints, 5) as connection:
            reply = connection.invoke(self.murmur.callback_proxy, operation, murmur_ice.MODE_IDEMPOTENT, {}, params)
            return reply._data

    def test_authenticator_operations_return_slice_compatible_replies(self):
        token = self.sessions.issue(self.identity)
        certificates = b'\x01' + _string('abc')
        user_id = struct.pack('<i', self.identity.user_id)

        def authenticate(name, password):
            return self._invoke(
                'authenticate',
                _string(name) + _string(password) + certificates + _string('hash') + b'\x01',
            )

        self.assertEqual(
            authenticate(self.identity.username, token),
            _string(self.identity.username) + b'\x00' + user_id,
        )
        self.assertEqual(authenticate(self.identity.username, token), _string('') + b'\x00' + struct.pack('<i', -1))
        self.assertEqual(authenticate('Unknown User', 'invalid'), _string('') + b'\x00' + struct.pack('<i', -2))
        self.assertEqual(self._invoke('ice_isA', _string('::MumbleServer::ServerAuthenticator')), b'\x01')
        self.assertEqual(self._invoke('ice_isA', _string('::MumbleServer::ServerUpdatingAuthenticator')), b'\x00')
        self.assertEqual(self._invoke('getInfo', user_id), b'\x00\x00')
        self.assertEqual(self._invoke('nameToId', _string(self.identity.username)), user_id)
        self.assertEqual(self._invoke('nameToId', _string('Unknown User')), struct.pack('<i', -2))
        self.assertEqual(self._invoke('idToName', user_id), _string(self.identity.username))
        self.assertEqual(self._invoke('idToName', struct.pack('<i', -1)), _string(''))
        self.assertEqual(self._invoke('idToTexture', user_id), b'\x00')

    def test_unknown_objects_and_operations_are_rejected(self):
        endpoints = self.murmur.callback_proxy.endpoints
        with murmur_ice.IceConnection(endpoints, 5) as connection:
            with self.assertRaisesRegex(murmur_ice.IceRequestError, 'dispatch failure 2'):
                connection.invoke(murmur_ice.Proxy(murmur_ice.Identity('Other'), endpoints), 'ice_ping', 0, {})
            with self.assertRaisesRegex(murmur_ice.IceRequestError, 'dispatch failure 4'):
                connection.invoke(self.murmur.callback_proxy, 'setTexture', 0, {})

    def test_proxy_with_only_non_tcp_endpoint_does_not_read_adapter_id(self):
        non_tcp_endpoint = _endpoint(2, '10.0.0.1', 6503)
        following = _proxy('Second', [_endpoint(1, '127.0.0.1', 6502)])
        reader = murmur_ice._Reader(_proxy('First', [non_tcp_endpoint]) + following)

        first = reader.proxy()
        second = reader.proxy()

        self.assertIsNotNone(first)
        self.assertIsNotNone(second)
        self.assertEqual(first.identity.name, 'First')
        self.assertEqual(first.endpoints, ())
        self.assertEqual(second.identity.name, 'Second')
        self.assertEqual(second.endpoints[0].host, '127.0.0.1')

    def test_proxy_without_endpoints_still_reads_adapter_id(self):
        with_adapter = _proxy('First', [], adapter_id='Adapter')
        following = _proxy('Second', [_endpoint(1, '127.0.0.1', 6502)])
        reader = murmur_ice._Reader(with_adapter + following)

        first = reader.proxy()
        second = reader.proxy()

        self.assertIsNotNone(first)
        self.assertIsNotNone(second)
        self.assertEqual(first.identity.name, 'First')
        self.assertEqual(first.endpoints, ())
        self.assertEqual(second.identity.name, 'Second')


if __name__ == '__main__':
    unittest.main()
