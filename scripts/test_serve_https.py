"""Real loopback regressions; all certificates and served files are disposable.

Run: python3 -m unittest discover -s scripts -p test_serve_https.py -v
"""

import contextlib
import functools
import http.server
import io
from pathlib import Path
import shutil
import socket
import ssl
import subprocess
import tempfile
import threading
import unittest

from serve_https import ThreadingHTTPServer


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


class HTTPSConnectionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory(prefix="serve-https-test-")
        cls.addClassCleanup(cls.directory.cleanup)
        root = Path(cls.directory.name)
        (root / "index.html").write_text("private HTTPS fixture\n", encoding="utf-8")
        openssl = shutil.which("openssl")
        if openssl is None:
            raise RuntimeError("openssl is required to generate the test certificate")
        subprocess.run(
            [openssl, "req", "-x509", "-newkey", "rsa:2048", "-nodes",
             "-keyout", str(root / "key.pem"), "-out", str(root / "cert.pem"),
             "-days", "1", "-subj", "/CN=localhost"],
            check=True, capture_output=True, timeout=15,
        )
        cls.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        cls.context.load_cert_chain(root / "cert.pem", root / "key.pem")
        # Trust is intentionally disabled only for our ephemeral loopback cert.
        cls.client_context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        cls.client_context.check_hostname = False
        cls.client_context.verify_mode = ssl.CERT_NONE

    @contextlib.contextmanager
    def server(self, handshake_timeout=5.0):
        handler = functools.partial(QuietHandler, directory=self.directory.name)
        with ThreadingHTTPServer(
            ("127.0.0.1", 0), handler, context=self.context,
            handshake_timeout=handshake_timeout,
        ) as server:
            thread = threading.Thread(
                target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True
            )
            thread.start()
            try:
                yield server.server_address
            finally:
                server.shutdown()
                thread.join(timeout=2)
                self.assertFalse(thread.is_alive(), "accept loop failed to stop")

    def fetch(self, address):
        # This deadline is shorter than the idle peer's handshake timeout, so a
        # serial accept/handshake implementation cannot satisfy the assertion.
        with socket.create_connection(address, timeout=1) as raw:
            with self.client_context.wrap_socket(raw, server_hostname="localhost") as tls:
                tls.sendall(b"GET / HTTP/1.0\r\nHost: localhost\r\n\r\n")
                response = bytearray()
                while chunk := tls.recv(4096):
                    response.extend(chunk)
        self.assertIn(b"200 OK", response)
        self.assertTrue(response.endswith(b"private HTTPS fixture\n"))

    def test_idle_tcp_peer_does_not_block_https_client(self):
        with self.server(handshake_timeout=5.0) as address:
            with socket.create_connection(address, timeout=1) as idle:
                self.fetch(address)
                # The first peer remains idle and open, rather than being
                # discarded to make room for the successful second request.
                idle.settimeout(0.05)
                with self.assertRaises(socket.timeout):
                    idle.recv(1)

    def test_handshake_timeout_closes_idle_peer_without_traceback(self):
        errors = io.StringIO()
        with contextlib.redirect_stderr(errors):
            with self.server(handshake_timeout=0.2) as address:
                with socket.create_connection(address, timeout=2) as idle:
                    self.assertEqual(idle.recv(1), b"")
                self.fetch(address)
        self.assertEqual(errors.getvalue(), "")

    def test_malformed_tls_and_disconnect_are_quiet_and_server_survives(self):
        errors = io.StringIO()
        with contextlib.redirect_stderr(errors):
            with self.server(handshake_timeout=0.2) as address:
                with socket.create_connection(address, timeout=1) as malformed:
                    malformed.sendall(b"GET / HTTP/1.0\r\n\r\n")
                    while malformed.recv(4096):
                        pass
                with socket.create_connection(address, timeout=1):
                    pass
                self.fetch(address)
        self.assertEqual(errors.getvalue(), "")


if __name__ == "__main__":
    unittest.main()
