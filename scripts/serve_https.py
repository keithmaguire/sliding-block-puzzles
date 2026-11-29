#!/usr/bin/env python3
import argparse
import http.server
import os
import socketserver
import ssl


class ThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True

    def __init__(self, server_address, handler, *, context, handshake_timeout=5.0):
        self.context = context
        self.handshake_timeout = handshake_timeout
        super().__init__(server_address, handler)

    def process_request_thread(self, request, client_address):
        # Keep accept() free to dispatch other clients, even if this peer never
        # sends a TLS ClientHello. Only the handshake gets this deadline.
        previous_timeout = request.gettimeout()
        try:
            request.settimeout(self.handshake_timeout)
            request = self.context.wrap_socket(
                request, server_side=True, do_handshake_on_connect=False
            )
            request.do_handshake()
            request.settimeout(previous_timeout)
        except OSError:
            # Timeouts, disconnects and malformed TLS are normal client errors.
            self.shutdown_request(request)
            return
        super().process_request_thread(request, client_address)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dir", default="web/dist")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8443)
    parser.add_argument("--cert", default=".local-https/local.crt")
    parser.add_argument("--key", default=".local-https/local.key")
    args = parser.parse_args()

    directory = os.path.abspath(args.dir)
    cert = os.path.abspath(args.cert)
    key = os.path.abspath(args.key)

    handler = lambda *h_args, **h_kwargs: http.server.SimpleHTTPRequestHandler(
        *h_args,
        directory=directory,
        **h_kwargs,
    )

    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(certfile=cert, keyfile=key)
    with ThreadingHTTPServer((args.host, args.port), handler, context=context) as httpd:
        print(f"Serving HTTPS on {args.host} port {args.port} (https://{args.host}:{args.port}/) ...")
        httpd.serve_forever()


if __name__ == "__main__":
    main()
