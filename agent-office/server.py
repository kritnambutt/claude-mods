"""Serves the agent office's folder at http://localhost:<port>, to this computer only: server.py <folder> <port>"""
import os
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


def office(folder, port):
    class Office(SimpleHTTPRequestHandler):
        def __init__(self, *args):
            super().__init__(*args, directory=folder)

        def send_head(self):
            # The logs are scripts, which any web site open in the browser could load from here and read. So they go to
            # this page alone: the browser itself says who asks (Sec-Fetch-Site), and Host stops a name pointed at us.
            port = self.server.server_address[1]
            is_ours = self.headers.get('Host') in (f'localhost:{port}', f'127.0.0.1:{port}')
            is_page = self.headers.get('Sec-Fetch-Site') in ('same-origin', 'none')
            if not is_ours or not (is_page or self.path in ('/', '/who')):
                return self.send_error(403)
            return super().send_head()

        def do_GET(self):
            if self.path != '/who':
                return super().do_GET()
            # Which office this is, for /office to tell it from another program on the port.
            body = os.path.basename(folder).encode()
            self.send_response(200)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def end_headers(self):
            self.send_header('Cache-Control', 'no-cache')
            self.send_header('X-Frame-Options', 'DENY')
            self.send_header('X-Content-Type-Options', 'nosniff')
            super().end_headers()

        def list_directory(self, path):
            self.send_error(404)

        def log_message(self, *args):
            pass

    return ThreadingHTTPServer(('127.0.0.1', port), Office)


if __name__ == '__main__':
    server = office(sys.argv[1], int(sys.argv[2]))
    os.setsid()  # goes on when the terminal that started it closes
    with open(os.path.join(sys.argv[1], 'server.pid'), 'w') as f:
        f.write(str(os.getpid()))
    server.serve_forever()
